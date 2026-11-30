// One run: its options, deadline, summary and per-file isolation.
import fs from "node:fs/promises";
import path from "node:path";
import { cfg } from "./config.mjs";
import { resolveLyrics } from "./fetch.mjs";
import { toPlain } from "./lrc.mjs";
import * as net from "./net.mjs";
import { checkTime, OutOfTime, PLUGIN_VERSION } from "./net.mjs";
import { loadMisses } from "./misses.mjs";
import { loadSeen, signature } from "./seen.mjs";
import { isAudioPath, readTags, stripTrackPrefix } from "./tags.mjs";
import { writeLyrics } from "./writer.mjs";

// Same list as the official Metadata plugin and Aurral's scanner.
export const INTERNAL_FOLDERS = new Set([
  "_fallback",
  "_flows",
  "_playlists",
  "_staging",
  "aurral-weekly-flow",
]);

export const isInternal = (name) => name.startsWith(".") || INTERNAL_FOLDERS.has(name);

export const audioFiles = async (folder) =>
  (await fs.readdir(folder).catch(() => []))
    .filter((name) => !name.startsWith(".") && isAudioPath(name))
    .map((name) => path.join(folder, name));

export async function albumFolders(run) {
  run.root ??= await fs.realpath(run.libraryFolder);
  const found = [];
  const walk = async (folder) => {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    if (
      entries.some(
        (entry) => entry.isFile() && !entry.name.startsWith(".") && isAudioPath(entry.name),
      )
    ) {
      found.push(path.relative(run.root, folder));
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !isInternal(entry.name)) await walk(path.join(folder, entry.name));
    }
  };
  await walk(run.root);
  return found.toSorted();
}

export function createRun({ settings, libraryFolder, dataFolder }, deadline) {
  const options = cfg(settings);
  return {
    options,
    settings,
    libraryFolder,
    dataFolder,
    deadline,
    root: null,
    seen: null,
    misses: null,
    sweeping: false,
    force: false,
    finished: new Set(),
    summary: {
      dryRun: options.dryRun,
      tracks: 0,
      written: 0,
      missed: 0,
      skipped: new Map(),
      problems: new Set(),
    },
  };
}

const skip = (run, reason) =>
  run.summary.skipped.set(reason, (run.summary.skipped.get(reason) ?? 0) + 1);

const NO_WRITE = new Set(["EACCES", "EPERM", "EROFS"]);

function problem(run, filePath, error) {
  const message = NO_WRITE.has(error.code)
    ? "the plugin isn't allowed to write to its folder"
    : error.message;
  run.summary.problems.add(filePath ? `${path.basename(filePath)}: ${message}` : message);
}

// Resolves a track to its file inside the Library, or the reason it is skipped.
async function checkPath(run, filePath) {
  if (!filePath) return { skip: "with no file" };
  if (!isAudioPath(filePath)) return { skip: "that aren't audio files" };
  run.root ??= await fs.realpath(run.libraryFolder).catch(() => null);
  if (!run.root) throw new Error(`Can't find the Library folder at ${run.libraryFolder}`);
  const real = await fs.realpath(filePath).catch(() => null);
  if (!real) return { skip: "that are missing" };
  const relative = path.relative(run.root, real);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return { skip: "outside the Library folder" };
  }
  if (relative.split(path.sep).slice(0, -1).some(isInternal)) {
    return { skip: "in Aurral's own folders" };
  }
  return { path: real };
}

async function guarded(run, filePath, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OutOfTime) throw error;
    problem(run, filePath, error);
    return undefined;
  }
}

export async function seenFor(run) {
  if (!run.seen) {
    const fingerprint = [
      PLUGIN_VERSION,
      run.options.format,
      run.options.minScore,
      run.options.writePlainCopy ? 1 : 0,
      run.options.overwriteExisting ? 1 : 0,
    ].join(":");
    run.seen = await loadSeen(run.dataFolder, fingerprint);
  }
  return run.seen;
}

async function missesFor(run) {
  run.misses ??= await loadMisses(run.dataFolder);
  return run.misses;
}

// Records a file as handled as it is now. A dry run changes nothing, so it records nothing.
async function remember(run, filePath) {
  if (run.options.dryRun || !run.root) return;
  const stat = await fs.stat(filePath).catch(() => null);
  if (stat) (await seenFor(run)).set(path.relative(run.root, filePath), signature(stat));
}

async function processTrack(run, filePath) {
  const resolve = run.resolve || resolveLyrics;
  const write = run.write || writeLyrics;
  const readTagsFor = run.tags || readTags;
  const check = await checkPath(run, filePath);
  if (check.skip) {
    skip(run, check.skip);
    return;
  }

  const c = run.options;
  const tags = await readTagsFor(check.path, { ffprobePath: c.ffprobePath });
  const folderAlbum = path.basename(path.dirname(check.path));
  const folderArtist = path.basename(path.dirname(path.dirname(check.path)));
  const artist = tags.artist || folderArtist;
  const album = tags.album || folderAlbum;
  const track = {
    title:
      tags.title ||
      stripTrackPrefix(path.basename(check.path, path.extname(check.path)), artist, album),
    artist,
    album,
    durationMs: tags.durationMs,
  };

  const misses = await missesFor(run);
  const missKey = `${track.artist}|${track.title}|${track.album}|${track.durationMs || ""}`;
  if (run.sweeping && misses.has(missKey)) {
    skip(run, "with no lyrics found recently");
    return;
  }

  const hit = await resolve(
    track,
    c,
    {
      settings: run.settings,
      userAgent: c.userAgent,
      http: net,
      cacheDir: path.join(run.dataFolder, "cache"),
      deadlineAt: run.deadline,
      log: (message) => console.log(message),
    },
    {
      refresh: run.force,
      budgetMs: Math.max(5000, Math.min(25000, run.deadline - Date.now())),
    },
  );
  run.summary.tracks++;
  if (!hit) {
    run.summary.missed++;
    misses.add(missKey);
    return;
  }

  const out = await write(
    check.path,
    { lrc: hit.synced, txt: hit.plain || (hit.synced ? toPlain(hit.synced, track) : null) },
    {
      format: c.format,
      force: run.force,
      overwrite: c.overwriteExisting,
      writePlainCopy: c.writePlainCopy,
      dryRun: c.dryRun,
      durationMs: track.durationMs,
    },
  );
  if (out.written.length || out.wouldWrite.length) run.summary.written++;
  await remember(run, check.path);
}

// Processes paths within the run's deadline. Throws OutOfTime with the remainder on its `result`.
export async function processFiles(paths, run) {
  const result = { left: [], cutShort: [], retry: [] };
  for (let index = 0; index < paths.length; index++) {
    const filePath = paths[index];
    if (run.finished.has(filePath)) continue;
    try {
      checkTime(run.deadline, 1000);
    } catch (error) {
      result.left.push(...paths.slice(index));
      result.cutShort.push(filePath);
      error.result = result;
      throw error;
    }
    try {
      await guarded(run, filePath, () => processTrack(run, filePath));
      run.finished.add(filePath);
    } catch (error) {
      if (error instanceof OutOfTime) {
        result.left.push(...paths.slice(index));
        result.cutShort.push(filePath);
        error.result = result;
        throw error;
      }
      problem(run, filePath, error);
    }
  }
  return result;
}

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// One line for the user, kept under the 500 character answer limit.
export function describe(summary) {
  const parts = [];
  if (summary.written) {
    parts.push(
      `${summary.dryRun ? "would write" : "wrote"} lyrics for ${count(summary.written, "track")}`,
    );
  }
  if (summary.missed) parts.push(`${summary.missed} had no match`);
  for (const [reason, n] of summary.skipped) parts.push(`${n} skipped ${reason}`);
  if (summary.problems.size) {
    parts.push(`${summary.problems.size} failed: ${[...summary.problems].slice(0, 3).join("; ")}`);
  }
  if (!parts.length) return "Nothing to do";
  return parts.join("; ").slice(0, 500);
}

export async function finishRun(run) {
  if (run.seen) await run.seen.save();
  if (run.misses) await run.misses.save();
}
