// lrcmux: free aggregator (Deezer, KuGou, YouTube Music). 60 req/min, cache hits free.
import { toLrc, toPlain } from "../lrc.mjs";

export const id = "lrcmux";
export const kinds = ["synced", "plain"];

export function healthUrl() {
  return "https://api.lrcmux.dev/version";
}

export async function search(track, ctx) {
  const base = String(ctx.settings?.lrcmuxUrl || "https://api.lrcmux.dev").replace(/\/$/, "");
  const q = new URLSearchParams({
    artist: track.artist || "",
    title: track.title || "",
    format: "json",
    level: "line",
  });
  if (track.album) q.set("album", track.album);
  if (track.durationMs) q.set("duration", String(Math.round(track.durationMs / 1000)));
  if (ctx.settings?.lrcmuxSources) q.set("sources", ctx.settings.lrcmuxSources);

  const res = await ctx.http.getJson(`${base}/get?${q}`, {
    headers: { "User-Agent": ctx.userAgent },
    deadlineAt: ctx.deadlineAt,
  });
  if (res.status !== 200 || !res.body?.lines) return [];

  const meta = res.body.track || {};
  const stamped = res.body.lines.filter((l) => Number.isFinite(l.start));
  const synced =
    stamped.length >= 5
      ? toLrc(
          stamped.map((l) => ({ timeMs: l.start, text: l.text || "" })),
          track,
        )
      : null;
  const plain = toPlain(res.body.lines.map((l) => l.text || "").join("\n"), track);
  return [
    {
      source: id,
      title: meta.title || "",
      artist: meta.artist || "",
      album: meta.album || "",
      durationSec: meta.duration || null,
      instrumental: false,
      synced,
      plain: plain || null,
      url: res.body.meta?.source?.url || null,
    },
  ];
}
