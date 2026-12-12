import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { sources, download } from "./feeds.js";

const hour = 3_600_000;
const pending = new Map();

async function readSource(file, source, load) {
  const saved = await readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  const now = Date.now();
  if (now < saved?.nextCheck) return saved.stories;
  const fresh = await load(source).catch(() => null);
  const entry = fresh
    ? { stories: fresh, time: now, nextCheck: now + 3 * hour }
    : {
        stories: now - saved?.time < 24 * hour ? saved.stories : null,
        time: saved?.time,
        nextCheck: now + 5 * 60_000,
      };
  const temp = file + "." + randomUUID();
  await writeFile(temp, JSON.stringify(entry));
  await rename(temp, file);
  return entry.stories;
}

export async function readFeeds({ settings, dataFolder }, load = download) {
  const results = await Promise.all(
    sources(settings.feeds).map((source) => {
      const key = createHash("sha256").update(source).digest("hex");
      const file = path.join(dataFolder, key + ".json");
      if (!pending.has(file)) {
        pending.set(
          file,
          readSource(file, source, load).finally(() => pending.delete(file)),
        );
      }
      return pending.get(file);
    }),
  );
  const feeds = results.filter(Boolean);
  if (!feeds.length)
    throw new Error("Couldn’t read any feeds. Check the feed URLs or try again later.");
  return feeds.flat();
}

const normalize = (text) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function forArtist(artist, stories) {
  const name = normalize(artist.name);
  const seen = new Set();
  const links = [];
  for (const { categories, ...story } of stories.sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
  )) {
    if (!name || seen.has(story.url)) continue;
    const tagged = categories.some((tag) => normalize(tag) === name);
    const inTitle =
      (!categories.length || name.includes(" ")) &&
      (" " + normalize(story.title) + " ").includes(" " + name + " ");
    if (!tagged && !inTitle) continue;
    links.push(story);
    seen.add(story.url);
    if (links.length === 12) break;
  }
  if (!links.length)
    return { message: "No recent stories about " + artist.name.slice(0, 300) + "." };
  return { message: artist.name.slice(0, 300), links };
}

export default {
  async test(input) {
    const stories = await readFeeds(input);
    return { message: "Found " + stories.length + " stories." };
  },
  actions: {
    async stories(input) {
      return forArtist(input.artist, await readFeeds(input));
    },
  },
};
