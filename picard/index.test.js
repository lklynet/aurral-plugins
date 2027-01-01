import assert from "node:assert/strict";
import test from "node:test";
import { openAlbumInPicard, openTracksInPicard, parsePicardUrl, testPicard } from "./index.js";

const RELEASE_ID = "11111111-2222-3333-4444-555555555555";
const RG_ID = "aaaaaaaa-2222-3333-4444-555555555555";
const REC_ID = "bbbbbbbb-2222-3333-4444-555555555555";

test("parsePicardUrl defaults to 127.0.0.1:8000 and rejects non-http schemes", () => {
  assert.deepEqual(parsePicardUrl(""), { origin: "http://127.0.0.1:8000", port: 8000 });
  assert.deepEqual(parsePicardUrl("http://192.168.1.5:8001/"), {
    origin: "http://192.168.1.5:8001",
    port: 8001,
  });
  assert.throws(() => parsePicardUrl("file:///etc/passwd"), /http/);
});

test("openAlbumInPicard calls /openalbum directly when release MBID is present", async () => {
  const calls = [];
  const answer = await openAlbumInPicard(
    {
      settings: { url: "http://127.0.0.1:8000" },
      album: { id: 1, title: "OK Computer", mbid: RELEASE_ID, releaseGroupMbid: RG_ID },
    },
    async (url) => {
      calls.push(url);
      return new Response("Nothing to see here.", { status: 200 });
    },
  );
  assert.deepEqual(calls, [`http://127.0.0.1:8000/openalbum?id=${RELEASE_ID}`]);
  assert.equal(answer.message, 'Sent "OK Computer" to MusicBrainz Picard.');
});

test("openAlbumInPicard resolves release from release group and falls back to MusicBrainz links when offline", async () => {
  const answer = await openAlbumInPicard(
    {
      settings: { url: "http://127.0.0.1:8002" },
      album: { id: 1, title: "OK Computer", mbid: null, releaseGroupMbid: RG_ID },
    },
    async (url) => {
      if (url.startsWith("https://musicbrainz.org/")) {
        return new Response(
          JSON.stringify({ releases: [{ id: RELEASE_ID, status: "Official" }] }),
          { status: 200 },
        );
      }
      throw new Error("ECONNREFUSED");
    },
  );
  assert.match(answer.message, /Couldn't reach Picard/);
  assert.equal(answer.links.length, 2);
  assert.equal(answer.links[0].url, `https://musicbrainz.org/release/${RELEASE_ID}?tport=8002`);
  assert.equal(answer.links[1].url, `https://musicbrainz.org/release-group/${RG_ID}?tport=8002`);
});

test("openTracksInPicard sends recordings via /opennat", async () => {
  const calls = [];
  const answer = await openTracksInPicard(
    {
      settings: {},
      tracks: [{ id: 1, title: "Let Down", artist: "Radiohead", mbid: REC_ID }],
    },
    async (url) => {
      calls.push(url);
      return new Response("ok", { status: 200 });
    },
  );
  assert.deepEqual(calls, [`http://127.0.0.1:8000/opennat?id=${REC_ID}`]);
  assert.equal(answer.message, 'Sent "Let Down" to MusicBrainz Picard.');
});

test("a Picard web page is linked after a send, and its address isn't the one Aurral calls", async () => {
  const settings = { url: "http://picard:8000", webPage: "https://picard.example.com/vnc/" };
  const links = [{ title: "Open Picard", url: "https://picard.example.com/vnc/" }];
  const calls = [];
  const send = async (url) => {
    calls.push(new URL(url).origin);
    return new Response("ok", { status: 200 });
  };
  const album = { id: 1, title: "OK Computer", mbid: RELEASE_ID };
  assert.deepEqual((await openAlbumInPicard({ settings, album }, send)).links, links);
  const tracks = [{ id: 1, title: "Let Down", mbid: REC_ID }];
  assert.deepEqual((await openTracksInPicard({ settings, tracks }, send)).links, links);
  assert.deepEqual(calls, ["http://picard:8000", "http://picard:8000"]);
  await assert.rejects(
    () => testPicard({ settings: { webPage: "picard.example.com" } }, send),
    /valid Picard web page/,
  );
  for (const webPage of [
    "http://192.168.1.5:5800",
    "http://[fd00::1]:5800",
    "http://localhost:5800",
    "http://picard.local",
    "https://me:secret@picard.example.com",
  ]) {
    await assert.rejects(
      () => openAlbumInPicard({ settings: { url: "http://picard:8000", webPage }, album }, send),
      /domain name/,
    );
  }
  assert.equal(calls.length, 2);
});

test("testPicard checks reachability", async () => {
  const ok = await testPicard({ settings: {} }, async () => new Response("Nothing to see here.", { status: 200 }));
  assert.match(ok.message, /Connected/);
  await assert.rejects(
    () => testPicard({ settings: {} }, async () => { throw new Error("ECONNREFUSED"); }),
    /Make sure Picard is running/,
  );
});
