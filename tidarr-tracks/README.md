# Tidarr Tracks

An optional track-only download source for Aurral plugin API 1. Requires an Aurral build with Settings > Plugins. Tested with playlist requests on TrueNAS and separately against Tidarr 1.2.11 queue code with simulated Tidal results. Verify one track before enabling automatic downloads.

## Setup

1. Sign in to Tidal in Tidarr. Set the desired quality in Tidarr.
2. Give Aurral read/write access to the same directory Tidarr sees as `/shared/nzb_downloads`, for example at `/downloads`. Use a dedicated mount, never the music library. If you already share this directory, reuse it.
3. For a manual install, place this folder at `/config/plugins/tidarr-tracks` in Aurral Docker. Open Settings > Plugins > Tidarr Tracks.
4. Enter the Tidarr base URL reachable from Aurral, the API key from Tidarr Settings > Security and the absolute mount path **inside Aurral**. Test the connection and enable the plugin. The test checks local permissions and account configuration. Only a real download proves both mounts point to the same directory.
5. In Manual Search, pick Tidarr Tracks for one song from a multi-track album. Confirm one track URL in Tidarr, one playable file in Aurral, and no leftover job directory.

The default priority is 15, ahead of the built-in Tidarr default of 20. Lower numbers run first. The built-in source may still download albums if this source fails or finds no match. Disable built-in Tidarr to exclude it completely, which also disables its album requests. This plugin never submits an album URL. Aurral can still make multiple track requests to fill a release.

## How it works

Search goes through Tidarr's Tidal proxy with the account country. Aurral ranks candidates and validates imported audio. Only the selected Tidal track URL goes to POST /api/save. Each request uses a unique job ID because Tidarr can replace a queued item with the same ID. No direct Tidal credentials or Lidarr server are needed.

This plugin relies on Tidarr 1.2.11 accepting a custom string ID and the undocumented source field set to lidarr. That directs output to the shared job folder and bypasses normal Tidarr library filing. These jobs can also appear in Tidarr's SABnzbd interface. Avoid competing importers and automatic queue purges. Recheck after Tidarr upgrades.

After copying one non-empty audio file to Aurral staging, the plugin removes its queue entry and job folder, including sidecars. Aurral validates the staged copy and controls Flow expiry and favorites. Cancellation also removes the matching job. If the queue becomes unavailable or an entry disappears, check for orphaned aurral- prefixed directories before retrying. Do not remove unrelated jobs.
