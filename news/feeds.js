import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { ipaddr, parseFeed } from "./vendor/feeds.js";

const defaults = [
  "https://consequence.net/feed/",
  "https://www.nme.com/feed",
  "https://feeds.npr.org/1039/rss.xml",
  "https://pitchfork.com/feed/feed-news/rss",
  "https://www.theguardian.com/music/rss",
  "https://metalinjection.net/feed",
];

const publicAddress = (address) => ipaddr.process(address).range() === "unicast";

function webUrl(value, base) {
  if (!value || !URL.canParse(value, base)) return null;
  const url = new URL(value, base);
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /(^|\.)(localhost|local|home\.arpa)$/.test(host) ||
    (ipaddr.isValid(host) && !publicAddress(host))
  )
    return null;
  return url;
}

export function sources(feeds) {
  if (!feeds?.trim()) return defaults;
  const urls = new Set(
    feeds
      .trim()
      .split(/\s+/)
      .map((value) => {
        const url = webUrl(value);
        if (!url) throw new Error("Enter public HTTP or HTTPS feed URLs separated by spaces.");
        return url.href;
      }),
  );
  if (urls.size > 10) throw new Error("Choose up to ten feeds.");
  return [...urls];
}

function publicLookup(hostname, options, done) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error);
    if (!addresses.length || addresses.some(({ address }) => !publicAddress(address)))
      return done(new Error("Feeds must use public addresses."));
    if (options.all) return done(null, addresses);
    done(null, addresses[0].address, addresses[0].family);
  });
}

export async function download(source) {
  let url = webUrl(source);
  const signal = AbortSignal.timeout(6000);
  for (let hop = 0; url && hop <= 3; hop++) {
    const client = url.protocol === "https:" ? https : http;
    const response = await new Promise((resolve, reject) => {
      client
        .get(
          url,
          {
            signal,
            lookup: publicLookup,
            headers: {
              "User-Agent": "Aurral Artist News/1.0",
              Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
            },
          },
          resolve,
        )
        .on("error", reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      if (![301, 302, 303, 307, 308].includes(response.statusCode)) break;
      url = webUrl(response.headers.location, url);
      continue;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 2_000_000) throw new Error("Feed too large.");
      chunks.push(chunk);
    }
    return parseStories(Buffer.concat(chunks).toString("utf8"), url);
  }
  throw new Error("Could not load feed.");
}

const clean = (text) =>
  (text || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function parseStories(xml, base) {
  const feed = parseFeed(xml);
  const source = (clean(feed.title) || new URL(base).hostname).slice(0, 100);
  return feed.items.slice(0, 100).flatMap((item) => {
    const url = webUrl(item.url, base);
    const title = clean(item.title).slice(0, 300);
    if (!url || url.href.length > 2048 || !title) return [];
    const timestamp = (item.published || item.updated)?.getTime();
    return [
      {
        title,
        url: url.href,
        subtitle: source,
        timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
        categories: item.categories
          .slice(0, 20)
          .map(({ label, term }) => clean(label || term).slice(0, 120))
          .filter(Boolean),
      },
    ];
  });
}
