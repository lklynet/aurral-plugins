// Transport for lyric services: one deadline for a whole track, clamped Retry-After, no surprises.
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
export const PLUGIN_VERSION = version;
export const USER_AGENT = `AurralLyrics/${version} ( https://github.com/BigDaddyOrgasmic/aurral-lyrics )`;

const MAX_RETRY_AFTER_MS = 30000;
const lastHit = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Thrown near a run's time limit so the caller keeps the rest for the next run.
export class OutOfTime extends Error {
  /** @type {{ left: string[], cutShort: string[], retry: string[] } | null} */
  result = null;

  constructor() {
    super("Ran out of time");
  }
}

export function checkTime(deadline, needMs = 5000) {
  if (deadline - Date.now() < needMs) throw new OutOfTime();
}

async function throttle(host, gapMs) {
  const wait = (lastHit.get(host) || 0) + gapMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());
}

function retryAfterMs(header, fallbackMs) {
  if (!header) return fallbackMs;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, seconds * 1000));
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - Date.now()));
  return fallbackMs;
}

/**
 * @param {string} url
 * @param {{ headers?: Record<string, string>, timeoutMs?: number, retries?: number, deadlineAt?: number, deadlineMs?: number }} [options]
 */
export async function request(
  url,
  { headers = {}, timeoutMs = 8000, retries = 0, deadlineAt, deadlineMs = 20000 } = {},
) {
  const host = new URL(url).host;
  const giveUpAt = deadlineAt || Date.now() + deadlineMs;
  let lastError;
  let lastResponse;
  for (let attempt = 0; ; attempt++) {
    if (Date.now() >= giveUpAt) break;
    await throttle(host, 350);
    try {
      const res = await fetch(url, {
        headers: { Accept: "*/*", "User-Agent": USER_AGENT, ...headers },
        signal: AbortSignal.timeout(Math.min(timeoutMs, Math.max(500, giveUpAt - Date.now()))),
        redirect: "follow",
      });
      lastResponse = res;
      if ((res.status === 429 || res.status === 503) && attempt < retries) {
        await sleep(
          Math.min(
            retryAfterMs(res.headers.get("retry-after"), 2000),
            Math.max(0, giveUpAt - Date.now()),
          ),
        );
        lastError = new Error(`${res.status} from ${host}`);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt >= retries) break;
      await sleep(Math.min(500 * (attempt + 1), Math.max(0, giveUpAt - Date.now())));
    }
  }
  if (lastResponse) return lastResponse;
  throw new Error(`${host}: ${lastError?.message || "request failed"}`);
}

export async function getText(url, options = {}) {
  const res = await request(url, options);
  return { status: res.status, text: await res.text(), headers: res.headers };
}

export async function getJson(url, options = {}) {
  const res = await request(url, options);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: res.status, body, text, headers: res.headers };
}
