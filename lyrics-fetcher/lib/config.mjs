// Settings parsing. Every default lives here so a fresh install and Test behave.

import { HOMEPAGE, VERSION } from "./version.mjs";

export const KNOWN_SOURCES = ["lrclib", "lrcmux", "netease", "qq", "genius", "lyricsovh"];
export const FORMATS = ["synced-only", "prefer-synced", "both", "plain-only"];

const clamp = (n, lo, hi, fallback) =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;

export function cfg(settings = {}) {
  const format = FORMATS.includes(settings.lyricsFormat) ? settings.lyricsFormat : "prefer-synced";
  const order = String(settings.sourceOrder || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return {
    format,
    sourceOrder: order.length ? [...new Set(order)] : [...KNOWN_SOURCES],
    durationToleranceSec: clamp(Number(settings.durationToleranceSec), 1, 15, 3),
    minScore: clamp(Number(settings.minScore), 0.4, 0.95, 0.62),
    overwriteExisting: settings.overwriteExisting === true,
    writePlainCopy: settings.writePlainCopy === true,
    // Default-on flags are declared inverted: Aurral pre-fills booleans with false.
    disableOnDownload: settings.disableOnDownload === true,
    disableSweep: settings.disableSweep === true,
    sweepHour: clamp(Number(settings.sweepHour), 0, 23, 3),
    dryRun: settings.dryRun === true,
    ffprobePath: String(settings.ffprobePath || "/usr/local/bin/ffprobe"),
    userAgent: String(settings.userAgent || `AurralLyrics/${VERSION} ( ${HOMEPAGE} )`),
    lrclibAppId: String(settings.lrclibAppId || ""),
    lrcmuxSources: String(settings.lrcmuxSources || ""),
  };
}

export const wantsSynced = (c) => c.format !== "plain-only";

export const wantsPlain = (c) => c.format !== "synced-only";
