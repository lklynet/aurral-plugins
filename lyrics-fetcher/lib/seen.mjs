// What the plugin has handled: size and mtime of each file after its last change, under the
// plugin version and settings it used. Adapted from the official Metadata plugin.
import fs from "node:fs/promises";
import path from "node:path";

const FILE = "seen.json";
const SAVE_EVERY_MS = 60_000;

export const signature = (stat) => `${stat.size}:${Math.trunc(stat.mtimeMs)}`;

const read = (file) =>
  fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => null);

const filesOf = (saved, fingerprint) =>
  new Map(saved?.fingerprint === fingerprint ? Object.entries(saved.files ?? {}) : []);

export async function loadSeen(dataFolder, fingerprint) {
  const file = path.join(dataFolder, FILE);
  const files = filesOf(await read(file), fingerprint);
  const changes = new Map();
  let savedAt = Date.now();
  const seen = {
    matches: (key, value) => files.get(key) === value,
    set(key, value) {
      files.set(key, value);
      changes.set(key, value);
    },
    keepFolders(folders) {
      for (const key of files.keys()) {
        if (folders.has(path.dirname(key))) continue;
        files.delete(key);
        changes.set(key, null);
      }
    },
    async save() {
      if (!changes.size) return;
      const merged = filesOf(await read(file), fingerprint);
      for (const [key, value] of changes) {
        if (value === null) merged.delete(key);
        else merged.set(key, value);
      }
      await fs.mkdir(dataFolder, { recursive: true });
      const working = `${file}.${process.pid}.tmp`;
      await fs.writeFile(
        working,
        JSON.stringify({ fingerprint, files: Object.fromEntries(merged) }),
      );
      await fs.rename(working, file);
      changes.clear();
      savedAt = Date.now();
    },
    async saveNowAndThen() {
      if (Date.now() - savedAt > SAVE_EVERY_MS) await seen.save();
    },
  };
  return seen;
}
