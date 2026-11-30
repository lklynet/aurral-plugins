// Self test: prove the sources answer, ffprobe exists and the Library accepts a sidecar.
import fs from "node:fs/promises";
import path from "node:path";
import { cfg, wantsSynced } from "./config.mjs";
import { ADAPTERS, resolveLyrics } from "./fetch.mjs";
import * as net from "./net.mjs";
import { validateLrc } from "./lrc.mjs";
import { writeLyrics } from "./writer.mjs";

const SAMPLE = { title: "ความรัก", artist: "Bodyslam", album: "คราม", durationMs: 291000 };
const PROBE_TIMEOUT_MS = 8000;
const PROBE_WALL_MS = 10000;
const RESOLVE_BUDGET_MS = 12000;

function contextFor(settings, dataFolder, c) {
  return {
    settings,
    userAgent: c.userAgent,
    http: net,
    cacheDir: path.join(dataFolder, "cache"),
    deadlineAt: Date.now() + PROBE_WALL_MS,
    log: (message) => console.log(message),
  };
}

async function probeSources(names, byName, settings) {
  const c = cfg(settings);
  const deadlineAt = Date.now() + PROBE_WALL_MS;
  return Promise.all(
    names.map(async (name) => {
      const adapter = byName.get(name);
      try {
        const res = await net.getText(adapter.healthUrl(), {
          headers: { "User-Agent": c.userAgent, ...adapter.healthHeaders },
          timeoutMs: PROBE_TIMEOUT_MS,
          deadlineAt,
        });
        return { name, ok: res.status < 400, status: res.status };
      } catch (err) {
        return { name, ok: false, status: err.message };
      }
    }),
  );
}

export async function runSelfTest(input, deps = {}) {
  const { settings = {}, dataFolder, libraryFolder } = input;
  if (!libraryFolder) throw new Error("Aurral did not pass the Library folder");
  const c = cfg(settings);
  const probe = deps.probe || probeSources;
  const resolve = deps.resolve || resolveLyrics;
  const write = deps.write || writeLyrics;

  // ADAPTERS maps names to loaders; deps.adapters maps names to modules.
  const source = deps.adapters || ADAPTERS;
  const byName = new Map();
  for (const name of c.sourceOrder) {
    const entry = source[name];
    if (!entry) continue;
    byName.set(name, typeof entry === "function" ? await entry() : entry);
  }
  if (!byName.size) throw new Error("No known source is configured");

  const probes = await probe([...byName.keys()], byName, settings);
  const live = probes.filter((entry) => entry.ok);
  const dead = probes.filter((entry) => !entry.ok).map((entry) => `${entry.name}(${entry.status})`);
  if (!live.length) throw new Error(`No lyric source answers: ${dead.join(", ")}`);
  const syncedLive = live.filter((entry) => byName.get(entry.name).kinds.includes("synced"));
  if (wantsSynced(c) && !syncedLive.length)
    throw new Error(`No synced source answers: ${dead.join(", ")}`);

  if (deps.requireFfprobe !== false) {
    await fs.access(c.ffprobePath).catch(() => {
      throw new Error(`ffprobe is missing at ${c.ffprobePath}`);
    });
  }
  await fs.access(libraryFolder, fs.constants.W_OK).catch(() => {
    throw new Error(`The plugin is not allowed to write to the Library folder at ${libraryFolder}`);
  });

  const dir = await fs.mkdtemp(path.join(dataFolder, "selftest-"));
  try {
    const trackPath = path.join(dir, "probe.m4a");
    await fs.writeFile(trackPath, "probe");
    const order = (syncedLive.length ? syncedLive : live).map((entry) => entry.name);
    const hit = await resolve(
      SAMPLE,
      { ...c, sourceOrder: order },
      contextFor(settings, dataFolder, c),
      { adapters: Object.fromEntries(byName), refresh: true, budgetMs: RESOLVE_BUDGET_MS },
    );
    if (!hit) throw new Error(`No lyrics found for ${SAMPLE.artist} - ${SAMPLE.title}`);
    const out = await write(
      trackPath,
      { lrc: hit.synced, txt: hit.plain },
      { format: "both", force: true, durationMs: SAMPLE.durationMs },
    );
    if (!out.written.length) throw new Error(`Nothing was written (${out.skipped.join(", ")})`);
    if (hit.synced) {
      const text = await fs.readFile(path.join(dir, "probe.lrc"), "utf8");
      const check = validateLrc(text, SAMPLE.durationMs);
      if (!check.ok) throw new Error(`Written LRC failed validation: ${check.reason}`);
    }
    const format = hit.synced ? "synced" : "plain";
    const tail = dead.length ? `, dead: ${dead.join(", ")}` : "";
    return {
      message:
        `Library writable, ${live.length}/${probes.length} sources ok, wrote a ${format} hit via ${hit.source}${tail}`.slice(
          0,
          500,
        ),
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
