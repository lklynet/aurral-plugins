// NetEase Cloud Music public endpoints. Line-synced LRC, strong Thai/K-pop coverage.
import { toLrc, toPlain, parseLrc, validateLrc } from "../lrc.mjs";

export const id = "netease";
export const kinds = ["synced", "plain"];

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, Referer: "https://music.163.com/" };

export function healthUrl() {
  return "https://music.163.com/api/search/get?s=Rammstein+Engel&type=1&limit=1";
}

export async function search(track, ctx) {
  const q = new URLSearchParams({
    s: `${track.artist || ""} ${track.title || ""}`.trim(),
    type: "1",
    limit: "5",
  });
  const found = await ctx.http.getJson(`https://music.163.com/api/search/get?${q}`, {
    headers: HEADERS,
    deadlineAt: ctx.deadlineAt,
  });
  const songs = found.body?.result?.songs;
  if (found.status !== 200 || !Array.isArray(songs)) return [];

  const out = [];
  for (const song of songs.slice(0, 3)) {
    const lyric = await ctx.http.getJson(
      `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&kv=1&tv=-1`,
      { headers: HEADERS, deadlineAt: ctx.deadlineAt },
    );
    if (lyric.status !== 200 || !lyric.body) continue;
    const raw = lyric.body?.lrc?.lyric || "";
    const synced = raw && parseLrc(raw).length >= 5 ? toLrc(parseLrc(raw), track) : null;
    const plain = raw ? toPlain(raw, track) : null;
    out.push({
      source: id,
      title: song.name || "",
      artist: (song.artists || song.ar || []).map((a) => a.name).join(", "),
      album: song.album?.name || song.al?.name || "",
      durationSec: (song.duration || song.dt || 0) / 1000 || null,
      instrumental: lyric.body?.nolyric === true || (lyric.body?.lrc?.lyric === "" && !plain),
      synced: synced && validateLrc(synced, track.durationMs).ok ? synced : null,
      plain,
      url: `https://music.163.com/song?id=${song.id}`,
    });
  }
  return out;
}
