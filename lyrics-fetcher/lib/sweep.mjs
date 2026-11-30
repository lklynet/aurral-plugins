// A nightly pass over the Library that opens only files new or changed since it last handled them.
// It saves its place, so a library too big for one run carries on in the next. Adapted from the
// official Metadata plugin.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { albumFolders, audioFiles, processFiles, seenFor } from "./run.mjs";

const STATE = "sweep.json";
const FOLDER_BUDGET_MS = 60_000;
const MAX_CUTS = 3;

const day = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

async function readState(dataFolder) {
  return fs
    .readFile(path.join(dataFolder, STATE), "utf8")
    .then(JSON.parse)
    .catch(() => null);
}

async function writeState(dataFolder, state) {
  const file = path.join(dataFolder, STATE);
  const working = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(working, JSON.stringify(state));
  await fs.rename(working, file);
}

export const SWEEP_HOURS = 6;

export const inWindow = (startHour, now) => (now.getHours() - startHour + 24) % 24 < SWEEP_HOURS;

export function nightOf(startHour, now) {
  const opened = new Date(now);
  if (now.getHours() < startHour) opened.setDate(opened.getDate() - 1);
  return day(opened);
}

export function due(state, options, now) {
  if (!inWindow(options.sweepHour, now)) return null;
  const sameDryRun = state && state.dryRun === options.dryRun;
  if (sameDryRun && state.next < state.folders.length) return "continue";
  if (sameDryRun && state.day === nightOf(options.sweepHour, now)) return null;
  return "start";
}

export async function sweep(run, now = new Date()) {
  let state = await readState(run.dataFolder);
  const next = due(state, run.options, now);
  if (!next) return null;

  if (next === "start") {
    state = {
      day: nightOf(run.options.sweepHour, now),
      dryRun: run.options.dryRun,
      startedAt: now.getTime(),
      folders: await albumFolders(run),
      next: 0,
    };
    await fs.mkdir(run.dataFolder, { recursive: true });
    await writeState(run.dataFolder, state);
    (await seenFor(run)).keepFolders(new Set(state.folders));
    console.log(`Started the nightly sweep of ${state.folders.length} album folders`);
  }

  run.sweeping = true;
  try {
    while (state.next < state.folders.length && run.deadline - Date.now() > FOLDER_BUDGET_MS) {
      const folder = state.folders[state.next];
      const root = path.join(run.root, folder);
      const files = (await audioFiles(root)).filter((file) => !run.finished.has(file));
      if (!files.length) {
        state.next++;
        continue;
      }
      try {
        await processFiles(files, run);
      } catch (error) {
        if (!error.result) throw error;
        state.cuts = state.cutFolder === folder ? (state.cuts ?? 0) + 1 : 1;
        state.cutFolder = folder;
        if (state.cuts < MAX_CUTS) {
          await writeState(run.dataFolder, state);
          break;
        }
        console.log(`${folder}: too big to finish in a scheduled run, so the sweep skipped it`);
      }
      state.next++;
      await writeState(run.dataFolder, state);
      if (run.seen) await run.seen.saveNowAndThen();
    }
  } finally {
    run.sweeping = false;
  }
  if (state.next >= state.folders.length && !state.finishedAt) {
    state.finishedAt = Date.now();
    console.log(`Finished the nightly sweep of ${state.folders.length} album folders`);
  }
  await writeState(run.dataFolder, state);
  return state;
}
