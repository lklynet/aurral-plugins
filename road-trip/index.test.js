import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import plugin from "./index.js";

const value = (text) => ({ value: text });

// One hour due north, encoded the way Valhalla sends a route.
const encode = (points) => {
  let lat = 0;
  let lng = 0;
  const part = (delta) => {
    let rest = delta < 0 ? ~(delta << 1) : delta << 1;
    let text = "";
    for (; rest >= 0x20; rest >>= 5) text += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
    return text + String.fromCharCode(rest + 63);
  };
  return points
    .map(([x, y]) => {
      const [dLat, dLng] = [Math.round(y * 1e6) - lat, Math.round(x * 1e6) - lng];
      lat += dLat;
      lng += dLng;
      return part(dLat) + part(dLng);
    })
    .join("");
};

test("turns directions between two named places into a playlist", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ticking = setInterval(() => t.mock.timers.tick(1_100), 1);
  t.after(() => clearInterval(ticking));
  const dataFolder = await mkdtemp(join(tmpdir(), "road-trip-"));
  t.after(() => rm(dataFolder, { recursive: true, force: true }));

  t.mock.method(globalThis, "fetch", async (link, init) => {
    const { hostname, pathname, searchParams } = new URL(link);
    const answer = () => {
      if (hostname === "nominatim.openstreetmap.org")
        return [{ lon: "-90", lat: searchParams.get("q") === "Start" ? "40" : "41" }];
      if (hostname === "valhalla1.openstreetmap.de")
        return { trip: { summary: { time: 600 }, legs: [{ shape: encode([[-90, 40], [-90, 41]]) }] } };
      if (hostname === "query.wikidata.org")
        return {
          results: {
            bindings: init.body.get("query").includes("?mbid")
              ? [{ artist: value("wd/Q2"), mbid: value("artist-1"), place: value("wd/Q1") }]
              : [{ place: value("wd/Q1"), name: value("Galesburg"), pop: value("30000"), coord: value("Point(-90 40.5)") }],
          },
        };
      if (hostname === "musicbrainz.org")
        return { recordings: [{ id: "song-1", title: "Galesburg", length: 200_000, "artist-credit": [{ name: "Traveler" }] }] };
      if (pathname === "/1/popularity/recording") return [{ recording_mbid: "song-1", total_listen_count: 50 }];
      if (pathname === "/1/popularity/artist") return [{ artist_mbid: "artist-1", total_listen_count: 90 }];
      if (hostname === "data.aurral.org")
        return { name: "Local", topTracks: [{ title: "Hometown", durationMs: 240_000, recordingId: "song-2" }] };
      throw new Error(`Unexpected request to ${link}`);
    };
    return Response.json(answer());
  });

  const trip = await plugin.importList.fetch({
    url: "https://www.google.com/maps/dir/Start/End/",
    dataFolder,
  });
  assert.equal(trip.name, "Start to End · 10m");
  assert.deepEqual(trip.tracks.map((track) => track.title).sort(), ["Galesburg", "Hometown"]);
});
