import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import plugin from "./index.js";
import { key } from "./client.mjs";

const api = plugin.downloadSource;
const album = { artist: "Boards of Canada", title: "In A Beautiful Place Out In The Country", tracks: [{},{},{},{}] };
const ep = { id: 16023738, artist: { name: album.artist }, title: album.title.toLowerCase(),
  numberOfTracks: 4, releaseDate: "2000-01-01", audioQuality: "LOSSLESS" };

async function fixture(t) {
  const folder = await mkdtemp(path.join(tmpdir(), "tidarr-albums-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const directory = path.join(folder, "stage");
  await mkdir(directory);
  const settings = { folder, url: "http://fixture.invalid/", apiKey: "test" };
  const state = { settings, directory, queries: [], queue: [], rows: [ep], responses: {} };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers["X-Api-Key"], "test");
    assert.equal(init.redirect, "error");
    if (state.responses[url.pathname]) return new Response(null,{ status: state.responses[url.pathname] });
    switch (url.pathname) {
      case "/api/settings": return Response.json({ noToken: state.noToken, tiddl_config: {
        auth: { user_id: 123, country_code: "SA" }, download: { track_quality: "max", atmos_filter: "none" },
      } });
      case "/proxy/tidal/v2/search":
        state.queries.push(url.searchParams.get("query"));
        return Response.json({ albums: { items: state.rows }, tracks: { items: [ep] } });
      case "/api/save":
        assert.equal(init.method, "POST");
        state.queue.push(JSON.parse(init.body).item);
        return new Response("Created", { status: 201 });
      case "/api/queue/list": return Response.json({ queue: state.queue });
      case "/api/remove":
        assert.equal(init.method, "DELETE");
        state.queue = state.queue.filter(r => r.id !== JSON.parse(init.body).id);
        return new Response(null, { status: 204 });
      default: throw new Error("Unexpected route");
    }
  });
  state.search = (input = album, upgrade = null) => api.searchAlbum({ settings, album: input, upgrade });
  state.start = async () => {
    const [result] = await state.search();
    const { pending: id } = await api.downloadAlbum({ settings, album, result });
    state.id = id;
    state.poll = () => api.status({ settings, directory, id });
    state.job = path.join(folder, id);
    await mkdir(state.job);
  };
  return state;
}

test("EP case, ID deduplication and count guards", async t => {
  const f = await fixture(t);
  f.rows = [{ ...ep, id: 1, numberOfTracks: 5 }, { ...ep, id: 2, title: album.title + " (Live)" },
    { ...ep, id: 3, artist: { name: "Another artist" } }, ep, ep];
  const rows = await f.search();
  assert.deepEqual(rows.map(r => r.id), ["16023738"]);
  assert.equal(rows[0].year, 2000);
  await assert.rejects(api.downloadAlbum({ settings: f.settings, album, result: { ...rows[0], trackCount: 5 } }), /mismatch/);
  assert.equal(f.queue.length, 0);
});

test("Hindi and Arabic survive the query, distinct titles stay distinct", async t => {
  const f = await fixture(t);
  for (const title of ["गीत गोविन्द - मंगल गीत", "يا بلد", "Мой", "時", "Cafe\u0301"]) {
    f.rows = [{ ...ep, title }];
    assert.equal((await f.search({ ...album, title }))[0].title, title.normalize("NFC"));
    assert.equal(f.queries.at(-1), album.artist + " " + title.normalize("NFC"));
  }
  assert.notEqual(key("Мой"), key("Мои"));
  assert.notEqual(key("時"), key("詩"));
});

test("bilingual query fallback keeps identity checks", async t => {
  const f = await fixture(t);
  f.rows = [{ ...ep, title: "मंगल गीत" }];
  assert.deepEqual(await f.search({ ...album, title: "Mangal Geet मंगल गीत" }), []);
  assert.equal(f.queries[1], "मंगल गीत");
});

test("bounded quality and upgrades", async t => {
  const f = await fixture(t);
  const up = { currentTier: "flac-standard" };
  assert.deepEqual(await f.search(album, up), []);
  f.rows = [{ ...ep, audioQuality: "HI_RES_LOSSLESS" }];
  assert.equal((await f.search(album, up)).length, 1);
  f.settings.quality = "high";
  assert.deepEqual(await f.search(album, up), []);
  await f.start();
  assert.equal(f.queue[0].quality, "high");
  assert.equal(f.queue[0].atmosFilter, "none");
});

test("multi-disc album staged intact, unrelated folder preserved", async t => {
  const f = await fixture(t);
  await f.start();
  assert.equal(f.queue[0].url, "https://listen.tidal.com/album/16023738");
  assert.equal(f.queue[0].source, "lidarr");
  assert.equal(f.queue[0].type, "album");
  assert.deepEqual(await f.poll(), { done: false });
  await mkdir(path.join(f.settings.folder, "16023738"));
  for (const disc of ["CD1","CD2"]) {
    await mkdir(path.join(f.job, disc));
    for (const song of ["01","02"]) await writeFile(path.join(f.job, disc, song + ".flac"), disc + song);
  }
  f.queue[0].status = "finished";
  assert.deepEqual(await f.poll(), { done: true });
  assert.equal(await readFile(path.join(f.directory, "album/CD2/01.flac"), "utf8"), "CD201");
  assert.deepEqual((await readdir(f.settings.folder)).sort(), ["16023738", "stage"]);
  assert.equal(f.queue.length, 0);
});

test("incomplete, extra, empty and linked files fail without partial staging", async t => {
  const f = await fixture(t);
  await f.start();
  f.queue[0].status = "finished";
  for (let i = 1; i <= 5; i++) {
    await writeFile(path.join(f.job, i + ".flac"), i === 4 ? "" : "sample");
    await assert.rejects(f.poll(), /Expected/);
  }
  await symlink(f.directory, path.join(f.job, "other"));
  await assert.rejects(f.poll(), /link/);
  assert.deepEqual(await readdir(f.directory), []);
  assert.equal(f.queue.length, 1);
});

test("transient failure waits, wrong job and disappeared job fail", async t => {
  const f = await fixture(t);
  await f.start();
  for (const status of [429,503]) {
    f.responses["/api/queue/list"] = status;
    assert.deepEqual(await f.poll(), { done: false });
  }
  f.responses = {};
  f.queue[0].source = "tidarr";
  await assert.rejects(f.poll(), /does not match/);
  await assert.rejects(api.discard({ settings: f.settings, id: f.id }), /does not match/);
  f.queue = [];
  await assert.rejects(f.poll(), /left/);
});

test("credentials, bad root and malformed ID fail closed", async t => {
  const f = await fixture(t);
  await plugin.test(f);
  f.noToken = true;
  await assert.rejects(plugin.test(f), /Sign in/);
  f.responses["/api/settings"] = 401;
  await assert.rejects(f.search(), /401/);
  f.settings.folder = "/";
  await assert.rejects(plugin.test(f), /dedicated/);
  await assert.rejects(api.discard({ settings: f.settings, id: "../" }), /Invalid/);
});

test("both standalone client copies agree", async () => {
  assert.deepEqual(await readFile(new URL("./client.mjs", import.meta.url)),
    await readFile(new URL("../tidarr-tracks/client.mjs", import.meta.url)));
});
