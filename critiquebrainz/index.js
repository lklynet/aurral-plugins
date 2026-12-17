const API_BASE = "https://critiquebrainz.org/ws/1";
const SITE_BASE = "https://critiquebrainz.org";
const USER_AGENT = "AurralCritiqueBrainzPlugin/0.1.0 ( https://github.com/lklynet/aurral-plugins )";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANG_RE = /^[a-z]{2,3}$/i;

function validMbid(value) {
  const text = String(value || "").trim().toLowerCase();
  return UUID_RE.test(text) ? text : null;
}

function summarize(text) {
  const clean = String(text || "")
    .replace(/[#*_`>~]+/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= 160) return clean;
  return clean.slice(0, 157).trimEnd() + "...";
}

function formatReviewLink(review) {
  const author = review?.user?.display_name || "CritiqueBrainz reviewer";
  const rating = Number.isFinite(Number(review?.rating)) ? `${review.rating}/5` : null;
  const snippet = summarize(review?.text);
  const title = snippet || (rating ? `Rated ${rating} by ${author}` : `Review by ${author}`);
  const subtitle = [rating, author].filter(Boolean).join(" · ");
  const published = review?.created ? Date.parse(review.created) : NaN;
  return {
    title,
    url: `${SITE_BASE}/review/${encodeURIComponent(review.id)}`,
    subtitle,
    ...(Number.isFinite(published) ? { timestamp: published } : {}),
  };
}

export async function fetchReviews({ entityId, entityType, label, settings }, fetchImpl = fetch) {
  const mbid = validMbid(entityId);
  if (!mbid) {
    return { message: `"${label}" does not have a MusicBrainz ID yet.` };
  }
  const params = new URLSearchParams({
    entity_id: mbid,
    entity_type: entityType,
    sort: "popularity",
    limit: "10",
  });
  const lang = String(settings?.language || "").trim().toLowerCase();
  if (LANG_RE.test(lang)) params.set("language", lang);

  const response = await fetchImpl(`${API_BASE}/review/?${params.toString()}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error(`CritiqueBrainz returned HTTP ${response.status}.`);
  }
  const data = await response.json();
  const reviews = Array.isArray(data?.reviews) ? data.reviews.filter((r) => validMbid(r?.id)) : [];
  const writeUrl = `${SITE_BASE}/review/write?${encodeURIComponent(entityType)}=${encodeURIComponent(mbid)}`;
  const links = reviews.map(formatReviewLink);
  links.push({
    title: reviews.length ? `Write a review for "${label}" on CritiqueBrainz` : `Be the first to review "${label}" on CritiqueBrainz`,
    url: writeUrl,
    subtitle: "CritiqueBrainz",
  });

  return {
    message: reviews.length
      ? `${reviews.length} CritiqueBrainz review${reviews.length === 1 ? "" : "s"} for "${label}"`
      : `No CritiqueBrainz reviews yet for "${label}".`,
    links,
  };
}

export async function testCritiqueBrainz(_input, fetchImpl = fetch) {
  const response = await fetchImpl(`${API_BASE}/review/?limit=1`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error(`CritiqueBrainz returned HTTP ${response.status}.`);
  }
  const data = await response.json();
  const count = Number(data?.count || 0);
  return {
    message: count > 0
      ? `Connected to CritiqueBrainz (${count.toLocaleString("en-US")} reviews available).`
      : "Connected to CritiqueBrainz.",
  };
}

export default {
  test: testCritiqueBrainz,
  actions: {
    albumReviews({ settings, album }) {
      return fetchReviews({
        entityId: album?.releaseGroupMbid || album?.mbid,
        entityType: "release_group",
        label: album?.title || "this album",
        settings,
      });
    },
    artistReviews({ settings, artist }) {
      return fetchReviews({
        entityId: artist?.mbid,
        entityType: "artist",
        label: artist?.name || "this artist",
        settings,
      });
    },
  },
};
