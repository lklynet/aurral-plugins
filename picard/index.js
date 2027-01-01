const DEFAULT_URL = "http://127.0.0.1:8000";
const USER_AGENT = "AurralPicardPlugin/0.2.0 ( https://github.com/lklynet/aurral-plugins )";
// Aurral refuses plugin links to private addresses and these local names.
const UNLINKABLE_HOST = /^(\[.*\]|[\d.]+|(.*\.)?(localhost|local|home\.arpa))\.?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseAddress(value, label, example) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Enter a valid ${label} like ${example}.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must start with http:// or https://.`);
  }
  return parsed;
}

// The page people open in their browser, which can differ from the address Aurral reaches.
function webPageLinks(settings) {
  const value = String(settings?.webPage || "").trim();
  if (!value) return {};
  const { href, hostname, username, password } = parseAddress(
    value,
    "Picard web page",
    "https://picard.example.com",
  );
  if (UNLINKABLE_HOST.test(hostname) || username || password) {
    throw new Error(
      "Picard web page needs a domain name like https://picard.example.com. Aurral can't link to IP addresses, localhost, .local names, or addresses with a password.",
    );
  }
  return { links: [{ title: "Open Picard", url: href }] };
}

export function parsePicardUrl(raw) {
  const value = String(raw || "").trim() || DEFAULT_URL;
  const parsed = parseAddress(value, "Picard URL", DEFAULT_URL);
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  return {
    origin: parsed.origin,
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8000,
  };
}

function validMbid(value) {
  const text = String(value || "").trim().toLowerCase();
  return UUID_RE.test(text) ? text : null;
}

async function resolveFirstReleaseMbid(releaseGroupMbid, fetchImpl = fetch) {
  const url = `https://musicbrainz.org/ws/2/release-group/${releaseGroupMbid}?inc=releases&fmt=json`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  const releases = Array.isArray(data?.releases) ? data.releases : [];
  const official = releases.find((r) => String(r?.status || "").toLowerCase() === "official");
  return validMbid((official || releases[0])?.id);
}

async function sendToPicard(origin, endpoint, mbid, fetchImpl = fetch) {
  const response = await fetchImpl(`${origin}/${endpoint}?id=${encodeURIComponent(mbid)}`, {
    signal: AbortSignal.timeout(4000),
  });
  return response.ok;
}

export async function openAlbumInPicard({ settings, album }, fetchImpl = fetch) {
  const { origin, port } = parsePicardUrl(settings?.url);
  const webPage = webPageLinks(settings);
  const releaseMbid = validMbid(album?.mbid);
  const releaseGroupMbid = validMbid(album?.releaseGroupMbid);
  const resolvedRelease =
    releaseMbid || (releaseGroupMbid ? await resolveFirstReleaseMbid(releaseGroupMbid, fetchImpl).catch(() => null) : null);

  if (!resolvedRelease && !releaseGroupMbid) {
    return { message: "This album does not have a MusicBrainz ID yet." };
  }

  const fallbackLinks = [];
  if (resolvedRelease) {
    fallbackLinks.push({
      title: `Open release "${album.title}" on MusicBrainz`,
      url: `https://musicbrainz.org/release/${resolvedRelease}?tport=${port}`,
      subtitle: "Click the green Tagger button on MusicBrainz to load it in Picard",
    });
  }
  if (releaseGroupMbid) {
    fallbackLinks.push({
      title: `Browse all editions of "${album.title}" on MusicBrainz`,
      url: `https://musicbrainz.org/release-group/${releaseGroupMbid}?tport=${port}`,
      subtitle: "MusicBrainz release group",
    });
  }

  if (resolvedRelease) {
    const sent = await sendToPicard(origin, "openalbum", resolvedRelease, fetchImpl).catch(() => false);
    if (sent) {
      return { message: `Sent "${album.title}" to MusicBrainz Picard.`, ...webPage };
    }
  }

  return {
    message: `Couldn't reach Picard at ${origin}. Open it on MusicBrainz to load with your desktop Picard:`,
    links: fallbackLinks,
  };
}

export async function openTracksInPicard({ settings, tracks }, fetchImpl = fetch) {
  const { origin, port } = parsePicardUrl(settings?.url);
  const webPage = webPageLinks(settings);
  const matched = (tracks || [])
    .map((track) => ({ track, mbid: validMbid(track?.mbid) }))
    .filter((entry) => entry.mbid);

  if (!matched.length) {
    return { message: "None of the selected tracks have a MusicBrainz recording ID." };
  }

  let sentCount = 0;
  for (const entry of matched.slice(0, 20)) {
    const ok = await sendToPicard(origin, "opennat", entry.mbid, fetchImpl).catch(() => false);
    if (ok) sentCount += 1;
    else break;
  }

  if (sentCount === matched.slice(0, 20).length) {
    return {
      message:
        sentCount === 1
          ? `Sent "${matched[0].track.title}" to MusicBrainz Picard.`
          : `Sent ${sentCount} tracks to MusicBrainz Picard.`,
      ...webPage,
    };
  }

  return {
    message: `Couldn't reach Picard at ${origin}. Open on MusicBrainz to load in desktop Picard:`,
    links: matched.slice(0, 12).map(({ track, mbid }) => ({
      title: track.title || mbid,
      url: `https://musicbrainz.org/recording/${mbid}?tport=${port}`,
      subtitle: track.artist || "MusicBrainz recording",
    })),
  };
}

export async function testPicard({ settings }, fetchImpl = fetch) {
  const { origin } = parsePicardUrl(settings?.url);
  webPageLinks(settings);
  try {
    const response = await fetchImpl(`${origin}/`, { signal: AbortSignal.timeout(4000) });
    if (response.status >= 500) {
      throw new Error(`Picard responded with HTTP ${response.status}.`);
    }
    return { message: `Connected to MusicBrainz Picard at ${origin}.` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Couldn't reach Picard at ${origin} (${detail}). Make sure Picard is running with Browser Integration enabled.`,
    );
  }
}

export default {
  test: testPicard,
  actions: {
    openAlbum: openAlbumInPicard,
    openTracks: openTracksInPicard,
  },
};
