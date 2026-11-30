// LRCLIB: exact signature first, then search. Free, no key; client id raises limits.
import { toLrc, toPlain, parseLrc, validateLrc } from "../lrc.mjs";

export const id = "lrclib";
export const kinds = ["synced", "plain"];

export function healthUrl() {
  return "https://lrclib.net/api/get?artist_name=Rammstein&track_name=Engel&duration=264";
}

export async function search(track, ctx) {
  const base = String(ctx.settings?.lrclibUrl || "https://lrclib.net/api").replace(/\/$/, "");
  const headers = { "User-Agent": ctx.userAgent };
  if (ctx.settings?.lrclibAppId) headers["Lrclib-App-Id"] = ctx.settings.lrclibAppId;

  const q = new URLSearchParams({
    artist_name: track.artist || "",
    track_name: track.title || "",
  });
  if (track.album) q.set("album_name", track.album);
  if (track.durationMs) q.set("duration", String(Math.round(track.durationMs / 1000)));

  const exact = await ctx.http.getJson(`${base}/get?${q}`, { headers, deadlineAt: ctx.deadlineAt });
  if (exact.status === 200 && exact.body) return [candidate(exact.body, track)];

  const s = new URLSearchParams({ artist_name: track.artist || "", track_name: track.title || "" });
  const found = await ctx.http.getJson(`${base}/search?${s}`, {
    headers,
    deadlineAt: ctx.deadlineAt,
  });
  if (found.status !== 200 || !Array.isArray(found.body)) return [];
  return found.body.slice(0, 8).map((r) => candidate(r, track));
}

function candidate(record, track) {
  const synced =
    record.syncedLyrics && parseLrc(record.syncedLyrics).length >= 5
      ? toLrc(parseLrc(record.syncedLyrics), track)
      : null;
  const plain = record.plainLyrics ? toPlain(record.plainLyrics, track) : null;
  return {
    source: id,
    title: record.trackName || record.name || "",
    artist: record.artistName || "",
    album: record.albumName || "",
    durationSec: record.duration || null,
    instrumental: record.instrumental === true,
    synced: synced && validateLrc(synced, track.durationMs).ok ? synced : null,
    plain,
    url: record.id ? `https://lrclib.net/api/get/${record.id}` : null,
  };
}
