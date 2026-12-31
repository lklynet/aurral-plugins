import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, link, lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";

const CALL_MS = 50_000;
const STAGE_MS = 40_000;
const MAX_TRACKLISTS = 3;
const AUDIO = /\.(flac|m4a|mp3|aac|ogg|opus|wav|alac)$/i;
const QUALITIES = ["low", "normal", "high", "max"];
const JOB = /^aurral-(track|album)-([1-9]\d{0,15})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Tidarr is down, restarting or rate limited, so a running download waits for it.
class Unavailable extends Error {}

function client(settings) {
  const base = String(settings.url ?? "").trim().replace(/\/+$/, "");
  const signal = AbortSignal.timeout(CALL_MS);
  return async function call(route, { method = "GET", body, query } = {}) {
    const response = await fetch(`${base}${route}${query ? `?${new URLSearchParams(query)}` : ""}`, {
      method,
      headers: { "X-Api-Key": settings.apiKey, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal,
    }).catch(() => {
      throw new Unavailable(`Couldn't reach Tidarr at ${base}`);
    });
    if (response.status === 401 || response.status === 403)
      throw new Error("Tidarr refused the request. Check the API key, and that Tidarr is signed in to Tidal.");
    if (response.status === 429 || response.status >= 500)
      throw new Unavailable(`Tidarr answered ${response.status}`);
    if (!response.ok) throw new Error(`Tidarr answered ${response.status}`);
    // Adding and removing downloads answer with plain text or nothing.
    return method === "GET" ? response.json() : response.text();
  };
}

async function account(call) {
  const { tiddl_config: config, noToken } = await call("/api/settings");
  if (noToken || !config?.auth?.country_code) throw new Error("Sign in to Tidal in Tidarr first");
  const { track_quality: quality, atmos_filter: atmosFilter } = config.download ?? {};
  return { countryCode: config.auth.country_code, quality, atmosFilter };
}

async function downloadFolder(settings) {
  const folder = await realpath(settings.folder).catch(() => {
    throw new Error(`Aurral can't find Tidarr's download folder at ${settings.folder}`);
  });
  await access(folder, constants.R_OK | constants.W_OK | constants.X_OK).catch(() => {
    throw new Error(`Aurral can't write to Tidarr's download folder at ${settings.folder}`);
  });
  return folder;
}

const text = (value) => (typeof value === "string" ? value.trim() : "");
const words = (value) =>
  text(value)
    .normalize("NFKD")
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word && word !== "and");
const key = (value) => words(value).join(" ");
const withoutNotes = (value) => text(value).replace(/\s*[([][^)\]]*[)\]]/g, "").trim();
const songKey = (value) => key(withoutNotes(value)) || key(value);
const credits = (row) =>
  [...new Set([row.artist, ...(row.artists ?? [])].map((artist) => text(artist?.name)))].filter(Boolean);
const creditedTo = (row, artist) => credits(row).some((name) => key(name) === key(artist));

function titleOf(row) {
  const [title, version] = [text(row.title), text(row.version)];
  return version && !title.includes(version) ? `${title} (${version})` : title;
}

const isVarious = (artist) => key(artist) === "various artists";
const has = (row, tag) => row.audioQuality === tag || row.mediaMetadata?.tags?.includes(tag);
const isHires = (row) => has(row, "HI_RES_LOSSLESS") || has(row, "HIRES_LOSSLESS");

// What Tidarr's quality setting gets from this release, as far as Tidal says.
function audioOf(row, quality) {
  if (!row.audioQuality && !row.mediaMetadata?.tags?.length) return { tier: null };
  if (quality === "max" && isHires(row)) return { tier: "hires", format: "flac" };
  if (!["low", "normal"].includes(quality) && (isHires(row) || has(row, "LOSSLESS")))
    return { tier: "lossless", format: "flac" };
  return quality === "low"
    ? { tier: "low", format: "m4a", bitrate: 96 }
    : { tier: "high", format: "m4a", bitrate: 320 };
}

// Only a release Tidal lists in a better quality is worth asking for again.
function improves(row, quality, { currentTier }) {
  const { tier } = audioOf(row, quality);
  if (currentTier === "flac-hires") return false;
  return tier === "hires" || (tier === "lossless" && currentTier !== "flac-standard");
}

async function searcher(call, upgrade) {
  const { countryCode, quality } = await account(call);
  const search = async (kind, query) => {
    const found = await call("/proxy/tidal/v2/search", {
      query: { query, countryCode, deviceType: "BROWSER", locale: "en_US", limit: "30" },
    });
    return (found?.[kind]?.items ?? []).filter(
      (row) =>
        row?.id &&
        text(row.title) &&
        credits(row).length &&
        row.allowStreaming !== false &&
        (!upgrade || improves(row, quality, upgrade)),
    );
  };
  return { search, quality, countryCode };
}

// Tidal can miss a title for its bracketed note, a credit written in two scripts, or "Volume"
// when it lists "Vol."
const queriesFor = (artist, title) => [
  ...new Set(
    [
      ...(isVarious(artist) ? [] : [`${artist} ${title}`, `${artist} ${withoutNotes(title)}`]),
      title,
    ]
      .flatMap((query) => [query, query.replace(/\bvolume(?=\s+[\divx])/gi, "Vol.")])
      .map((query) => query.normalize("NFC").trim())
      .filter(Boolean),
  ),
];

async function search({ settings, track, upgrade }) {
  const [artist, title] = [text(track.artist), text(track.title)];
  if (!title) return [];
  const tidal = await searcher(client(settings), upgrade);
  const exact = (row) => creditedTo(row, artist) && key(titleOf(row)) === key(title);
  const found = new Map();
  for (const query of queriesFor(artist, title)) {
    for (const row of await tidal.search("tracks", query)) found.set(String(row.id), row);
    if ([...found.values()].some(exact)) break;
  }
  return [...found.values()]
    .sort((a, b) => exact(b) - exact(a))
    .slice(0, 50)
    .map((row) => {
      const { format, bitrate } = audioOf(row, tidal.quality);
      return {
        id: String(row.id),
        title: titleOf(row),
        artist: credits(row).join(", "),
        album: text(row.album?.title) || null,
        durationMs: row.duration > 0 ? row.duration * 1000 : null,
        format,
        bitrate,
      };
    });
}

// A search reads the tracklists that listing and keeping an album's files need again.
const tracklists = new Map();

async function tracklist(call, albumId, countryCode) {
  const saved = tracklists.get(albumId);
  if (saved) return saved;
  const tracks = [];
  for (let offset = 0; ; offset += 100) {
    const page = await call(`/proxy/tidal/v1/albums/${albumId}/items`, {
      query: { countryCode, limit: "100", offset: String(offset) },
    });
    const items = page.items ?? [];
    tracks.push(...items.flatMap(({ type, item }) => (type === "track" && item?.id ? [item] : [])));
    if (!items.length || offset + items.length >= (page.totalNumberOfItems ?? 0)) break;
  }
  if (tracklists.size >= 50) tracklists.delete(tracklists.keys().next().value);
  tracklists.set(albumId, tracks);
  return tracks;
}

const secondsApart = (wanted, row) =>
  wanted.durationMs && row.duration ? Math.abs(wanted.durationMs / 1000 - row.duration) : null;

// Whether Tidal's tracklist holds the whole requested release. Aurral picks the files it wants
// and checks what arrives, so this only keeps other albums from being downloaded. Lengths vouch
// for a title or an artist Tidal spells differently.
function holdsRelease(row, tracks, album) {
  const left = new Set(tracks);
  const byArtist = isVarious(album.artist) || creditedTo(row, album.artist);
  return album.tracks.every((wanted) => {
    const match = [...left].find((entry) => {
      const apart = secondsApart(wanted, entry);
      const sameTitle = songKey(entry.title) === songKey(wanted.title);
      const samePlace =
        entry.trackNumber === wanted.trackNumber &&
        (entry.volumeNumber ?? 1) === (wanted.discNumber ?? 1);
      if (byArtist && sameTitle) return apart === null || apart <= 10;
      return apart !== null && apart <= 3 && (sameTitle || samePlace);
    });
    return match && left.delete(match);
  });
}

function closeness(row, album) {
  const wanted = new Set(words(album.title));
  const title = words(titleOf(row));
  const shared = title.filter((word) => wanted.has(word)).length;
  return (creditedTo(row, album.artist) ? 10 : 0) + (2 * shared) / (title.length + wanted.size || 1);
}

async function searchAlbum({ settings, album, upgrade }) {
  if (!text(album.title)) return [];
  const call = client(settings);
  const tidal = await searcher(call, upgrade);
  const wantedCount = album.tracks?.length ?? 0;
  const checked = new Set();
  let holding = [];
  for (const query of queriesFor(text(album.artist), text(album.title))) {
    const rows = (await tidal.search("albums", query)).filter((row) => !checked.has(String(row.id)));
    for (const row of rows) checked.add(String(row.id));
    const closest = rows.sort((a, b) => closeness(b, album) - closeness(a, album));
    if (wantedCount) {
      const candidates = closest
        .filter((row) => !row.numberOfTracks || row.numberOfTracks >= wantedCount)
        .slice(0, MAX_TRACKLISTS);
      const lists = await Promise.all(
        candidates.map((row) => tracklist(call, String(row.id), tidal.countryCode)),
      );
      holding = candidates.filter((row, i) => holdsRelease(row, lists[i], album));
    } else {
      holding = closest.filter((row) => isVarious(album.artist) || creditedTo(row, album.artist));
    }
    if (holding.length) break;
  }
  const extra = (row) => Math.abs((row.numberOfTracks ?? wantedCount) - wantedCount);
  return holding
    .sort((a, b) => (wantedCount ? extra(a) - extra(b) : 0))
    .slice(0, 50)
    .map((row) => {
      const { format, bitrate } = audioOf(row, tidal.quality);
      return {
        id: String(row.id),
        title: titleOf(row),
        artist: credits(row)[0],
        year: Number(text(row.releaseDate).slice(0, 4)) || null,
        trackCount: row.numberOfTracks ?? null,
        format,
        bitrate,
      };
    });
}

function parseId(id) {
  const [, kind, tidalId] = JOB.exec(id) ?? [];
  if (!kind) throw new Error("That isn't a Tidarr download");
  return { kind, tidalId };
}

// Tidarr's "lidarr" source leaves the finished files in its download folder, under the job's ID.
const enqueue = (call, { quality, atmosFilter }, job) =>
  call("/api/save", {
    method: "POST",
    body: {
      item: {
        ...job,
        url: `https://listen.tidal.com/${job.type}/${job.tidalId}`,
        status: "queue_download",
        source: "lidarr",
        quality,
        atmosFilter,
      },
    },
  });

// A download's jobs in Tidarr: the song or whole album itself, or one job for each song kept.
async function jobsOf(call, id) {
  const { queue } = await call("/api/queue/list");
  if (!Array.isArray(queue)) throw new Error("Tidarr sent an unexpected queue");
  return queue.filter(
    (job) => job?.id === id || (String(job?.id).startsWith(`${id}-`) && /^-\d+$/.test(job.id.slice(id.length))),
  );
}

async function download({ settings, result }) {
  const id = `aurral-track-${result.id}-${randomUUID()}`;
  const { tidalId } = parseId(id);
  const call = client(settings);
  await downloadFolder(settings);
  await enqueue(call, await account(call), {
    id, type: "track", tidalId, title: result.title, artist: result.artist,
  });
  return { pending: id };
}

const fileName = (...parts) => parts.filter(Boolean).join(" - ").replace(/[\\/]/g, " ");

// Tidal's tracklist, named like the files of a ripped album, so Aurral can pick the ones it wants.
async function albumOf(call, id) {
  const { kind, tidalId } = parseId(id);
  if (kind !== "album") return null;
  const user = await account(call);
  const { countryCode, quality } = user;
  const [album, tracks] = await Promise.all([
    call(`/proxy/tidal/v1/albums/${tidalId}`, { query: { countryCode } }),
    tracklist(call, tidalId, countryCode),
  ]);
  const artist = credits(album)[0];
  const files = tracks
    .filter((track) => track.allowStreaming !== false)
    .map((track) => {
      const { tier, format = ["low", "normal"].includes(quality) ? "m4a" : "flac" } = audioOf(track, quality);
      // Aurral reads a listed file's quality from its name.
      const label = { hires: "[24-bit FLAC]", high: "[AAC 320]" }[tier];
      const number = String(track.trackNumber ?? 0).padStart(2, "0");
      const by = isVarious(artist) && credits(track).join(", ");
      return {
        track,
        path: [
          fileName(artist, titleOf(album)),
          `Disc ${track.volumeNumber ?? 1}`,
          `${fileName(label, number, by, titleOf(track))}.${format}`,
        ].join("/"),
      };
    });
  return { tidalId, user, artist, title: titleOf(album), tracks, files };
}

async function listFiles({ settings, id }) {
  const album = await albumOf(client(settings), id);
  return album && album.files.map((file) => ({ path: file.path, size: 0 }));
}

async function keepFiles({ settings, id, paths }) {
  const call = client(settings);
  await downloadFolder(settings);
  const album = await albumOf(call, id);
  if (!album) return;
  const { tidalId, user, artist, title, tracks, files } = album;
  const kept = files.filter((file) => paths.includes(file.path));
  const jobs = kept.length === tracks.length
    ? [{ id, type: "album", tidalId, title, artist }]
    : kept.map(({ track }) => ({
        id: `${id}-${track.id}`,
        type: "track",
        tidalId: track.id,
        title: titleOf(track),
        artist: credits(track)[0],
      }));
  // Aurral asks again when a call fails halfway.
  const queued = new Set((await jobsOf(call, id)).map((job) => job.id));
  for (const job of jobs) if (!queued.has(job.id)) await enqueue(call, user, job);
}

async function audioIn(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && AUDIO.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

const sizeOf = async (file) => (await lstat(file).catch(() => null))?.size;

// Links each file into Aurral's folder, or copies it from another disk. A slow copy carries on in
// the next check. Returns the staged names, or null when there's more to do.
async function stage(folder, jobs, directory) {
  const deadline = Date.now() + STAGE_MS;
  const names = new Set();
  for (const job of jobs) {
    const root = path.join(folder, job.id);
    for (const file of await audioIn(root)) {
      const listed = path.relative(root, file);
      const name = names.has(listed) ? path.join(job.id, listed) : listed;
      const target = path.join(directory, name);
      names.add(name);
      if ((await sizeOf(target)) === (await sizeOf(file))) continue;
      if (Date.now() > deadline) return null;
      await mkdir(path.dirname(target), { recursive: true });
      const working = `${target}.${randomUUID()}.part`;
      await link(file, working).catch(() => copyFile(file, working));
      await rename(working, target);
    }
  }
  return [...names];
}

async function remove(call, folder, jobs) {
  for (const { id } of jobs) {
    await call("/api/remove", { method: "DELETE", body: { id } });
    await rm(path.join(folder, id), { recursive: true, force: true });
  }
}

async function status({ settings, id, directory }) {
  const { kind } = parseId(id);
  const call = client(settings);
  const jobs = await jobsOf(call, id).catch((error) => {
    if (error instanceof Unavailable) return null;
    throw error;
  });
  if (!jobs) return { done: false };
  if (!jobs.length) throw new Error("Tidarr no longer lists this download");
  if (jobs.some((job) => !["finished", "error"].includes(job.status))) return { done: false };
  const folder = await downloadFolder(settings);
  const finished = jobs.filter((job) => job.status === "finished");
  if (!finished.length) throw new Error("Tidarr couldn't download this");
  const names = await stage(folder, finished, directory);
  if (!names) return { done: false };
  if (!names.length)
    throw new Error(
      `Tidarr finished, but Aurral found no music in ${settings.folder}. Check that it's Tidarr's /shared/nzb_downloads folder.`,
    );
  await remove(call, folder, jobs).catch((error) =>
    console.warn(`Couldn't clean up ${id} in Tidarr: ${error.message}`),
  );
  return kind === "track" ? { done: true, path: names[0] } : { done: true };
}

export default {
  async test({ settings }) {
    const { quality } = await account(client(settings));
    await downloadFolder(settings);
    return {
      message: `Connected to Tidarr${QUALITIES.includes(quality) ? `, downloading in ${quality} quality` : ""}`,
    };
  },
  downloadSource: {
    search,
    download,
    searchAlbum,
    downloadAlbum: ({ result }) => {
      const id = `aurral-album-${result.id}-${randomUUID()}`;
      parseId(id);
      return { pending: id };
    },
    listFiles,
    keepFiles,
    status,
    async discard({ settings, id }) {
      parseId(id);
      const call = client(settings);
      await remove(call, await downloadFolder(settings), await jobsOf(call, id));
    },
  },
};
