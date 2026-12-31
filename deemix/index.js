import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

const CALL_MS = 50_000;
const MAX_TRACKLISTS = 3;
// deemix names a queue item by what it downloads and the bitrate, so that's a download's ID too.
const JOB = /^(track|album)_([1-9]\d{0,19})_([139])$/;
const FINISHED = ["completed", "withErrors", "failed"];
const SIGN_IN = "deemix isn't signed in to Deezer. Sign in on deemix's own page.";
const QUALITIES = {
  9: { name: "FLAC", format: "flac" },
  3: { name: "MP3 320", format: "mp3", bitrate: 320 },
  1: { name: "MP3 128", format: "mp3", bitrate: 128 },
};

// deemix is down or restarting, so a running download waits for it.
class Unavailable extends Error {}

const bitrateOf = (settings) => (settings.bitrate in QUALITIES ? Number(settings.bitrate) : 9);

// deemix signs in each browser session on its own, so every call shares one cookie.
const cookies = new Map();

function client(settings) {
  const base = String(settings.url ?? "").trim().replace(/\/+$/, "");
  const signal = AbortSignal.timeout(CALL_MS);
  return async function call(route, { method = "GET", query, body } = {}) {
    const response = await fetch(`${base}/api/${route}${query ? `?${new URLSearchParams(query)}` : ""}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookies.has(base) && { Cookie: cookies.get(base) }),
      },
      body: body && JSON.stringify(body),
      signal,
    }).catch(() => {
      throw new Unavailable(`Couldn't reach deemix at ${base}`);
    });
    const cookie = response.headers.get("set-cookie");
    if (cookie) cookies.set(base, cookie.split(";")[0]);
    if (response.status >= 500) throw new Unavailable(`deemix answered ${response.status}`);
    if (!response.ok) throw new Error(`deemix answered ${response.status}`);
    return response.json();
  };
}

// Connecting signs the session in with the login deemix saved, and restarts a waiting queue.
async function connect(call) {
  const first = await call("connect");
  const arl = first.singleUser?.arl;
  if (first.autologin === false || !arl) return first;
  // Older versions hand over the saved login instead.
  await call("loginArl", { method: "POST", body: { arl } });
  return call("connect");
}

async function signIn(call) {
  const connected = await connect(call);
  if (connected.autologin !== false) throw new Error(SIGN_IN);
  return connected.currentUser;
}

function planProblem(user, bitrate) {
  const refused =
    (bitrate === 9 && user?.can_stream_lossless === false) ||
    (bitrate === 3 && user?.can_stream_hq === false);
  return refused && `This Deezer account can't stream ${QUALITIES[bitrate].name}. Choose a lower quality.`;
}

async function downloadFolder(settings) {
  const folder = await realpath(settings.folder).catch(() => {
    throw new Error(`Aurral can't find deemix's download folder at ${settings.folder}`);
  });
  await access(folder, constants.R_OK | constants.W_OK | constants.X_OK).catch(() => {
    throw new Error(`Aurral can't write to deemix's download folder at ${settings.folder}`);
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
const isVarious = (artist) => key(artist) === "various artists";
const creditedTo = (row, artist) => key(row.artist?.name) === key(artist);
const secondsApart = (wanted, row) =>
  wanted.durationMs && row.duration ? Math.abs(wanted.durationMs / 1000 - row.duration) : null;

const TIERS = { 9: "flac", 3: "320", 1: "128" };

// deemix downloads exactly the chosen quality, so it's known whether that beats the current file.
function improves(bitrate, { currentTier }) {
  if (bitrate === 1 || currentTier?.startsWith("flac")) return false;
  return bitrate === 9 || !currentTier?.endsWith(TIERS[3]);
}

async function find(call, type, term, nb = 25) {
  const { data, error } = await call("search", { query: { term, type, start: 0, nb } });
  if (error) throw new Error(`Deezer's search failed: ${error}`);
  return (Array.isArray(data) ? data : []).filter((row) => row?.id && text(row.title));
}

// The first query uses Deezer's own search fields. "Volume" is often listed as "Vol."
const queriesFor = (field, artist, title) => {
  const quote = (value) => `"${value.replaceAll('"', " ")}"`;
  const named = isVarious(artist) ? "" : text(artist);
  return [
    ...new Set(
      [title, title.replace(/\bvolume(?=\s+[\divx])/gi, "Vol."), withoutNotes(title)]
        .filter(Boolean)
        .flatMap((name) =>
          named ? [`artist:${quote(named)} ${field}:${quote(name)}`, `${named} ${name}`] : [name],
        ),
    ),
  ];
};

const tracklists = new Map();

async function tracklist(call, albumId) {
  const saved = tracklists.get(albumId);
  if (saved) return saved;
  const album = await call("getTracklist", { query: { type: "album", id: albumId } });
  const tracks = (album.tracks ?? []).filter((row) => row?.id && row.type !== "disc_separator");
  if (!tracks.length) throw new Error("Deezer has no songs for this album");
  const found = { title: text(album.title), artist: text(album.artist?.name), tracks };
  if (tracklists.size >= 50) tracklists.delete(tracklists.keys().next().value);
  tracklists.set(albumId, found);
  return found;
}

function closeness(row, artist, title) {
  const wanted = new Set(words(title));
  const listed = words(row.title);
  const shared = listed.filter((word) => wanted.has(word)).length;
  return (creditedTo(row, artist) ? 10 : 0) + (2 * shared) / (listed.length + wanted.size || 1);
}

// The best album rows for a query, each with its tracklist.
async function albumsFor(call, query, { artist, title }, checked) {
  const rows = (await find(call, "album", query))
    .filter((row) => !checked.has(row.id))
    .sort((a, b) => closeness(b, artist, title) - closeness(a, artist, title))
    .slice(0, MAX_TRACKLISTS);
  for (const row of rows) checked.add(row.id);
  const lists = await Promise.all(
    rows.map((row) => tracklist(call, String(row.id)).catch(() => ({ tracks: [] }))),
  );
  return rows.map((row, i) => ({ ...row, tracks: lists[i].tracks }));
}

const toResult = (row, bitrate) => ({
  id: String(row.id),
  title: row.title,
  artist: text(row.artist?.name) || "Deezer",
  album: text(row.album?.title) || null,
  durationMs: row.duration > 0 ? row.duration * 1000 : null,
  format: QUALITIES[bitrate].format,
  bitrate: QUALITIES[bitrate].bitrate,
});

const DEEZER_LINK = /^(?:https?:\/\/)?(?:www\.|m\.)?deezer\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?track\/(\d{1,20})(?:[/?#]|$)/i;

async function linkedTrack(call, input) {
  const [, id] = DEEZER_LINK.exec(input) ?? [];
  if (!id) throw new Error("Paste a link to a single Deezer track, or type a search");
  const row = await call("analyzeLink", { query: { term: `https://www.deezer.com/track/${id}` } });
  if (!row?.id) throw new Error("Deezer doesn't have that track");
  return row;
}

async function search({ settings, track, upgrade, input }) {
  const bitrate = bitrateOf(settings);
  if (upgrade && !improves(bitrate, upgrade)) return [];
  const call = client(settings);
  await signIn(call);
  const [artist, title, album] = [text(track.artist), text(track.title), text(track.album)];
  const typed = key(input) === key(`${artist} ${title}`) ? "" : text(input);
  if (/^https?:\/\/|deezer\.com\//i.test(typed)) return [toResult(await linkedTrack(call, typed), bitrate)];
  if (typed) {
    const rows = await find(call, "track", typed, 50);
    return rows.filter((row) => row.readable !== false).map((row) => toResult(row, bitrate));
  }
  if (!title) return [];
  const found = new Map();
  const add = (rows) => {
    for (const row of rows) if (row.readable !== false) found.set(String(row.id), row);
  };
  const exact = (row) =>
    (isVarious(artist) || creditedTo(row, artist)) &&
    songKey(row.title) === songKey(title) &&
    (secondsApart(track, row) ?? 0) <= 10;
  const matched = () => [...found.values()].some(exact);
  for (const query of queriesFor("track", artist, title)) {
    add(await find(call, "track", query));
    if (matched()) break;
  }
  // Deezer's song search misses songs that its own albums list.
  if (!matched() && album) {
    const checked = new Set();
    for (const query of queriesFor("album", artist, album).slice(0, 2)) {
      for (const row of await albumsFor(call, query, { artist, title: album }, checked))
        add(
          row.tracks
            .filter((entry) => songKey(entry.title) === songKey(title))
            .map((entry) => ({ ...entry, album: { title: row.title } })),
        );
      if (matched()) break;
    }
  }
  return [...found.values()]
    .sort((a, b) => exact(b) - exact(a))
    .slice(0, 50)
    .map((row) => toResult(row, bitrate));
}

// Whether Deezer's tracklist holds the whole requested release. Aurral picks the files it wants
// and checks what arrives, so this only keeps other albums from being downloaded. Lengths vouch
// for a title or an artist Deezer spells differently.
function holdsRelease(row, album) {
  const left = new Set(row.tracks);
  const byArtist = isVarious(album.artist) || creditedTo(row, album.artist);
  return album.tracks.every((wanted) => {
    const match = [...left].find((entry) => {
      const apart = secondsApart(wanted, entry);
      const sameTitle = songKey(entry.title) === songKey(wanted.title);
      const samePlace =
        entry.track_position === wanted.trackNumber &&
        (entry.disk_number ?? 1) === (wanted.discNumber ?? 1);
      if (byArtist && sameTitle) return apart === null || apart <= 10;
      return apart !== null && apart <= 3 && (sameTitle || samePlace);
    });
    return match && left.delete(match);
  });
}

async function searchAlbum({ settings, album, upgrade }) {
  const bitrate = bitrateOf(settings);
  if (!text(album.title) || !album.tracks?.length || (upgrade && !improves(bitrate, upgrade))) return [];
  const call = client(settings);
  await signIn(call);
  const checked = new Set();
  let holding = [];
  for (const query of queriesFor("album", album.artist, text(album.title))) {
    holding = (await albumsFor(call, query, album, checked)).filter(
      (row) => row.tracks.some((entry) => entry.readable !== false) && holdsRelease(row, album),
    );
    if (holding.length) break;
  }
  return holding
    .sort((a, b) => a.tracks.length - b.tracks.length)
    .map((row) => ({
      id: String(row.id),
      title: row.title,
      artist: text(row.artist?.name) || text(album.artist) || row.title,
      trackCount: row.tracks.length,
      format: QUALITIES[bitrate].format,
      bitrate: QUALITIES[bitrate].bitrate,
    }));
}

function parseId(id) {
  const [, kind, deezerId, bitrate] = JOB.exec(id) ?? [];
  if (!kind) throw new Error("That isn't a deemix download");
  return { kind, deezerId, bitrate: Number(bitrate) };
}

// When each download was asked for. A file older than that was there already, and isn't
// Aurral's to move.
const askedAt = new Map();

const isFinished = ({ status }) => FINISHED.includes(status);

async function queueOf(call) {
  const { queue } = await call("getQueue");
  if (!queue || typeof queue !== "object") throw new Error("deemix sent an unexpected queue");
  return queue;
}

const remove = (call, uuid) => call("removeFromQueue", { method: "POST", query: { uuid } });

async function enqueue(call, id, user, queue) {
  const { kind, deezerId, bitrate } = parseId(id);
  if (queue[id]) {
    if (!isFinished(queue[id])) return;
    // deemix ignores a request for something it still lists, even when the file is long gone.
    await remove(call, id);
  }
  const { result, errid } = await call("addToQueue", {
    method: "POST",
    body: { url: `https://www.deezer.com/${kind}/${deezerId}`, bitrate },
  });
  if (result === true) {
    askedAt.set(id, Date.now());
    return;
  }
  if (errid === "NotLoggedIn") throw new Error(SIGN_IN);
  throw new Error(planProblem(user, bitrate) || `deemix refused the download: ${errid || "unknown error"}`);
}

async function download({ settings, result }) {
  const id = `track_${result.id}_${bitrateOf(settings)}`;
  const call = client(settings);
  await downloadFolder(settings);
  await enqueue(call, id, await signIn(call), await queueOf(call));
  return { pending: id };
}

const fileName = (...parts) => parts.filter(Boolean).join(" - ").replace(/[\\/]/g, " ");

// Deezer's tracklist, named like the files of a ripped album, so Aurral can pick the ones it
// wants. Songs Deezer can't stream aren't listed.
async function filesOf(call, id) {
  const { kind, deezerId, bitrate } = parseId(id);
  if (kind !== "album") return null;
  const { title, artist, tracks } = await tracklist(call, deezerId);
  const { format, bitrate: rate } = QUALITIES[bitrate];
  return {
    total: tracks.length,
    files: tracks
      .filter((track) => track.readable !== false)
      .map((track) => ({
        id: `track_${track.id}_${bitrate}`,
        path: [
          fileName(artist, title),
          `Disc ${track.disk_number ?? 1}`,
          `${fileName(
            // Aurral reads a listed file's quality from its name.
            rate && `[MP3 ${rate}]`,
            String(track.track_position ?? 0).padStart(2, "0"),
            isVarious(artist) && track.artist?.name,
            track.title,
          )}.${format}`,
        ].join("/"),
      })),
  };
}

async function listFiles({ settings, id }) {
  const call = client(settings);
  await connect(call);
  const album = await filesOf(call, id);
  return album && album.files.map((file) => ({ path: file.path, size: 0 }));
}

async function keepFiles({ settings, id, paths }) {
  const call = client(settings);
  await downloadFolder(settings);
  const user = await signIn(call);
  const album = await filesOf(call, id);
  if (!album) return;
  const kept = album.files.filter((file) => paths.includes(file.path));
  const queue = await queueOf(call);
  // deemix lists an album of one song as that song.
  if (kept.length === album.total && kept.length > 1) await enqueue(call, id, user, queue);
  else for (const file of kept) await enqueue(call, file.id, user, queue);
}

// A download's items in deemix's queue: the song or whole album itself, or each song kept.
async function itemsOf(call, id) {
  const queue = await queueOf(call);
  const album = queue[id] ? null : await filesOf(call, id);
  return [id, ...(album?.files ?? []).map((file) => file.id)].flatMap((uuid) =>
    queue[uuid] ? [{ uuid, item: queue[uuid] }] : [],
  );
}

function failure(items) {
  const [error] = items.flatMap(({ item }) => item.errors ?? []).filter(Boolean);
  return text(error?.message ?? error?.error ?? error) || "deemix couldn't download this";
}

// "...And Justice for All" is a folder name, not a way out.
const isInside = (relative) => Boolean(relative) && !/^\.\.(?:[\\/]|$)/.test(relative);

// Where Aurral sees a file that deemix saved, wherever each of them mounts the folder.
function localPath(folder, location, file) {
  const remote = /^[a-z]:|^\\\\/i.test(location) ? path.win32 : path.posix;
  const relative = remote.relative(location, file);
  if (!isInside(relative) || remote.isAbsolute(relative))
    throw new Error(`deemix saved a file outside its download folder: ${file}`);
  return path.join(folder, ...relative.split(remote.sep));
}

async function handOver(files, directory, libraryFolder) {
  const names = [];
  for (const [index, { file, since }] of files.entries()) {
    const info = await stat(file).catch(() => null);
    const base = path.basename(file);
    const name = names.includes(base) ? path.join(String(index), base) : base;
    const target = path.join(directory, name);
    names.push(name);
    if (!info) {
      // An earlier check moved it before it was cut short.
      if (await stat(target).catch(() => null)) continue;
      throw new Error(
        `Aurral found no file at ${file}. Check that the folder in the plugin's settings is the one deemix downloads to.`,
      );
    }
    await mkdir(path.dirname(target), { recursive: true });
    const keep =
      !(info.mtimeMs >= since) || (libraryFolder && isInside(path.relative(libraryFolder, file)));
    const working = `${target}.${randomUUID()}.part`;
    const moved = !keep && (await rename(file, working).then(() => true, () => false));
    if (!moved) await copyFile(file, working);
    await rename(working, target);
    if (!moved && !keep) await rm(file, { force: true });
  }
  return names;
}

async function status({ settings, id, directory, libraryFolder }) {
  const { kind } = parseId(id);
  const call = client(settings);
  try {
    const items = await itemsOf(call, id);
    if (!items.length) throw new Error("deemix no longer lists this download");
    // After a restart, deemix leaves its queue waiting until someone connects.
    if (items.some(({ item }) => item.status === "inQueue")) await connect(call);
    if (items.some(({ item }) => !isFinished(item))) return { done: false };
    const { settings: remote } = await call("getSettings");
    const folder = await downloadFolder(settings);
    const files = new Map(
      items.flatMap(({ uuid, item }) =>
        (item.files ?? []).map((file) => [text(file?.path), askedAt.get(uuid)]),
      ),
    );
    files.delete("");
    if (!files.size) throw new Error(failure(items));
    const names = await handOver(
      [...files].map(([file, since]) => ({
        file: localPath(folder, text(remote?.downloadLocation), file),
        since,
      })),
      directory,
      libraryFolder,
    );
    // A finished item left behind would answer the next request for the same song.
    for (const { uuid } of items) {
      askedAt.delete(uuid);
      await remove(call, uuid).catch((error) =>
        console.warn(`Couldn't clear ${uuid} from deemix: ${error.message}`),
      );
    }
    return kind === "track" ? { done: true, path: names[0] } : { done: true };
  } catch (error) {
    if (error instanceof Unavailable) return { done: false };
    throw error;
  }
}

export default {
  async test({ settings }) {
    const connected = await connect(client(settings));
    if ([false, "no", "no-network"].includes(connected.deezerAvailable))
      throw new Error("deemix can't reach Deezer");
    if (connected.autologin !== false) throw new Error(SIGN_IN);
    const problem = planProblem(connected.currentUser, bitrateOf(settings));
    if (problem) throw new Error(problem);
    await downloadFolder(settings);
    const name = text(connected.currentUser?.name);
    return { message: `Connected to deemix${name ? ` as ${name}` : ""}` };
  },
  downloadSource: {
    search,
    download,
    searchAlbum,
    downloadAlbum: ({ settings, result }) => {
      const id = `album_${result.id}_${bitrateOf(settings)}`;
      parseId(id);
      return { pending: id };
    },
    listFiles,
    keepFiles,
    status,
    async discard({ settings, id }) {
      parseId(id);
      const call = client(settings);
      for (const { uuid } of await itemsOf(call, id)) await remove(call, uuid);
    },
  },
};
