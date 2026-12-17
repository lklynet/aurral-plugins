import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";

class TemporaryError extends Error {}

async function request(settings, route, method = "GET", body) {
  const base = new URL(settings.url.trim());
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash)
    throw new Error("Use a Tidarr HTTP(S) URL without credentials, query or fragment");
  const url = new URL(base.href.replace(/\/+$/, "") + route);
  const response = await fetch(url, {
    method, redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "X-Api-Key": settings.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(error => {
    if (error instanceof TypeError || error.name === "TimeoutError") throw new TemporaryError("Tidarr unavailable");
    throw error;
  });
  if (!response.ok) {
    const hint = [401,403].includes(response.status) ? " — check the API key and Tidal login"
      : response.status === 429 ? " — rate limited, retry later" : "";
    const Failure = response.status === 429 || response.status >= 500 ? TemporaryError : Error;
    throw new Failure(`Tidarr ${route.split("?")[0]} returned HTTP ${response.status}${hint}`);
  }
  if (method === "GET") return response.json();
  // /save returns plain text and /remove returns an empty response.
  if (response.status !== (method === "POST" ? 201 : 204)) throw new Error("Unexpected Tidarr response");
  await response.text();
}

async function root(settings) {
  if (!path.isAbsolute(settings.folder)) throw new Error("Use an absolute download folder");
  const folder = await realpath(settings.folder);
  if (folder === path.parse(folder).root || !(await lstat(folder)).isDirectory())
    throw new Error("Choose a dedicated download folder");
  await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  return folder;
}

const qualities = ["low", "normal", "high", "max"];
async function account(settings) {
  const { tiddl_config: config, noToken } = await request(settings, "/api/settings");
  if (noToken || !config?.auth?.country_code || !config.auth.user_id) throw new Error("Sign in to Tidal in Tidarr");
  const configured = config.download?.track_quality;
  const cap = settings.quality?.trim().toLowerCase();
  if ((cap && !qualities.includes(cap)) || (configured && !qualities.includes(configured)))
    throw new Error("Expected quality low, normal, high or max");
  const quality = cap && (!configured || qualities.indexOf(cap) < qualities.indexOf(configured)) ? cap : configured;
  const atmos = config.download?.atmos_filter;
  return { countryCode: config.auth.country_code, quality,
    atmosFilter: ["none","only","allow"].includes(atmos) ? atmos : undefined };
}

export async function test({ settings }) {
  await root(settings);
  const config = await account(settings);
  return { message: `Tidarr account configured (${config.countryCode}). Folder writable. Quality: ${config.quality || "server default"}.` };
}

export const validId = id => ["string","number"].includes(typeof id) && /^[1-9]\d{0,15}$/.test(String(id)) && Number.isSafeInteger(Number(id));
export const clean = value => typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu," ") : "";
// Keep letters, combining marks and symbols. Never transliterate an identity.
export const key = text => clean(text).toLowerCase().replace(/[\p{P}\p{Z}]+/gu," ").trim();
export const names = row => [...new Set([row.artist, ...(Array.isArray(row.artists) ? row.artists : [])]
  .map(a => clean(a?.name)).filter(Boolean))];

export async function searchContext(settings, upgrade) {
  const { countryCode, quality } = await account(settings);
  return async (kind, query) => {
    const params = new URLSearchParams({ query: clean(query), countryCode,
      deviceType: "BROWSER", locale: "en_US", limit: "30" });
    const response = await request(settings, "/proxy/tidal/v2/search?" + params);
    const items = response?.[kind]?.items ?? [];
    if (!Array.isArray(items)) throw new Error("Unexpected Tidarr search response");
    return items.filter(row => validId(row?.id) && clean(row.title) && names(row).length &&
      row.allowStreaming !== false && (!upgrade || better(row, quality, upgrade.currentTier)));
  };
}

// Only offer upgrades with affirmative quality evidence. Aurral verifies the actual audio.
function better(row, quality, current) {
  const tags = row.mediaMetadata?.tags;
  const hi = row.audioQuality === "HI_RES_LOSSLESS" || (Array.isArray(tags) && tags.includes("HIRES_LOSSLESS"));
  const lossless = hi || row.audioQuality === "LOSSLESS" || (Array.isArray(tags) && tags.includes("LOSSLESS"));
  if (!lossless || !["high","max"].includes(quality)) return false;
  if (current === "flac-standard") return quality === "max" && hi;
  return current !== "flac-hires";
}

const urlFor = (kind, id) => `https://listen.tidal.com/${kind}/${id}`;
export async function enqueue(kind, settings, result, count) {
  if (!validId(result.id)) throw new Error("Invalid Tidal ID");
  await root(settings);
  const { quality, atmosFilter } = await account(settings);
  // Distinct IDs avoid replacing requests from other clients or concurrent users.
  const prefix = kind === "album" ? `aurral-album-${count}-` : "aurral-";
  const id = prefix + result.id + "-" + randomUUID();
  await request(settings, "/api/save", "POST", { item: {
    id, type: kind, url: urlFor(kind, result.id), status: "queue_download",
    title: result.title, artist: result.artist, source: "lidarr", quality, atmosFilter,
  } });
  return { pending: id };
}

async function lookup(settings, kind, id) {
  const match = /^aurral-(?:album-([1-9]\d{0,3})-)?([1-9]\d{0,15})-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(id);
  if (!match || (match[1] ? "album" : "track") !== kind) throw new Error("Invalid Tidarr job ID");
  const { queue } = await request(settings, "/api/queue/list");
  if (!Array.isArray(queue)) throw new Error("Unexpected Tidarr queue response");
  const rows = queue.filter(row => row?.id === id);
  const item = rows[0];
  if (rows.length > 1 || (item && (item.type !== kind || item.source !== "lidarr" || item.url !== urlFor(kind, match[2]))))
    throw new Error("Tidarr job does not match this request");
  return { item, count: Number(match[1] || 1) };
}

async function list(folder, files = [], depth = 0) {
  if (depth > 12 || !(await lstat(folder)).isDirectory()) throw new Error("Expected a Tidarr job directory");
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Unexpected link in Tidarr output");
    if (entry.isDirectory()) await list(file, files, depth + 1);
    else if (entry.isFile() && /\.(flac|m4a|mp3|aac|ogg|opus|wav|alac)$/i.test(file)) files.push(file);
  }
  return files;
}

async function remove(settings, id, folder) {
  await request(settings, "/api/remove", "DELETE", { id });
  // Some Tidarr builds remove the queue record before finding its NZB directory.
  await rm(folder, { recursive: true, force: true });
}

async function stage(folder, directory, files, kind) {
  const temp = await mkdtemp(path.join(directory, ".tidarr-"));
  // Aurral checks the real filename against non-Latin titles even when tags match.
  const dest = kind === "album" ? "album" : path.basename(files[0]);
  try {
    for (const file of files) {
      const info = await lstat(file);
      if (!info.isFile() || !info.size || await realpath(file) !== file) throw new Error("Expected one non-empty regular file per track");
      const output = path.join(temp, kind === "album" ? path.relative(folder, file) : dest);
      await mkdir(path.dirname(output), { recursive: true });
      await copyFile(file, output, constants.COPYFILE_EXCL);
      if ((await lstat(output)).size !== info.size) throw new Error("Incomplete staged copy");
    }
    const target = path.join(directory, dest);
    if (await lstat(target).catch(e => { if (e.code !== "ENOENT") throw e; }))
      throw new Error("Staging destination already exists");
    await rename(kind === "album" ? temp : path.join(temp, dest), target);
    return kind === "album" ? { done: true } : { done: true, path: dest };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function lifecycle(kind) {
  return {
    async status({ settings, id, directory }) {
      const job = await lookup(settings, kind, id).catch(error => {
        if (!(error instanceof TemporaryError)) throw error;
        return null;
      });
      if (!job) return { done: false };
      const { item, count } = job;
      if (!item) throw new Error("Download left the Tidarr queue");
      if (item.skipped) throw new Error("Tidarr skipped this download");
      if (item.status === "error" || item.error === true) throw new Error(`Tidarr ${kind} download failed`);
      if (item.status !== "finished") return { done: false };
      const folder = path.join(await root(settings), id);
      const files = await list(folder);
      if (files.length !== count)
        throw new Error(`Expected ${count === 1 ? "one" : count} audio files from Tidarr, found ${files.length}`);
      const result = await stage(folder, directory, files, kind);
      try { await remove(settings, id, folder); }
      catch { console.warn("Check Tidarr cleanup for " + id); }
      return result;
    },
    async discard({ settings, id }) {
      const { item } = await lookup(settings, kind, id);
      if (item) await remove(settings, id, path.join(await root(settings), id));
    },
  };
}

// A second query helps when the provider knows only part of a bilingual credit.
// Search terms never replace the metadata used for identification.
export function queries(artist, title) {
  const variants = [artist + " " + title];
  const native = title.split(/\s+/u).filter(w => /\p{L}/u.test(w) && !/\p{Script=Latin}/u.test(w));
  if (/\p{Script=Latin}/u.test(title) && native.length) variants.push(native.join(" "));
  variants.push(title);
  return [...new Set(variants)];
}
export function label(row) {
  const version = clean(row.version);
  const title = clean(row.title);
  return version && !title.includes(version) ? title + " (" + version + ")" : title;
}
