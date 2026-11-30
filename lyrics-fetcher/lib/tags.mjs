// Audio helpers: extension check, sidecar names, tag probe, stem cleanup.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

export const AUDIO_EXT = new Set([
  ".flac",
  ".m4a",
  ".mp3",
  ".opus",
  ".ogg",
  ".oga",
  ".wav",
  ".aiff",
  ".aif",
  ".ape",
  ".wv",
  ".alac",
  ".m4b",
]);

const run = promisify(execFile);

export function isAudioPath(filePath) {
  return AUDIO_EXT.has(path.extname(String(filePath || "")).toLowerCase());
}

export function sidecarPaths(trackPath) {
  const base = path.join(
    path.dirname(trackPath),
    path.basename(trackPath, path.extname(trackPath)),
  );
  return { base, lrc: `${base}.lrc`, txt: `${base}.txt` };
}

function stripNamedPrefix(stem, name) {
  if (!name) return stem;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return stem.replace(new RegExp(`^${escaped}(?: \\(\\d{4}\\))? - `), "");
}

export function stripTrackPrefix(stem, artist, album) {
  let s = stem.replace(/^\d+(?:-\d+)?\s+-\s+/, "");
  s = stripNamedPrefix(s, artist);
  s = stripNamedPrefix(s, String(album || "").replace(/\s*\(\d{4}\)$/, ""));
  return s.replace(/^\d+\s+-\s+/, "");
}

export async function readTags(trackPath, { ffprobePath = "/usr/local/bin/ffprobe" } = {}) {
  try {
    const { stdout } = await run(
      ffprobePath,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:format_tags=artist,album_artist,album,title",
        "-of",
        "json",
        trackPath,
      ],
      { timeout: 5000 },
    );
    const format = JSON.parse(stdout).format || {};
    const tags = format.tags || {};
    const seconds = Number(format.duration);
    return {
      durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null,
      artist: tags.artist || tags.album_artist || null,
      title: tags.title || null,
      album: tags.album || null,
    };
  } catch {
    return {};
  }
}
