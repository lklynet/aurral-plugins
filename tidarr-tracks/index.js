import { clean, key, label, names, queries, searchContext, enqueue, lifecycle, test } from "./client.mjs";

async function search({ settings, track, upgrade }) {
  const artist = clean(track.artist), title = clean(track.title);
  if (!artist || !title) return [];
  const find = await searchContext(settings, upgrade);
  const results = new Map();
  for (const q of queries(artist, title)) {
    for (const row of await find("tracks", q)) {
      const id = String(row.id);
      if (results.has(id)) continue;
      const credits = names(row);
      results.set(id, {
        id, title: label(row), artist: credits.find(a => key(a) === key(artist)) || credits[0],
        album: clean(row.album?.title) || undefined,
        durationMs: row.duration > 0 ? Math.round(row.duration * 1000) : undefined,
      });
    }
    if ([...results.values()].some(r => key(r.artist) === key(artist) && key(r.title) === key(title))) break;
  }
  const rank = r => 4 * (key(r.title) === key(title)) + 2 * (key(r.artist) === key(artist))
    + Number(!!track.album && key(track.album) === key(r.album));
  return [...results.values()].sort((a,b) => rank(b) - rank(a)).slice(0,30);
}

export default { test, downloadSource: {
  search, download: ({ settings, result }) => enqueue("track", settings, result), ...lifecycle("track"),
} };
