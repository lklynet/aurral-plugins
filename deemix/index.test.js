import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import plugin from "./index.js";

const source = plugin.downloadSource;
let servers = 0;

const song = (id, title, more = {}) => ({
  id, title, duration: 200 + (id % 100), track_position: id % 100, disk_number: 1, readable: true,
  artist: { name: "Artist" }, album: { title: "LP" }, ...more,
});
const record = (id, title, tracks, more = {}) => ({
  id, title, artist: { name: "Artist" }, nb_tracks: tracks.length, ...more, tracks,
});
const asked = (title, tracks, artist = "Artist") => ({
  artist, title,
  tracks: tracks.map((track) => ({
    title: track.title, durationMs: track.duration * 1000,
    trackNumber: track.track_position, discNumber: track.disk_number,
  })),
});

// deemix's API as its routes answer it, with Deezer's catalogue behind it.
async function deemix(t, { songs = [], albums = [], bitrate = "9", location = "/downloads/" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "deemix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [folder, directory] = [path.join(root, "music"), path.join(root, "staging")];
  await mkdir(folder);
  await mkdir(directory);
  const url = `http://deemix-${++servers}:6595`;
  const user = { name: "sam", can_stream_hq: true, can_stream_lossless: true };
  const state = { folder, directory, queue: {}, queries: [], connects: 0, signedIn: true, user };
  state.settings = { url: `${url}/`, folder, bitrate };
  t.mock.method(globalThis, "fetch", async (link, init) => {
    const { origin, pathname, searchParams } = new URL(link);
    assert.equal(origin, url);
    if (state.down) return new Response(null, { status: 502 });
    const answer = (body) => Response.json(body, { headers: { "set-cookie": "sid=1; Path=/" } });
    const route = pathname.replace("/api/", "");
    if (route === "connect") {
      state.connects += 1;
      return answer({ autologin: !state.signedIn, currentUser: user, deezerAvailable: "yes" });
    }
    if (route === "getQueue") return answer({ queue: state.queue });
    if (route === "getSettings") return answer({ settings: { downloadLocation: location } });
    assert.equal(init.headers.Cookie, "sid=1");
    if (route === "search") {
      state.queries.push(searchParams.get("term"));
      return answer({ data: searchParams.get("type") === "track" ? songs : albums });
    }
    if (route === "analyzeLink")
      return answer(songs.find((row) => searchParams.get("term").endsWith(`/track/${row.id}`)) ?? {});
    if (route === "getTracklist")
      return answer(albums.find((row) => String(row.id) === searchParams.get("id")) ?? {});
    assert.equal(init.method, "POST");
    if (route === "addToQueue") {
      const body = JSON.parse(init.body);
      if (body.bitrate === 9 && !user.can_stream_lossless)
        return answer({ result: false, errid: "CantStream" });
      const [kind, id] = body.url.split("/").slice(-2);
      state.queue[`${kind}_${id}_${body.bitrate}`] ??= { status: "inQueue", files: [], errors: [] };
      return answer({ result: true });
    }
    if (route === "removeFromQueue") {
      delete state.queue[searchParams.get("uuid")];
      return answer({ result: true });
    }
    throw new Error(`Unexpected request to ${link}`);
  });
  const input = (more) => ({ settings: state.settings, upgrade: null, ...more });
  state.search = (track, more) => source.search(input({ track, ...more }));
  state.searchAlbum = (album, more) => source.searchAlbum(input({ album, ...more }));
  state.download = (id) => source.download(input({ result: { id } }));
  state.list = (id) => source.listFiles(input({ id }));
  state.keep = (id, paths) => source.keepFiles(input({ id, paths }));
  state.status = (id, more) => source.status(input({ id, directory, ...more }));
  state.discard = (id) => source.discard(input({ id }));
  state.finish = async (uuid, files, status = "completed") => {
    const item = state.queue[uuid];
    item.status = status;
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
      await writeFile(path.join(folder, name), content);
      item.files.push({ path: `${location.replace(/\/$/, "")}/${name}` });
    }
  };
  return state;
}

const filesIn = async (folder) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .sort();

test("a song moves out of deemix's folder and leaves its queue", async (t) => {
  const f = await deemix(t, { songs: [song(1, "Other"), song(2, "Song"), song(3, "Song", { readable: false })] });
  const [result] = await f.search({ artist: "Artist", title: "Song" });
  assert.deepEqual(result, {
    id: "2", title: "Song", artist: "Artist", album: "LP", durationMs: 202_000, format: "flac", bitrate: undefined,
  });
  assert.deepEqual(await f.download(result.id), { pending: "track_2_9" });
  assert.deepEqual(await f.status("track_2_9"), { done: false });
  await f.finish("track_2_9", { "...And Justice/01 - Song.flac": "audio" });
  assert.deepEqual(await f.status("track_2_9"), { done: true, path: "01 - Song.flac" });
  assert.equal(await readFile(path.join(f.directory, "01 - Song.flac"), "utf8"), "audio");
  assert.deepEqual([await filesIn(f.folder), f.queue], [[], {}]);
});

test("a file in the Library folder is copied, not moved", async (t) => {
  const f = await deemix(t);
  const { pending } = await f.download("2");
  await f.finish(pending, { "a.flac": "audio" });
  assert.equal((await f.status(pending, { libraryFolder: f.folder })).done, true);
  assert.deepEqual([await filesIn(f.folder), await filesIn(f.directory)], [["a.flac"], ["a.flac"]]);
});

test("a file that was there before the request is copied, not moved", async (t) => {
  const f = await deemix(t);
  const { pending } = await f.download("2");
  await f.finish(pending, { "mine.flac": "audio" });
  await utimes(path.join(f.folder, "mine.flac"), 1_600_000_000, 1_600_000_000);
  assert.deepEqual(await f.status(pending), { done: true, path: "mine.flac" });
  assert.deepEqual([await filesIn(f.folder), await filesIn(f.directory)], [["mine.flac"], ["mine.flac"]]);
});

test("a song Deezer's search misses is found on its album", async (t) => {
  const f = await deemix(t, {
    songs: [song(1, "Undertow (Karaoke)", { artist: { name: "Covers" } })],
    albums: [record(4001, "Harbour", [song(401, "Swell"), song(402, "Undertow")])],
  });
  const [first] = await f.search({ artist: "Artist", title: "Undertow", album: "Harbour", durationMs: 202_000 });
  assert.deepEqual([first.id, first.album], ["402", "Harbour"]);
});

test("a manual search takes a Deezer track link or any text", async (t) => {
  const f = await deemix(t, { songs: [song(2, "Song")] });
  const track = { artist: "Artist", title: "Song" };
  const [linked] = await f.search(track, { input: "deezer.com/en/track/2?utm=1" });
  assert.equal(linked.id, "2");
  await f.search(track, { input: "something else" });
  assert.deepEqual(f.queries, ["something else"]);
  for (const input of ["https://www.deezer.com/album/2", "https://evil.example/deezer.com/track/2"])
    await assert.rejects(f.search(track, { input }), /single Deezer track/);
});

test("album search offers the editions that hold the release, closest first", async (t) => {
  const tracks = [song(101, "One"), song(102, "Two (feat. Guest)"), song(103, "Three")];
  const wanted = tracks.map((track) => ({ ...track, title: track.title.replace(/ \(.*/, "") }));
  const f = await deemix(t, {
    albums: [
      record(1001, "Hits, Vol. 2 (Deluxe)", [...tracks, song(104, "Bonus")]),
      record(1002, "Hits, Vol. 2", tracks),
      record(1003, "Hits, Vol. 2", tracks.slice(1)),
    ],
  });
  const found = await f.searchAlbum(asked("Hits, Volume 2", wanted));
  assert.deepEqual(found.map((result) => result.id), ["1002", "1001"]);
});

test("album search leaves out tributes, other albums and albums Deezer can't stream", async (t) => {
  const tracks = [song(101, "One"), song(102, "Two")];
  const slower = tracks.map((track) => ({ ...track, duration: track.duration + 6 }));
  const f = await deemix(t, {
    albums: [
      record(2001, "Album", slower, { artist: { name: "Tribute Band" } }),
      record(2002, "Album", [song(103, "Three"), song(104, "Four")]),
      record(2003, "Album", tracks.map((track) => ({ ...track, readable: false }))),
    ],
  });
  assert.deepEqual(await f.searchAlbum(asked("Album", tracks)), []);
});

test("a kept song downloads alone, a whole album as one item, and an album of one song as that song", async (t) => {
  const tracks = [song(101, "Intro"), song(102, "A/B", { disk_number: 2, track_position: 1 })];
  const f = await deemix(t, {
    albums: [record(3001, "Album", tracks), record(3002, "Single", [song(110, "Single")])],
  });
  const start = (id) => source.downloadAlbum({ settings: f.settings, result: { id } }).pending;
  const whole = start("3001");
  const paths = (await f.list(whole)).map((file) => file.path);
  assert.deepEqual(paths, ["Artist - Album/Disc 1/01 - Intro.flac", "Artist - Album/Disc 2/01 - A B.flac"]);
  await f.keep(whole, [paths[1]]);
  assert.deepEqual(Object.keys(f.queue), ["track_102_9"]);
  await f.discard(whole);
  assert.deepEqual(f.queue, {});

  await f.keep(whole, paths);
  assert.deepEqual(Object.keys(f.queue), [whole]);
  await f.finish(whole, { "Album/CD1/01 - Intro.flac": "one", "Album/CD2/01 - Intro.flac": "two" });
  assert.deepEqual(await f.status(whole), { done: true });
  assert.deepEqual(await filesIn(f.directory), ["01 - Intro.flac", "1/01 - Intro.flac"]);

  const single = start("3002");
  await f.keep(single, (await f.list(single)).map((file) => file.path));
  assert.deepEqual(Object.keys(f.queue), ["track_110_9"]);
});

test("an old finished item for the same song is replaced, and a running one is shared", async (t) => {
  const f = await deemix(t);
  f.queue.track_2_9 = { status: "completed", files: [{ path: "/downloads/gone.flac" }] };
  await f.download("2");
  assert.deepEqual(f.queue.track_2_9.files, []);
  f.queue.track_2_9.status = "downloading";
  await f.download("2");
  assert.equal(f.queue.track_2_9.status, "downloading");
});

test("a download waits while deemix is down, and connecting restarts its queue", async (t) => {
  const f = await deemix(t);
  const { pending } = await f.download("2");
  f.down = true;
  assert.deepEqual(await f.status(pending), { done: false });
  f.down = false;
  f.connects = 0;
  assert.deepEqual(await f.status(pending), { done: false });
  assert.equal(f.connects, 1);
  f.queue[pending].status = "downloading";
  await f.status(pending);
  assert.equal(f.connects, 1);
});

test("a failed download says why, and a file outside deemix's folder is refused", async (t) => {
  const f = await deemix(t);
  const { pending } = await f.download("2");
  Object.assign(f.queue[pending], { status: "failed", errors: [{ message: "Track not available" }] });
  await assert.rejects(f.status(pending), /Track not available/);
  Object.assign(f.queue[pending], { status: "completed", files: [{ path: "/downloads/../etc/a.flac" }] });
  await assert.rejects(f.status(pending), /outside its download folder/);
  f.queue[pending].files = [{ path: "/downloads/a.flac" }];
  await assert.rejects(f.status(pending), /found no file/);
  f.queue = {};
  await assert.rejects(f.status(pending), /no longer lists/);
});

test("an upgrade is offered only when the chosen quality beats the file", async (t) => {
  const offers = async (bitrate, currentTier) => {
    const f = await deemix(t, { bitrate, songs: [song(1, "Song")] });
    const found = await f.search({ artist: "Artist", title: "Song" }, { upgrade: { currentTier } });
    t.mock.restoreAll();
    return found.length > 0;
  };
  assert.equal(await offers("9", "mp3-320"), true);
  assert.equal(await offers("9", "flac-standard"), false);
  assert.equal(await offers("3", "mp3-128"), true);
  assert.equal(await offers("3", "m4a-320"), false);
  assert.equal(await offers("1", "m4a-128"), false);
});

test("Test and downloads say what to fix", async (t) => {
  const f = await deemix(t);
  const check = (more) => plugin.test({ settings: { ...f.settings, ...more } });
  assert.deepEqual(await check(), { message: "Connected to deemix as sam" });
  await assert.rejects(check({ folder: path.join(f.folder, "missing") }), /can't find/);
  f.user.can_stream_lossless = false;
  await assert.rejects(check(), /can't stream FLAC/);
  await assert.rejects(f.download("2"), /can't stream FLAC/);
  f.signedIn = false;
  await assert.rejects(check(), /isn't signed in/);
  await assert.rejects(f.search({ artist: "Artist", title: "Song" }), /isn't signed in/);
});
