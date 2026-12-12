import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, lstat, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";

async function request(settings, route, method = "GET", body) {
  const url = new URL(settings.url.replace(/\/+$/, "") + route);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Invalid Tidarr URL");
  const response = await fetch(url, {
    method,
    headers: { "X-Api-Key": settings.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Tidarr returned HTTP ${response.status}`);
  if (method === "GET") return response.json();
  await response.text();
}

async function root(settings) {
  if (!path.isAbsolute(settings.folder)) throw new Error("Use an absolute download folder");
  const folder = await realpath(settings.folder);
  if (folder === path.parse(folder).root) throw new Error("Choose a dedicated download folder");
  await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  return folder;
}

async function account(settings) {
  const { tiddl_config: config, noToken } = await request(settings, "/api/settings");
  if (noToken || !config?.auth?.country_code || !config.auth.user_id) throw new Error("Sign in to Tidal in Tidarr");
  return config;
}

async function search({ settings, track }) {
  if (!track.artist || !track.title) return [];
  const config = await account(settings);
  const params = new URLSearchParams({
    query: track.artist + " " + track.title,
    countryCode: config.auth.country_code,
    deviceType: "BROWSER", locale: "en_US", limit: "20",
  });
  const { tracks } = await request(settings, "/proxy/tidal/v2/search?" + params);
  const results = [];
  for (const t of tracks?.items ?? []) {
    const artist = t.artists?.[0]?.name || t.artist?.name;
    if (!artist || !t.title || !/^[1-9]\d*$/.test(String(t.id))) continue;
    const title = t.version && !t.title.includes(t.version) ? `${t.title} (${t.version})` : t.title;
    results.push({
      id: String(t.id), title, artist, album: t.album?.title,
      durationMs: t.duration > 0 ? Math.round(t.duration * 1000) : undefined,
    });
    if (results.length === 20) break;
  }
  return results;
}

const trackUrl = id => "https://listen.tidal.com/track/" + id;

async function download({ settings, result }) {
  if (!/^[1-9]\d*$/.test(result.id)) throw new Error("Invalid Tidal track ID");
  await root(settings);
  // Tidarr replaces an existing item with the same ID. Keep our jobs separate.
  const id = `aurral-${result.id}-${randomUUID()}`;
  await request(settings, "/api/save", "POST", { item: {
    id, type: "track", url: trackUrl(result.id), status: "queue_download",
    title: result.title, artist: result.artist, source: "lidarr",
  } });
  return { pending: id };
}

async function lookup(settings, id) {
  const match = /^aurral-([1-9]\d*)-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(id);
  if (!match) throw new Error("Invalid Tidarr Tracks job ID");
  const { queue } = await request(settings, "/api/queue/list");
  const item = queue.find(row => row.id === id);
  if (item && (item.type !== "track" || item.source !== "lidarr" || item.url !== trackUrl(match[1])))
    throw new Error("Tidarr job does not match this track");
  return item;
}

async function audioFiles(folder) {
  if (!(await lstat(folder)).isDirectory()) throw new Error("Expected a Tidarr job directory");
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Unexpected link in Tidarr output");
    if (entry.isDirectory()) files.push(...await audioFiles(file));
    if (entry.isFile() && /\.(flac|m4a|mp3|aac|ogg|opus|wav|alac)$/i.test(file)) files.push(file);
  }
  return files;
}

async function remove(settings, id, folder) {
  await request(settings, "/api/remove", "DELETE", { id });
  // Tidarr can leave the per-job folder behind after removing the queue entry.
  await rm(folder, { recursive: true, force: true });
}

async function status({ settings, id, directory }) {
  const item = await lookup(settings, id);
  if (!item) throw new Error("Track left the Tidarr queue");
  if (item.status === "error") throw new Error("Tidarr track download failed");
  if (item.status !== "finished") return { done: false };
  const folder = path.join(await root(settings), id);
  const files = await audioFiles(folder);
  if (files.length !== 1 || !(await lstat(files[0])).size)
    throw new Error("Expected one non-empty audio file from Tidarr");
  const name = "track" + path.extname(files[0]);
  await copyFile(files[0], path.join(directory, name), constants.COPYFILE_EXCL);
  try {
    await remove(settings, id, folder);
  } catch {
    console.warn("Check Tidarr cleanup for " + id);
  }
  return { done: true, path: name };
}

async function discard({ settings, id }) {
  if (await lookup(settings, id)) await remove(settings, id, path.join(await root(settings), id));
}

export default {
  async test({ settings }) {
    await root(settings);
    await account(settings);
    return { message: "Tidarr reports a Tidal account and the local folder is writable." };
  },
  downloadSource: { search, download, status, discard },
};
