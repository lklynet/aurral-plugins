// Aurral plugin "lyrics-fetcher": queue lyric fetches and write .lrc/.txt sidecars.
import path from "node:path";
import { cfg } from "./lib/config.mjs";
import { claimQueue, enqueue, releaseQueue } from "./lib/queue.mjs";
import { createRun, describe, finishRun, processFiles } from "./lib/run.mjs";
import { runSelfTest } from "./lib/selftest.mjs";
import { sweep } from "./lib/sweep.mjs";
import { isAudioPath } from "./lib/tags.mjs";

// A folder is left alone until its downloads have stopped arriving for this long.
const SETTLE_MS = 5 * 60_000;
const MAX_TRIES = 3;
// Aurral gives a scheduled run 10 minutes and a background action 30.
const SCHEDULE_BUDGET_MS = 8.5 * 60_000;
const ACTION_BUDGET_MS = 28 * 60_000;

// Tests replace processFiles so no network or fixtures are needed.
export const runtime = { processFiles };

const pathsOf = (tracks) => {
  const seen = new Set();
  const paths = [];
  for (const track of tracks || []) {
    const filePath = track?.path;
    if (!filePath || !isAudioPath(filePath) || seen.has(filePath)) continue;
    seen.add(filePath);
    paths.push(filePath);
  }
  return paths;
};

async function runAction(input, paths) {
  const run = createRun(input, Date.now() + ACTION_BUDGET_MS);
  run.force = true;
  try {
    await runtime.processFiles(paths, run);
  } finally {
    await finishRun(run);
  }
  return { message: describe(run.summary) };
}

async function processDownloads(run, started) {
  const claim = await claimQueue(run.dataFolder);
  const newest = new Map();
  for (const entry of claim.entries) {
    const folder = path.dirname(entry.path);
    newest.set(folder, Math.max(newest.get(folder) ?? 0, entry.at));
  }
  const settled = (entry) => newest.get(path.dirname(entry.path)) <= started - SETTLE_MS;
  const ready = claim.entries.filter(settled);
  const waiting = claim.entries.filter((entry) => !settled(entry));

  let result = { left: ready.map((entry) => entry.path), cutShort: [], retry: [] };
  try {
    if (ready.length)
      result = await runtime.processFiles(
        ready.map((entry) => entry.path),
        run,
      );
  } finally {
    const left = new Set(result.left);
    const cutShort = new Set(result.cutShort);
    const kept = ready
      .filter((entry) => left.has(entry.path))
      .map((entry) =>
        cutShort.has(entry.path) ? { ...entry, cuts: (entry.cuts ?? 0) + 1 } : entry,
      );
    const tooBig = new Set(
      kept.filter((entry) => entry.cuts >= MAX_TRIES).map((entry) => path.dirname(entry.path)),
    );
    for (const folder of tooBig) console.log(`${folder}: too big for a scheduled run, skipped`);
    await releaseQueue(run.dataFolder, claim, [
      ...waiting,
      ...kept.filter((entry) => !tooBig.has(path.dirname(entry.path))),
    ]);
  }
}

export default {
  async test(input) {
    return runSelfTest(input);
  },

  events: {
    async "download.finished"({ settings, dataFolder, track }) {
      if (!track?.path || cfg(settings).disableOnDownload) return;
      await enqueue(dataFolder, track.path);
    },
  },

  actions: {
    "fetch-track": (input) => runAction(input, pathsOf(input.tracks)),
    "fetch-album": (input) => runAction(input, pathsOf(input.album?.tracks)),
    "fetch-playlist": (input) => runAction(input, pathsOf(input.playlist?.tracks)),
  },

  async scheduled(input) {
    const started = Date.now();
    const run = createRun(input, started + SCHEDULE_BUDGET_MS);
    try {
      await processDownloads(run, started);
      if (!run.options.disableSweep) await sweep(run);
    } finally {
      await finishRun(run);
    }
    if (run.summary.tracks || run.summary.skipped.size || run.summary.problems.size) {
      console.log(describe(run.summary));
    }
  },
};
