import { clean, key, label, names, queries, searchContext, enqueue, lifecycle, test } from "./client.mjs";

function validCount(n) {
  return Number.isInteger(n) && n > 0 && n <= 1000;
}

async function searchAlbum({ settings, album, upgrade }) {
  const artist = clean(album.artist), title = clean(album.title);
  const count = album.tracks?.length;
  if (!key(artist) || !key(title) || (count && !validCount(count))) return [];
  const find = await searchContext(settings, upgrade);
  const results = new Map();
  let mismatch = false;
  for (const q of queries(artist, title)) {
    for (const row of await find("albums", q)) {
      const credit = names(row).find(a => key(a) === key(artist));
      if (!credit || key(label(row)) !== key(title)) continue;
      const trackCount = row.numberOfTracks ?? count;
      if (!validCount(trackCount) || (count && count !== trackCount)) {
        mismatch = true;
        continue;
      }
      const year = Number(String(row.releaseDate || "").slice(0,4));
      const id = String(row.id);
      if (!results.has(id)) results.set(id, {
        id, artist: credit, title: label(row), trackCount,
        ...(Number.isInteger(year) && year > 999 && year < 10000 && { year }),
      });
    }
    if (results.size) break;
  }
  if (!results.size && mismatch) console.warn("Tidarr Albums skipped a release with a missing or incompatible track count");
  return [...results.values()].slice(0,30);
}

async function downloadAlbum({ settings, result, album }) {
  const count = result.trackCount;
  if (!validCount(count) || (album?.tracks?.length && album.tracks.length !== count))
    throw new Error("Tidarr album track count mismatch");
  return enqueue("album", settings, result, count);
}

export default { test, downloadSource: { searchAlbum, downloadAlbum, ...lifecycle("album") } };
