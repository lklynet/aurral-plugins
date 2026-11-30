// Pick the best lyrics across sources. Adapters and their transport are injected.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { scoreCandidate } from "./normalize.mjs";
import { wantsPlain, wantsSynced } from "./config.mjs";

export const ADAPTERS = {
  lrclib: () => import("./sources/lrclib.mjs"),
  lrcmux: () => import("./sources/lrcmux.mjs"),
  netease: () => import("./sources/netease.mjs"),
  qq: () => import("./sources/qq.mjs"),
  genius: () => import("./sources/genius.mjs"),
  lyricsovh: () => import("./sources/lyricsovh.mjs"),
};

function cacheKey(track, c) {
  return crypto
    .createHash("sha1")
    .update(
      `${track.artist}|${track.title}|${track.album}|${track.durationMs}|${c.format}|${c.minScore}`,
    )
    .digest("hex");
}

async function readCache(dir, key) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, key + ".json"), "utf8"));
    const ttl = raw.result ? 30 * 86400000 : 7 * 86400000;
    if (Date.now() - raw.at < ttl) return raw.result;
  } catch {
    // A missing or corrupt cache entry is a miss.
  }
  return undefined;
}

async function writeCache(dir, key, result) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, key + ".json"), JSON.stringify({ at: Date.now(), result }));
}

export async function resolveLyrics(track, c, ctxBase, options = {}) {
  const adapters = options.adapters || ADAPTERS;
  const cacheDir = ctxBase.cacheDir;
  const key = cacheKey(track, c);
  const deadlineAt = Date.now() + (options.budgetMs ?? 25000);
  const ctx = { ...ctxBase, deadlineAt };
  const cached = !options.refresh && cacheDir ? await readCache(cacheDir, key) : undefined;
  if (cached !== undefined && (!cached || c.format !== "synced-only" || cached.synced))
    return cached;

  let bestPlain = null;
  for (const source of c.sourceOrder) {
    if (Date.now() >= deadlineAt) break;
    const load = adapters[source];
    if (!load) continue;
    const adapter = typeof load === "function" ? await load() : load;
    if (c.format === "synced-only" && !adapter.kinds.includes("synced")) continue;

    let hits = [];
    try {
      hits = await adapter.search(track, ctx);
    } catch (err) {
      ctxBase.log?.(`${source}: ${err.message}`);
      continue;
    }

    const scored = hits
      .map((hit) => ({ hit, ...scoreCandidate(track, hit, c.durationToleranceSec) }))
      .filter((x) => x.reason === "ok" && x.score >= c.minScore)
      .toSorted((a, b) => b.score - a.score);

    if (wantsSynced(c)) {
      const synced = scored.find((x) => x.hit.synced && x.durationFit !== "poor");
      if (synced) {
        const result = { ...synced.hit, score: synced.score };
        if (cacheDir) await writeCache(cacheDir, key, result);
        return result;
      }
    }
    if (wantsPlain(c) && scored.length) {
      const plain = scored.find((x) => x.hit.plain);
      if (plain && (!bestPlain || plain.score > bestPlain.score))
        bestPlain = { ...plain.hit, score: plain.score };
    }
  }

  if (cacheDir) await writeCache(cacheDir, key, bestPlain);
  return bestPlain;
}
