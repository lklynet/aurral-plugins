const MAX_TRACKS = 5000;
const PAGE_SIZE = 100;
const INVALID = "Paste a public Deezer playlist link.";
const INCOMPLETE = "Deezer returned an incomplete playlist. Try again later.";

async function playlistId(link, signal) {
  let url = URL.parse(link);
  if (url?.origin === "https://link.deezer.com" && /^\/s\/[\w-]+$/.test(url.pathname)) {
    const response = await fetch(url, { redirect: "manual", signal });
    const location = response.headers.get("location");
    url = location && URL.parse(location);
  }
  if (!url || !["https://deezer.com", "https://www.deezer.com"].includes(url.origin))
    throw new Error(INVALID);
  const match = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/([1-9]\d{0,19})\/?$/i.exec(url.pathname);
  if (!match) throw new Error(INVALID);
  return match[1];
}

async function get(path, signal) {
  const response = await fetch("https://api.deezer.com/playlist/" + path, {
    signal,
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Deezer returned HTTP ${response.status}.`);
  const body = await response.json();
  if (body?.error) throw new Error("Deezer couldn't load this playlist. Check that it's public.");
  return body;
}

function song(row) {
  const artist = row?.artist?.name?.trim();
  const title = row?.title?.trim();
  if (!artist || !title) throw new Error(INCOMPLETE);
  return {
    artist,
    title,
    album: row.album?.title?.trim() || null,
    durationMs: Number.isFinite(row.duration) && row.duration > 0 ? row.duration * 1000 : null,
  };
}

async function importPlaylist({ url }) {
  const signal = AbortSignal.timeout(110000);
  const id = await playlistId(url, signal);
  const playlist = await get(id, signal);
  const total = playlist?.nb_tracks;
  const name = playlist?.title?.trim();
  if (!name || !Number.isSafeInteger(total) || total < 0 || playlist.public === false)
    throw new Error(INVALID);
  if (!total) throw new Error("This Deezer playlist is empty.");
  if (total > MAX_TRACKS) throw new Error("Choose a playlist with at most 5,000 tracks.");
  const tracks = [];
  const pages = new Set();
  while (tracks.length < total) {
    const page = await get(`${id}/tracks?index=${tracks.length}&limit=${PAGE_SIZE}`, signal);
    if (
      !Array.isArray(page?.data) ||
      page.data.length === 0 ||
      (page.total != null && page.total !== total) ||
      tracks.length + page.data.length > total
    )
      throw new Error(INCOMPLETE);
    tracks.push(...page.data.map(song));
    if (Boolean(page.next) !== tracks.length < total || (page.next && pages.has(page.next)))
      throw new Error(INCOMPLETE);
    pages.add(page.next);
  }
  const image = URL.parse(playlist.picture_xl || playlist.picture_big || playlist.picture);
  const artworkUrl =
    image?.protocol === "https:" && image.hostname.endsWith(".dzcdn.net") ? image.href : null;
  return { name: name.slice(0, 200), canonicalUrl: `https://www.deezer.com/playlist/${id}`, artworkUrl, tracks };
}

export default { importList: { fetch: importPlaylist } };
