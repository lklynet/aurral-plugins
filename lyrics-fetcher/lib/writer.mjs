// Sidecar writer. The final name only appears after the content is complete.
import fs from "node:fs/promises";
import path from "node:path";
import { validateLrc } from "./lrc.mjs";
import { AUDIO_EXT, sidecarPaths } from "./tags.mjs";

async function writeAtomic(target, content) {
  const part = `${target}.part`;
  await fs.writeFile(part, content, "utf8");
  await fs.rename(part, target);
}

export async function writeLyrics(trackPath, payload, opts = {}) {
  const ext = path.extname(trackPath).toLowerCase();
  if (!AUDIO_EXT.has(ext)) return { written: [], wouldWrite: [], skipped: ["not-audio"] };
  const stat = await fs.stat(trackPath).catch(() => null);
  if (!stat?.isFile()) return { written: [], wouldWrite: [], skipped: ["missing-track"] };

  const format = opts.format || "prefer-synced";
  const p = sidecarPaths(trackPath);
  const written = [];
  const wouldWrite = [];
  const skipped = [];

  const wantLrc = format !== "plain-only" && !!payload.lrc;
  const wantTxt =
    !!payload.txt &&
    (format === "both" ||
      format === "plain-only" ||
      (format === "prefer-synced" && (opts.writePlainCopy || !wantLrc)));
  const force = opts.force === true || opts.overwrite === true;

  if (wantLrc) {
    const check = validateLrc(payload.lrc, opts.durationMs || 0);
    if (!check.ok) skipped.push(`lrc-invalid:${check.reason}`);
    else if (!force && (await fs.stat(p.lrc).catch(() => null))) skipped.push("lrc-exists");
    else if (opts.dryRun) wouldWrite.push(p.lrc);
    else {
      await writeAtomic(p.lrc, payload.lrc);
      written.push(p.lrc);
    }
  }

  if (wantTxt) {
    if (!force && (await fs.stat(p.txt).catch(() => null))) skipped.push("txt-exists");
    else if (opts.dryRun) wouldWrite.push(p.txt);
    else {
      await writeAtomic(p.txt, `${payload.txt.trim()}\n`);
      written.push(p.txt);
    }
  }

  return { written, wouldWrite, skipped };
}
