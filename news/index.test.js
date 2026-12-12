import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import plugin, { forArtist, readFeeds } from "./index.js";
import { parseStories, sources } from "./feeds.js";

const feed = "https://example.org/music/rss";
const rss = `<rss version="2.0"><channel><title>Music</title>
  <item><title>Inside The Cure’s studio</title><link>https://example.org/music/story</link><pubDate>Tue, 05 Jan 2021 10:00:00 GMT</pubDate></item>
  <item><title>The Cureless</title><link>https://example.org/no</link></item>
  <item><title>News</title><category>Björk</category><link>https://example.org/other</link></item>
  <item><title>The Cure</title><link>javascript:alert(1)</link></item>
</channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Side B</title>
  <entry><title>The Cure live</title><link href="https://example.org/live"/><updated>2021-01-06T01:00:00Z</updated></entry>
</feed>`;

test("RSS and Atom stories match names or tags, deduplicate and sort newest first", () => {
  const stories = [
    ...parseStories(rss, feed),
    ...parseStories(atom, feed),
    ...parseStories(rss, feed),
  ];
  const result = forArtist({ name: "The Cure" }, stories);
  assert.deepEqual(
    result.links.map((s) => s.url),
    ["https://example.org/live", "https://example.org/music/story"],
  );
  assert.equal(forArtist({ name: "Bjork" }, stories).links[0].title, "News");
  assert.equal(forArtist({ name: "Air" }, stories).links, undefined);
});

test("rejects private addresses and non-web feeds", () => {
  for (const value of [
    "http://[::1]",
    "http://10.0.0.2",
    "http://[::ffff:127.0.0.1]",
    "file:///a",
    "http://user:pass@example.org",
  ])
    assert.throws(() => sources(value));
});

test("overlapping lookups share one fetch and a failed source does not hide other stories", async (t) => {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "artist-news-"));
  t.after(() => rm(dataFolder, { recursive: true, force: true }));
  const settings = { feeds: feed + " https://broken.test/" };
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 12) });
  const calls = [];
  const load = async (url) => {
    calls.push(url);
    if (url !== feed) throw new Error("Unavailable");
    return parseStories(rss, feed);
  };
  const input = { dataFolder, settings };
  await Promise.all([readFeeds(input, load), readFeeds(input, load)]);
  await readFeeds(input, load);
  assert.deepEqual(calls.sort(), ["https://broken.test/", feed]);
  const answer = await plugin.actions.stories({
    dataFolder,
    settings: { feeds: feed },
    artist: { name: "The Cure" },
  });
  assert.equal(answer.links[0].subtitle, "Music");
  await assert.rejects(
    readFeeds({ dataFolder, settings: { feeds: "https://broken.test/" } }, load),
    /any feeds/,
  );
  t.mock.timers.tick(5 * 60_000);
  await readFeeds(input, load);
  assert.equal(calls.at(-1), "https://broken.test/");
  assert.equal(calls.length, 3);
  t.mock.timers.tick(3 * 3_600_000);
  const offline = async () => {
    throw new Error("Offline");
  };
  assert.ok((await readFeeds(input, offline)).length);
  t.mock.timers.tick(24 * 3_600_000);
  await assert.rejects(readFeeds(input, offline), /any feeds/);
});
