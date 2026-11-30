// QQ Music public endpoints. Line-synced LRC with Thai/K-pop coverage.
import { toLrc, toPlain, parseLrc, validateLrc } from "../lrc.mjs";

export const id = "qq";
export const kinds = ["synced", "plain"];

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, Referer: "https://y.qq.com/" };

export function healthUrl() {
  return "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=Rammstein%20Engel&format=json&n=1&p=1";
}

export async function search(track, ctx) {
  const q = new URLSearchParams({
    w: `${track.artist || ""} ${track.title || ""}`.trim(),
    format: "json",
    n: "5",
    p: "1",
  });
  const found = await ctx.http.getJson(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?${q}`, {
    headers: HEADERS,
    deadlineAt: ctx.deadlineAt,
  });
  const songs = found.body?.data?.song?.list;
  if (found.status !== 200 || !Array.isArray(songs)) return [];

  const out = [];
  for (const song of songs.slice(0, 3)) {
    if (!song.songmid) continue;
    const lyric = await ctx.http.getJson(
      `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${song.songmid}&format=json&nobase64=1`,
      { headers: HEADERS, deadlineAt: ctx.deadlineAt },
    );
    if (lyric.status !== 200 || !lyric.body) continue;
    const raw = lyric.body?.lyric || "";
    const synced = raw && parseLrc(raw).length >= 5 ? toLrc(parseLrc(raw), track) : null;
    const plain = raw ? toPlain(raw, track) : null;
    out.push({
      source: id,
      title: song.songname || "",
      artist: (song.singer || []).map((s) => s.name).join(", "),
      album: song.albumname || "",
      durationSec: song.interval || null,
      instrumental: !raw && !plain,
      synced: synced && validateLrc(synced, track.durationMs).ok ? synced : null,
      plain,
      url: `https://y.qq.com/n/ryqq/songDetail/${song.songmid}`,
    });
  }
  return out;
}
