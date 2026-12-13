import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "./index.js";

const read = (url = "https://www.deezer.com/en/playlist/123?utm_source=share") =>
  plugin.importList.fetch({ url });
const info = {
  title: " Live ",
  nb_tracks: 2,
  picture_xl: "https://cdn-images.dzcdn.net/images/cover.jpg",
};
const track = {
  artist: { name: " Trio " },
  title: " One ",
  album: { title: "Debut" },
  duration: 130,
};

test("imports short and localized links in order and never follows a page URL", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.origin === "https://link.deezer.com")
      return Response.redirect("https://www.deezer.com/fr/playlist/123");
    assert.equal(url.origin, "https://api.deezer.com");
    if (url.pathname === "/playlist/123") return Response.json(info);
    assert.equal(url.pathname, "/playlist/123/tracks");
    if (url.searchParams.get("index") === "0")
      return Response.json({ data: [track], next: "https://elsewhere.example/page" });
    assert.equal(url.searchParams.get("index"), "1");
    return Response.json({ data: [{ ...track, title: "Two" }] });
  });
  const result = await read();
  assert.deepEqual(result, await read("https://link.deezer.com/s/abcd"));
  assert.equal(result.canonicalUrl, "https://www.deezer.com/playlist/123");
  assert.equal(result.artworkUrl, info.picture_xl);
  assert.deepEqual(result.tracks[0], {
    artist: "Trio",
    title: "One",
    album: "Debut",
    durationMs: 130000,
  });
  assert.equal(result.tracks[1].title, "Two");
});

test("rejects unrelated links and refuses to sync a partial or changed playlist", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(info));
  await assert.rejects(read("https://deezer.com.invalid/playlist/123"), /public/);
  await assert.rejects(read("https://www.deezer.com/artist/123"), /public/);
  assert.equal(request.mock.callCount(), 0);
  for (const page of [
    { data: [track] },
    { data: [track, track], total: 3 },
    { data: [{}, track] },
    { data: [], next: "more" },
  ]) {
    request.mock.mockImplementation(async (url) =>
      Response.json(url.endsWith("/123") ? info : page),
    );
    await assert.rejects(read(), /incomplete/);
  }
  request.mock.mockImplementation(async () => Response.json({ ...info, nb_tracks: 5001 }));
  await assert.rejects(read(), /5,000/);
});
