import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import plugin from "./index.js";

const source = plugin.downloadSource;
const LOSSLESS = { audioQuality: "LOSSLESS", mediaMetadata: { tags: ["LOSSLESS"] } };

const song = (id, title, more = {}) => ({
  id, title, duration: 200 + id, trackNumber: id % 100, volumeNumber: 1,
  artists: [{ name: "Artist" }], album: { title: "LP" }, ...LOSSLESS, ...more,
});
const record = (id, title, tracks, more = {}) => ({
  id, title, artists: [{ name: "Artist" }], numberOfTracks: tracks.length,
  releaseDate: "2001-02-03", ...LOSSLESS, ...more, tracks,
});
const asked = (title, tracks, artist = "Artist") => ({
  artist, title,
  tracks: tracks.map((track) => ({
    title: track.title, durationMs: track.duration * 1000,
    trackNumber: track.trackNumber, discNumber: track.volumeNumber,
  })),
});

// Tidarr's API as its routes answer it, with Tidal's catalogue behind its proxy.
async function tidarr(t, { songs = [], albums = [], quality = "max" } = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), "tidarr-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const directory = path.join(folder, "aurral");
  await mkdir(directory);
  const state = { folder, directory, queue: [], queries: [], answers: {}, signedIn: true };
  state.settings = { url: "http://tidarr:8484/", apiKey: "test", folder };
  t.mock.method(globalThis, "fetch", async (link, init) => {
    const { origin, pathname, searchParams } = new URL(link);
    assert.equal(origin, "http://tidarr:8484");
    assert.equal(init.headers["X-Api-Key"], "test");
    if (state.answers[pathname]) return new Response(null, { status: state.answers[pathname] });
    const album = albums.find((entry) => pathname.startsWith(`/proxy/tidal/v1/albums/${entry.id}`));
    if (pathname === "/api/settings")
      return Response.json({
        noToken: !state.signedIn,
        tiddl_config: {
          auth: { user_id: 1, country_code: "SA" },
          download: { track_quality: quality, atmos_filter: "none" },
        },
      });
    if (pathname === "/proxy/tidal/v2/search") {
      assert.equal(searchParams.get("countryCode"), "SA");
      state.queries.push(searchParams.get("query"));
      return Response.json({ tracks: { items: songs }, albums: { items: albums } });
    }
    if (album && pathname.endsWith("/items")) {
      const from = Number(searchParams.get("offset"));
      const items = album.tracks.slice(from, from + 100).map((item) => ({ type: "track", item }));
      return Response.json({ items, totalNumberOfItems: album.tracks.length });
    }
    if (album) return Response.json(album);
    if (pathname === "/api/save") {
      assert.equal(init.method, "POST");
      state.queue.push(JSON.parse(init.body).item);
      return new Response("Created", { status: 201 });
    }
    if (pathname === "/api/queue/list") return Response.json({ queue: state.queue });
    if (pathname === "/api/remove") {
      assert.equal(init.method, "DELETE");
      state.queue = state.queue.filter((job) => job.id !== JSON.parse(init.body).id);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request to ${link}`);
  });
  const input = (more) => ({ settings: state.settings, upgrade: null, ...more });
  state.search = (track, upgrade = null) => source.search(input({ track, upgrade }));
  state.searchAlbum = (album, upgrade = null) => source.searchAlbum(input({ album, upgrade }));
  state.download = (result) => source.download(input({ result }));
  state.status = (id) => source.status(input({ id, directory }));
  state.discard = (id) => source.discard(input({ id }));
  state.finish = async (job, files, status = "finished") => {
    job.status = status;
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(folder, job.id, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
  };
  state.staged = async () =>
    (await readdir(directory, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
      .sort();
  return state;
}

test("a song downloads alone and leaves nothing in Tidarr", async (t) => {
  const name = "02. SEE-SAW LOVE(シーソー・ラブ).flac";
  const f = await tidarr(t, { songs: [song(1, "Other"), song(2, "Song")] });
  f.queue.push({ id: "2", type: "track", status: "finished" });
  const [result] = await f.search({ artist: "Artist", title: "Song" });
  assert.deepEqual(result, {
    id: "2", title: "Song", artist: "Artist", album: "LP", durationMs: 202_000, format: "flac", bitrate: undefined,
  });
  const { pending: id } = await f.download(result);
  const job = f.queue[1];
  assert.deepEqual(
    [job.id, job.type, job.url, job.source, job.quality],
    [id, "track", "https://listen.tidal.com/track/2", "lidarr", "max"],
  );
  assert.deepEqual(await f.status(id), { done: false });
  await f.finish(job, { [`Artist/LP/${name}`]: "audio", "Artist/LP/cover.jpg": "art" });
  const done = await f.status(id);
  assert.deepEqual(done, { done: true, path: `Artist/LP/${name}` });
  assert.equal(await readFile(path.join(f.directory, done.path), "utf8"), "audio");
  assert.deepEqual(f.queue.map((entry) => entry.id), ["2"]);
  assert.deepEqual(await readdir(f.folder), ["aurral"]);
});

test("album search offers the editions that hold the release, closest first, however Tidal spells it", async (t) => {
  const tracks = [song(101, "One"), song(102, "Two (feat. Guest)"), song(103, "Three")];
  const wanted = tracks.map((track) => ({ ...track, title: track.title.replace(/ \(.*/, "") }));
  const cases = [
    ["Greatest Hits, Volume 2", "Greatest Hits, Vol. 2", {}],
    ["Album", "Album (Remastered 2011)", {}],
    ["Album", "Album", { version: "Deluxe Edition" }],
    ["Album", "Album", { artists: [{ name: "Ärtist" }] }],
    ["Album", "Album", { artists: [{ name: "アーティスト" }] }],
  ];
  for (const [index, [title, listed, more]] of cases.entries())
    await t.test(`${title} as ${JSON.stringify([listed, more])}`, async (t) => {
      const base = 1000 + index * 10;
      const f = await tidarr(t, {
        albums: [
          record(base, listed, [...tracks, song(104, "Bonus")], more),
          record(base + 1, listed, tracks, more),
        ],
      });
      const found = await f.searchAlbum(asked(title, wanted));
      assert.deepEqual(found.map((result) => result.id), [String(base + 1), String(base)]);
    });
});

test("a Volume title is also searched for as Vol., which is how Tidal lists it", async (t) => {
  const f = await tidarr(t);
  await f.searchAlbum(asked("Hits, Volume 2", [song(101, "One")]));
  assert.ok(f.queries.includes("Artist Hits, Volume 2"));
  assert.ok(f.queries.includes("Artist Hits, Vol. 2"));
});

test("album search leaves out other albums, tributes and editions with missing songs", async (t) => {
  const tracks = [song(101, "One"), song(102, "Two")];
  const slower = tracks.map((track) => ({ ...track, duration: track.duration + 6 }));
  const f = await tidarr(t, {
    albums: [
      record(2001, "Album", slower, { artists: [{ name: "Tribute Band" }] }),
      record(2002, "Album", [song(103, "Three"), song(104, "Four")]),
      record(2003, "Album", tracks.slice(0, 1)),
    ],
  });
  assert.deepEqual(await f.searchAlbum(asked("Album", tracks)), []);
});

test("Cyrillic and Hindi titles that differ by one mark stay different songs", async (t) => {
  for (const [index, [title, other]] of [["Мой", "Мои"], ["मंगल", "मगल"]].entries())
    await t.test(title, async (t) => {
      const wanted = [song(101, title, { trackNumber: 5 })];
      const f = await tidarr(t, { albums: [record(2100 + index, "Album", [song(101, other)])] });
      wanted[0].duration += 5;
      assert.deepEqual(await f.searchAlbum(asked("Album", wanted)), []);
    });
});

test("a kept song downloads alone, and a whole album downloads as one job", async (t) => {
  const tracks = [song(101, "One"), song(102, "A/B", { volumeNumber: 2, trackNumber: 1 })];
  const f = await tidarr(t, { albums: [record(3001, "Album", tracks)] });
  const [result] = await f.searchAlbum(asked("Album", tracks));
  const start = () => source.downloadAlbum({ settings: f.settings, result }).pending;
  const list = (id) => source.listFiles({ settings: f.settings, id });
  const keep = (id, paths) => source.keepFiles({ settings: f.settings, id, paths });

  const one = start();
  const paths = (await list(one)).map((file) => file.path);
  assert.deepEqual(paths, ["Artist - Album/Disc 1/01 - One.flac", "Artist - Album/Disc 2/01 - A B.flac"]);
  await keep(one, [paths[1]]);
  await keep(one, [paths[1]]);
  assert.deepEqual(f.queue.map((job) => [job.id, job.url]), [
    [`${one}-102`, "https://listen.tidal.com/track/102"],
  ]);

  const whole = start();
  await keep(whole, paths);
  const job = f.queue[1];
  assert.deepEqual([job.id, job.url, job.title], [whole, "https://listen.tidal.com/album/3001", "Album"]);
  await f.finish(job, { "Artist/Album/01. One.flac": "one", "Artist/Album/01. A_B.flac": "two" });
  assert.deepEqual(await f.status(whole), { done: true });
  assert.deepEqual(await f.staged(), ["Artist/Album/01. A_B.flac", "Artist/Album/01. One.flac"]);
  assert.deepEqual(f.queue.map((entry) => entry.id), [`${one}-102`]);
});

test("songs kept from an album arrive together, without the ones that failed", async (t) => {
  const tracks = [song(101, "Intro"), song(102, "Intro"), song(103, "Lost"), song(104, "Unwanted")];
  const f = await tidarr(t, { albums: [record(3101, "Album", tracks)] });
  const { pending: id } = source.downloadAlbum({ result: { id: "3101" } });
  const paths = (await source.listFiles({ settings: f.settings, id })).map((file) => file.path);
  await source.keepFiles({ settings: f.settings, id, paths: paths.slice(0, 3) });
  const [first, second, lost] = f.queue;
  await f.finish(first, { "Artist/Album/01. Intro.flac": "first" });
  await f.finish(lost, {}, "error");
  assert.deepEqual(await f.status(id), { done: false });
  await f.finish(second, { "Artist/Album/01. Intro.flac": "other" });
  assert.deepEqual(await f.status(id), { done: true });
  const contents = await Promise.all(
    (await f.staged()).map((name) => readFile(path.join(f.directory, name), "utf8")),
  );
  assert.deepEqual(contents.sort(), ["first", "other"]);
  assert.deepEqual(f.queue, []);
});

test("an upgrade is offered only when Tidal lists a better quality than the file has", async (t) => {
  const hires = { mediaMetadata: { tags: ["LOSSLESS", "HIRES_LOSSLESS"] } };
  const offers = async (quality, row, currentTier) => {
    const f = await tidarr(t, { quality, songs: [song(1, "Song", row)] });
    const found = await f.search({ artist: "Artist", title: "Song" }, { currentTier });
    t.mock.restoreAll();
    return found.length > 0;
  };
  assert.equal(await offers("max", {}, "mp3-320"), true);
  assert.equal(await offers("max", {}, "flac-standard"), false);
  assert.equal(await offers("max", hires, "flac-standard"), true);
  assert.equal(await offers("high", hires, "flac-standard"), false);
  assert.equal(await offers("max", hires, "flac-hires"), false);
  assert.equal(await offers("normal", hires, "mp3-320"), false);
});

test("a download waits while Tidarr is down, and fails when it errors, vanishes or leaves no music", async (t) => {
  const f = await tidarr(t);
  const { pending: id } = await f.download({ id: "1", title: "Song", artist: "Artist" });
  for (const code of [429, 503]) {
    f.answers["/api/queue/list"] = code;
    assert.deepEqual(await f.status(id), { done: false });
  }
  f.answers = {};
  f.queue[0].status = "error";
  await assert.rejects(f.status(id), /couldn't download/);
  await f.finish(f.queue[0], { "cover.jpg": "art" });
  await symlink(f.directory, path.join(f.folder, id, "link.flac"));
  await assert.rejects(f.status(id), /found no music/);
  assert.deepEqual(await f.staged(), []);
  f.queue = [];
  await assert.rejects(f.status(id), /no longer lists/);
});

test("cancelling removes only that download's jobs and files", async (t) => {
  const f = await tidarr(t);
  const result = { id: "1", title: "Song", artist: "Artist" };
  const { pending: id } = await f.download(result);
  const { pending: other } = await f.download(result);
  await f.finish(f.queue[0], { "a.flac": "audio" });
  await f.finish(f.queue[1], { "b.flac": "audio" });
  await f.discard(id);
  await f.discard(id);
  assert.deepEqual(f.queue.map((job) => job.id), [other]);
  assert.ok(await stat(path.join(f.folder, other, "b.flac")));
  await assert.rejects(stat(path.join(f.folder, id)));
  await assert.rejects(f.discard("../aurral"), /isn't a Tidarr download/);
});

test("Test says what to fix", async (t) => {
  const f = await tidarr(t);
  const check = (more) => plugin.test({ settings: { ...f.settings, ...more } });
  assert.deepEqual(await check(), { message: "Connected to Tidarr, downloading in max quality" });
  await assert.rejects(check({ folder: path.join(f.folder, "missing") }), /can't find/);
  f.signedIn = false;
  await assert.rejects(check(), /Sign in to Tidal/);
  f.answers["/api/settings"] = 401;
  await assert.rejects(check(), /API key/);
});
