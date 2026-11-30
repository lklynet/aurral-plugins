// lyrics.ovh: plain-only fallback aggregator (Genius, AZLyrics, LyricsMania and others).
import { toPlain } from "../lrc.mjs";

export const id = "lyricsovh";
export const kinds = ["plain"];

export function healthUrl() {
  return "https://api.lyrics.ovh/v1/Rammstein/Engel";
}

export async function search(track, ctx) {
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(track.artist || "")}/${encodeURIComponent(track.title || "")}`;
  const res = await ctx.http.getJson(url, { deadlineAt: ctx.deadlineAt });
  if (res.status !== 200 || !res.body?.lyrics) return [];
  return [
    {
      source: id,
      title: track.title,
      artist: track.artist,
      album: "",
      durationSec: null,
      instrumental: false,
      synced: null,
      plain: toPlain(res.body.lyrics, track) || null,
      url,
    },
  ];
}
