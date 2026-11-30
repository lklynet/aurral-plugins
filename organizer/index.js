import fs from "node:fs/promises";
import path from "node:path";
import { destination, readTemplates } from "./lib/names.js";
import { claimQueue, enqueue, releaseQueue } from "./lib/queue.js";
import { readTags } from "./lib/tags.js";

const DEFAULT_WAIT_MINUTES = 30;
// Aurral gives a scheduled run 10 minutes.
const BUDGET_MS = 8.5 * 60_000;
const COPIED = "copied.json";
const COVERS = /^(cover|folder|front)\.(jpe?g|png|webp)$/i;
const AUDIO = /\.(flac|mp3|m4a|ogg|oga|opus|wav|aac|ape|wv|wma|aiff?)$/i;

const exists = (target) =>
  fs.stat(target).then(
    (stat) => stat,
    () => null,
  );
const inside = (folder, target) => {
  const relative = path.relative(folder, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};
const signature = (stat) => `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
const withoutExtension = (file) => file.slice(0, -path.extname(file).length);

async function readOptions({ settings = {}, libraryFolder }) {
  const folder = String(settings.folder ?? "").trim();
  if (!folder || !path.isAbsolute(folder)) throw new Error("Enter the full path of your folder.");
  const [mine, library] = await Promise.all([
    fs.realpath(folder).catch(() => null),
    fs.realpath(libraryFolder).catch(() => path.resolve(libraryFolder)),
  ]);
  if (!mine) throw new Error(`${folder} doesn't exist, or Aurral can't see it.`);
  if (mine === library || inside(library, mine) || inside(mine, library))
    throw new Error("Your folder can't be the Library folder, inside it, or around it.");
  const wait = Number(settings.wait);
  return {
    folder: mine,
    library,
    templates: readTemplates(settings),
    waitMs: (Number.isFinite(wait) && wait >= 0 && settings.wait !== "" && settings.wait != null
      ? wait
      : DEFAULT_WAIT_MINUTES) * 60_000,
    dryRun: settings.dryRun === true,
  };
}

// Flow files and Aurral's other working folders start with _ and stay where they are.
const organizable = (options, filePath) =>
  inside(options.library, filePath) &&
  !path.relative(options.library, filePath).startsWith("_") &&
  AUDIO.test(filePath);

async function loadCopied(dataFolder) {
  try {
    const copied = JSON.parse(await fs.readFile(path.join(dataFolder, COPIED), "utf8"));
    return Array.isArray(copied) ? copied : [];
  } catch {
    return [];
  }
}

const saveCopied = (dataFolder, copied) =>
  fs.writeFile(path.join(dataFolder, COPIED), JSON.stringify(copied));

async function copyFile(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  const part = `${to}.part`;
  await fs.copyFile(from, part);
  const stat = await fs.stat(from);
  await fs.utimes(part, stat.atime, stat.mtime);
  await fs.rename(part, to);
}

// Removes the folders the plugin emptied, up to the Library folder. A folder that still holds
// anything but a cover the plugin copied stays.
async function removeEmptied(folder, library, covered) {
  for (let current = folder; inside(library, current); current = path.dirname(current)) {
    const names = await fs.readdir(current).catch(() => null);
    if (!names) return;
    if (names.some((name) => !(covered && COVERS.test(name)))) return;
    for (const name of names) await fs.rm(path.join(current, name));
    await fs.rmdir(current);
    covered = false;
  }
}

// The second half of a move. Aurral has had a run's time to find the copy in your folder, so
// when the original goes, the Library plays the copy instead of downloading the track again.
async function removeOriginals(copied, options, started) {
  const kept = [];
  for (const entry of copied) {
    if (entry.at > started - 60_000) {
      kept.push(entry);
      continue;
    }
    const [original, copy] = await Promise.all([exists(entry.from), exists(entry.to)]);
    if (!original) continue;
    if (!copy) {
      console.log(`${entry.to} is gone, so ${entry.from} stays in the Library folder.`);
      continue;
    }
    if (signature(original) !== entry.signature) {
      await copyFile(entry.from, entry.to);
      kept.push({ ...entry, at: Date.now(), signature: signature(original) });
      continue;
    }
    const folder = path.dirname(entry.from);
    const lyrics = `${withoutExtension(entry.from)}.lrc`;
    if (await exists(lyrics)) await fs.rename(lyrics, `${withoutExtension(entry.to)}.lrc`).catch(() => {});
    await fs.rm(entry.from);
    await removeEmptied(folder, options.library, entry.covered === true);
    console.log(`Moved ${path.relative(options.library, entry.from)} to ${entry.to}`);
  }
  return kept;
}

async function copyCover(fromFolder, toFolder) {
  const names = await fs.readdir(fromFolder).catch(() => []);
  const cover = names.find((name) => COVERS.test(name));
  if (!cover) return false;
  const existing = await fs.readdir(toFolder).catch(() => []);
  if (!existing.some((name) => COVERS.test(name)))
    await fs.copyFile(path.join(fromFolder, cover), path.join(toFolder, cover));
  return true;
}

// The first half of a move: copies each settled download into your folder under its new name.
async function copySettled(entries, copied, options, deadline) {
  const left = [];
  const pending = new Set(copied.map((entry) => entry.from));
  const albums = new Map();
  for (const entry of entries) {
    if (pending.has(entry.path) || !organizable(options, entry.path)) continue;
    if (!(await exists(entry.path))) continue;
    const folder = path.dirname(entry.path);
    const tags = readTags(entry.path, entry.track);
    albums.set(folder, [...(albums.get(folder) ?? []), { entry, tags }]);
  }
  for (const [folder, tracks] of albums) {
    const multiDisc = tracks.some(({ tags }) => tags.disc > 1 || tags.discCount > 1);
    for (const { entry, tags } of tracks) {
      if (Date.now() > deadline) {
        left.push(entry);
        continue;
      }
      const to = destination(
        options.folder,
        options.templates,
        tags,
        path.extname(entry.path).toLowerCase(),
        multiDisc,
      );
      if (!to || !inside(options.folder, to)) {
        console.log(`${entry.path} has no name to move to, so it stays.`);
        continue;
      }
      if (options.dryRun) {
        if (!entry.shown)
          console.log(`Would move ${path.relative(options.library, entry.path)} to ${to}`);
        left.push({ ...entry, shown: true });
        continue;
      }
      const original = await fs.stat(entry.path);
      const taken = await exists(to);
      if (taken && taken.size !== original.size) {
        console.log(`${to} already exists, so ${entry.path} stays in the Library folder.`);
        continue;
      }
      if (!taken) await copyFile(entry.path, to);
      const covered = await copyCover(folder, path.dirname(to)).catch(() => false);
      copied.push({ from: entry.path, to, at: Date.now(), signature: signature(original), covered });
    }
  }
  return left;
}

export default {
  async test(input) {
    const options = await readOptions(input);
    await fs.access(options.folder, fs.constants.W_OK).catch(() => {
      throw new Error(`Aurral can't write to ${options.folder}. Check its permissions.`);
    });
    const example = destination(
      options.folder,
      options.templates,
      { artist: "Radiohead", trackartist: "Radiohead", album: "OK Computer", year: 1997, disc: 1, track: 2, title: "Paranoid Android" },
      ".flac",
      false,
    );
    return { message: `A track would go to ${example}` };
  },
  events: {
    async "download.finished"({ dataFolder, track }) {
      if (track?.path) await enqueue(dataFolder, track.path, track);
    },
  },
  async scheduled(input) {
    const started = Date.now();
    const options = await readOptions(input);
    const { dataFolder } = input;
    const claim = await claimQueue(dataFolder);
    let copied = await loadCopied(dataFolder);
    let waiting = claim.entries;
    try {
      copied = await removeOriginals(copied, options, started);
      const newest = new Map();
      for (const entry of claim.entries) {
        const folder = path.dirname(entry.path);
        newest.set(folder, Math.max(newest.get(folder) ?? 0, entry.at));
      }
      const settled = (entry) => newest.get(path.dirname(entry.path)) <= started - options.waitMs;
      const left = await copySettled(
        claim.entries.filter(settled),
        copied,
        options,
        started + BUDGET_MS,
      );
      waiting = [...claim.entries.filter((entry) => !settled(entry)), ...left];
    } finally {
      await saveCopied(dataFolder, copied);
      await releaseQueue(dataFolder, claim, waiting);
    }
  },
};
