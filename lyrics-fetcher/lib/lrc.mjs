// LRC parsing, cleaning and validation. Pure functions only.

const STAMP = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/;
const OFFSET = /^\[offset:([+-]?\d+)\]$/i;
const WORD_TAG = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;
const CREDITS =
  /^(作词|作曲|编曲|制作人|词|曲|混音|母带|吉他|贝斯|鼓|和声|录音|出品|发行|监制|OP|SP|Producer|Composer|Lyricist|Arranger|Mixing|Mastering)\s*[:：]/i;

export function stripWordTags(text) {
  return String(text || "").replace(WORD_TAG, "");
}

function fractionToMs(frac) {
  if (!frac) return 0;
  return Math.round(Number(`0.${frac}`) * 1000);
}

export function parseLrc(text) {
  const lines = [];
  let offset = 0;
  for (const raw of stripWordTags(text).replace(/\r/g, "").split("\n")) {
    const o = raw.match(OFFSET);
    if (o) {
      offset = Number(o[1]);
      continue;
    }
    const m = raw.match(STAMP);
    if (!m) continue;
    const timeMs = Number(m[1]) * 60000 + Number(m[2]) * 1000 + fractionToMs(m[3]) + offset;
    lines.push({ timeMs: Math.max(0, timeMs), text: m[4].trim() });
  }
  return lines;
}

function stamp(timeMs) {
  const total = Math.max(0, Math.round(timeMs));
  const m = Math.floor(total / 60000);
  const s = (total % 60000) / 1000;
  return `[${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}]`;
}

function headerValue(v) {
  return String(v || "")
    .replace(/[[\]\r\n]/g, " ")
    .trim();
}

const norm = (s) => s.toLowerCase().replace(/\s+/g, " ");

export function toLrc(lines, meta = {}) {
  const sorted = lines
    .filter((l) => Number.isFinite(l.timeMs))
    .map((l, i) => ({ ...l, i }))
    .toSorted((a, b) => a.timeMs - b.timeMs || a.i - b.i);
  const header = [
    `[ar:${headerValue(meta.artist)}]`,
    `[ti:${headerValue(meta.title)}]`,
    `[al:${headerValue(meta.album)}]`,
    "[by:Aurral Lyrics]",
  ];
  if (meta.durationMs)
    header.push(
      `[length:${Math.floor(meta.durationMs / 1000 / 60)}:${String(Math.floor((meta.durationMs / 1000) % 60)).padStart(2, "0")}]`,
    );
  return `${header.join("\n")}\n${sorted.map((l) => `${stamp(l.timeMs)}${l.text}`).join("\n")}\n`;
}

export function cleanText(text, track = {}) {
  const rows = String(text || "")
    .replace(/\r/g, "")
    .split("\n");
  const out = [];
  for (let row of rows) {
    row = stripWordTags(row)
      .replace(/\[[a-z]+:.*?\]/gi, "")
      .trimEnd();
    const plain = row.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, "").trim();
    if (/^\d*\s*Contributors?.*?\bLyrics$/i.test(plain)) continue;
    if (/^(You might also like|Embed|\d+Embed)$/i.test(plain)) continue;
    if (CREDITS.test(plain)) continue;
    if (!plain && out.length && out[out.length - 1] === "") continue;
    out.push(row.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, (m) => m).trimEnd());
  }
  while (out.length && !out[0].trim()) out.shift();
  let joined = out.join("\n");
  if (track.title && track.artist) {
    const firstRow = out[0] || "";
    const first = firstRow.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, "").trim();
    if (first.length < 160 && first.includes(" - ") && !STAMP.test(first)) {
      if (norm(first).includes(norm(track.title)) && norm(first).includes(norm(track.artist))) {
        return out.slice(1).join("\n").trim();
      }
    }
  }
  return joined.trim();
}

export function toPlain(text, track = {}) {
  const cleaned = cleanText(text, track);
  const rows = cleaned
    .split("\n")
    .map((row) => row.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, ""));
  return rows
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function validateLrc(text, durationMs = 0) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > 262144) return { ok: false, reason: "too-large" };
  const rows = String(text || "")
    .split("\n")
    .filter((r) => r.trim() && !/^\[(ar|ti|al|by|length|offset|re|ve):/i.test(r.trim()));
  const stamped = rows
    .filter((r) => STAMP.test(r))
    .map((r) => parseLrc(r)[0])
    .filter(Boolean);
  if (stamped.length < 5) return { ok: false, reason: "too-few-lines" };
  if (stamped.length / rows.length < 0.8) return { ok: false, reason: "mostly-unstamped" };
  let backwards = 0;
  for (let i = 1; i < stamped.length; i++)
    if (stamped[i].timeMs < stamped[i - 1].timeMs) backwards++;
  if (backwards / stamped.length > 0.1) return { ok: false, reason: "not-monotonic" };
  const first = stamped[0].timeMs;
  const last = stamped[stamped.length - 1].timeMs;
  if (durationMs && first > durationMs + 5000) return { ok: false, reason: "first-late" };
  if (durationMs && last > durationMs + 20000) return { ok: false, reason: "last-late" };
  return { ok: true, lines: stamped.length };
}
