// Lookups that found nothing, kept two weeks so a sweep meeting the same track soon does not ask
// again. Adapted from the official Metadata plugin.
import fs from "node:fs/promises";
import path from "node:path";

const FILE = "misses.json";
export const KEEP_MS = 14 * 24 * 3600 * 1000;

export async function loadMisses(dataFolder) {
  const file = path.join(dataFolder, FILE);
  const saved = await fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  const now = Date.now();
  const entries = new Map(Object.entries(saved).filter(([, at]) => now - at < KEEP_MS));
  let changed = false;
  return {
    has: (key) => entries.has(key),
    add(key) {
      entries.set(key, Date.now());
      changed = true;
    },
    async save() {
      if (!changed) return;
      await fs.mkdir(dataFolder, { recursive: true });
      const working = `${file}.${process.pid}.tmp`;
      await fs.writeFile(working, JSON.stringify(Object.fromEntries(entries)));
      await fs.rename(working, file);
      changed = false;
    },
  };
}
