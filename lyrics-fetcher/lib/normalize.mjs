// Text normalisation and candidate scoring. No network, no I/O.

/** @type {[string, number][]} */
const QUALIFIERS = [
  ["karaoke", 0.2],
  ["instrumental", 0.15],
  ["cover", 0.12],
  ["tribute", 0.12],
  ["english version", 0.1],
  ["translation", 0.1],
  ["remix", 0.08],
  ["live", 0.08],
];

export function normText(value) {
  if (!value) return "";
  let s = String(value).normalize("NFC").toLowerCase();
  s = s.replace(/ß/g, "ss");
  // Strip Latin diacritics only; Thai and CJK combining marks are untouched.
  s = s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
  s = s.replace(/[([{][^)\]}]*[)\]}]/g, " ");
  s = s.replace(/\b(feat\.?|ft\.?|featuring)\b.*$/i, " ");
  s = s.replace(/[’'`´]/g, " ");
  s = s.replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  return s.replace(/\s+/g, " ");
}

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) || 0) + 1);
  }
  return out;
}

export function similarity(a, b) {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length > 3 && (x.includes(y) || y.includes(x))) return 0.85;
  const bx = bigrams(x);
  const by = bigrams(y);
  let hits = 0;
  for (const [g, n] of bx) hits += Math.min(n, by.get(g) || 0);
  const total = Math.max(0, x.length - 1) + Math.max(0, y.length - 1);
  return total ? (2 * hits) / total : 0;
}

function artistParts(value) {
  return String(value || "")
    .split(/\s*(?:,|&|;|\/|\bfeat\b|\bft\b|\band\b)\s*/i)
    .map(normText)
    .filter(Boolean);
}

export function bestArtistScore(target, candidate) {
  const a = artistParts(target);
  const b = artistParts(candidate);
  if (!a.length || !b.length) return 0;
  let best = 0;
  for (const x of a) for (const y of b) best = Math.max(best, similarity(x, y));
  return best;
}

export function scoreCandidate(track, candidate, toleranceSec = 3) {
  const title = similarity(track.title, candidate.title);
  if (title < 0.55) return { score: -1, reason: "title" };

  const artistNorm = normText(track.artist);
  const weakArtist = !artistNorm || /^(unknown|various)/.test(artistNorm);
  let artist = bestArtistScore(track.artist, candidate.artist);
  if (weakArtist) artist = 0.5;
  else if (artist < 0.4) return { score: -1, reason: "artist" };

  let duration = 0.5;
  let durationFit = "unknown";
  if (track.durationMs && candidate.durationSec) {
    const delta = Math.abs(track.durationMs / 1000 - candidate.durationSec);
    if (delta <= toleranceSec) {
      durationFit = "exact";
      duration = 1 - delta / toleranceSec;
    } else if (delta <= Math.max(10, candidate.durationSec * 0.08)) {
      durationFit = "loose";
      duration = 0.3;
    } else {
      durationFit = "poor";
      duration = 0.05;
    }
  }

  let penalty = 0;
  const candTitle = String(candidate.title || "").toLowerCase();
  const targetTitle = String(track.title || "").toLowerCase();
  for (const [word, amount] of QUALIFIERS) {
    if (candTitle.includes(word) && !targetTitle.includes(word)) penalty += amount;
  }

  const album = track.album && candidate.album ? similarity(track.album, candidate.album) : 0.5;
  let score = 0.6 * title + 0.25 * artist + 0.15 * duration;
  score += 0.05 * (album - 0.5);
  score -= penalty;
  score = Math.max(0, Math.min(1, score));
  return { score, reason: "ok", durationFit };
}
