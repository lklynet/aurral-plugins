import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import plugin from "./index.js";

const source = plugin.downloadSource;
const track = { title: "Song", artist: "Artist" };
const result = { ...track, id: "123" };

async function setup(t) {
  const folder = await mkdtemp(path.join(tmpdir(), "tidarr-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const directory = path.join(folder, "stage");
  await mkdir(directory);
  const settings = { url: "http://tidarr:8484/", apiKey: "test", folder };
  const queue = [{ ...result, type: "track", status: "finished" }];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers["X-Api-Key"], "test");
    assert.equal(url.origin, "http://tidarr:8484");
    switch (url.pathname) {
      case "/api/settings":
        return Response.json({ tiddl_config: { auth: { country_code: "SA", user_id: "1" } } });
      case "/proxy/tidal/v2/search":
        assert.equal(url.searchParams.get("countryCode"), "SA");
        assert.equal(url.searchParams.get("query"), "Artist Song");
        return Response.json({ tracks: { items: [
          { id: 123, title: "Song", artists: [{ name: "Artist" }], duration: 32, album: { title: "LP" } },
        ] } });
      case "/api/save":
        assert.equal(init.method, "POST");
        queue.push(JSON.parse(init.body).item);
        return new Response("Created", { status: 201 });
      case "/api/queue/list":
        return Response.json({ queue });
      case "/api/remove": {
        assert.equal(init.method, "DELETE");
        const i = queue.findIndex(row => row.id === JSON.parse(init.body).id);
        assert.ok(i > 0);
        queue.splice(i, 1);
        return new Response(null, { status: 204 });
      }
      default: throw new Error("Unexpected route " + url);
    }
  });
  return { settings, directory, queue };
}

test("search uses account region and queues only the selected track, even with a matching user job", async t => {
  const { settings, directory, queue } = await setup(t);
  const hits = await source.search({ settings, track });
  assert.deepEqual(hits, [{ ...result, album: "LP", durationMs: 32000 }]);
  const { pending: id } = await source.download({ settings, result: hits[0] });
  assert.notEqual(id, "123");
  assert.equal(queue[1].type, "track");
  assert.equal(queue[1].url, "https://listen.tidal.com/track/123");
  assert.equal(queue[1].source, "lidarr");
  assert.deepEqual(await source.status({ settings, id, directory }), { done: false });
  const nested = path.join(settings.folder, id, "Artist", "LP");
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, "01 Song.flac"), "audio");
  await writeFile(path.join(nested, "cover.jpg"), "art");
  queue[1].status = "finished";
  const status = await source.status({ settings, id, directory });
  assert.equal(status.done, true);
  assert.equal(await readFile(path.join(directory, status.path), "utf8"), "audio");
  assert.deepEqual(await readdir(settings.folder), ["stage"]);
  assert.deepEqual(queue.map(x => x.id), ["123"]);
});

test("reject unsafe IDs and refuse cleanup of a different job", async t => {
  const { settings, queue } = await setup(t);
  await assert.rejects(source.discard({ settings, id: "../123" }), /Invalid/);
  const { pending: id } = await source.download({ settings, result });
  queue[1].type = "album";
  await assert.rejects(source.discard({ settings, id }), /does not match/);
  assert.equal(queue.length, 2);
});

test("cancellation only removes the selected request and a missing item is harmless", async t => {
  const { settings, queue } = await setup(t);
  const { pending: id } = await source.download({ settings, result });
  const other = await source.download({ settings, result });
  await source.discard({ settings, id });
  await source.discard({ settings, id });
  assert.deepEqual(queue.map(x => x.id), ["123", other.pending]);
});

test("failed, empty, multiple and symlink outputs never enter staging", async t => {
  const { settings, directory, queue } = await setup(t);
  const { pending: id } = await source.download({ settings, result });
  const check = () => source.status({ settings, directory, id });
  queue[1].status = "error";
  await assert.rejects(check(), /failed/);
  queue[1].status = "finished";
  const folder = path.join(settings.folder, id);
  await mkdir(folder);
  await assert.rejects(check(), /Expected one/);
  await writeFile(path.join(folder, "a.flac"), "");
  await assert.rejects(check(), /Expected one/);
  await writeFile(path.join(folder, "b.flac"), "audio");
  await assert.rejects(check(), /Expected one/);
  await symlink(directory, path.join(folder, "link"));
  await assert.rejects(check(), /Unexpected link/);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(queue.length, 2);
});

test("preserve the original Japanese filename for Aurral recording verification", async t => {
  const { settings, directory, queue } = await setup(t);
  const { pending: id } = await source.download({ settings, result });
  const folder = path.join(settings.folder, id, "松原みき");
  const name = "02. SEE-SAW LOVE(シーソー・ラブ).flac";
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, name), "audio");
  queue[1].status = "finished";
  const status = await source.status({ settings, id, directory });
  assert.deepEqual(status, { done: true, path: name });
  assert.equal(await readFile(path.join(directory, name), "utf8"), "audio");
});
