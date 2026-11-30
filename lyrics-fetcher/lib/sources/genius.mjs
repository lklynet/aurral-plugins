// Genius: public search endpoint plus the song page. Plain lyrics only.
import { cleanText } from "../lrc.mjs";

export const id = "genius";
export const kinds = ["plain"];

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";

export function healthUrl() {
  return "https://genius.com/api/search/multi?q=Rammstein%20Engel";
}

export const healthHeaders = { "User-Agent": UA, Accept: "application/json" };

export async function search(track, ctx) {
  const q = new URLSearchParams({ q: `${track.artist || ""} ${track.title || ""}`.trim() });
  const found = await ctx.http.getJson(`https://genius.com/api/search/multi?${q}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    deadlineAt: ctx.deadlineAt,
  });
  if (found.status !== 200 || !found.body?.response?.sections) return [];

  const songs = [];
  for (const section of found.body.response.sections) {
    for (const hit of section.hits || []) {
      const r = hit.result;
      if (hit.type === "song" && r?.url && !/translation/i.test(r.title || "")) songs.push(r);
    }
  }

  const out = [];
  for (const song of songs.slice(0, 3)) {
    const page = await ctx.http.getText(song.url, {
      headers: { "User-Agent": UA },
      deadlineAt: ctx.deadlineAt,
    });
    if (page.status !== 200) continue;
    const text = cleanText(extractLyrics(page.text), track);
    out.push({
      source: id,
      title: song.title || "",
      artist: song.artist_names || "",
      album: song.album?.name || "",
      durationSec: null,
      instrumental: false,
      synced: null,
      plain: text || null,
      url: song.url,
    });
  }
  return out;
}

// Drop the header block(s) that Genius marks as selection-excluded.
function removeExcluded(html) {
  let cursor = 0;
  for (;;) {
    const marker = html.indexOf('data-exclude-from-selection="true"', cursor);
    if (marker === -1) return html;
    const start = html.lastIndexOf("<div", marker);
    const openEnd = html.indexOf(">", marker);
    if (start === -1 || openEnd === -1) return html;
    let depth = 1;
    const tag = /<\/?div\b[^>]*>/gi;
    tag.lastIndex = openEnd + 1;
    let match;
    let end = -1;
    while ((match = tag.exec(html))) {
      if (match[0][1] === "/") depth--;
      else depth++;
      if (depth === 0) {
        end = match.index;
        break;
      }
    }
    if (end === -1) return html;
    html = html.slice(0, start) + html.slice(end + 6);
    cursor = start;
  }
}

// Walk balanced <div data-lyrics-container="true"> blocks without a DOM parser.
export function extractLyrics(html) {
  html = removeExcluded(html);
  const blocks = [];
  let cursor = 0;
  while (true) {
    const marker = html.indexOf('data-lyrics-container="true"', cursor);
    if (marker === -1) break;
    const start = html.lastIndexOf("<div", marker);
    const openEnd = html.indexOf(">", marker);
    if (start === -1 || openEnd === -1) break;
    let depth = 1;
    const tag = /<\/?div\b[^>]*>/gi;
    tag.lastIndex = openEnd + 1;
    let match;
    let end = -1;
    while ((match = tag.exec(html))) {
      if (match[0][1] === "/") depth--;
      else depth++;
      if (depth === 0) {
        end = match.index;
        break;
      }
    }
    if (end === -1) break;
    blocks.push(html.slice(openEnd + 1, end));
    cursor = end + 6;
  }
  return blocks
    .join("<br>")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/…?\s*Read More\s*$/i, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}
