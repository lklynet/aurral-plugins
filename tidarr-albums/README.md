# Tidarr Albums 0.2.1

An album download source for Aurral plugin API 1. Use with Tidarr Tracks to handle both kinds of request. This is a community beta.

1. Sign in to Tidal in Tidarr. Mount the same host folder at Tidarr's `/shared/nzb_downloads` and Aurral's `/downloads`, both read/write. Keep the library separate. No Lidarr server is required.
2. In Settings → Plugins enter the reachable Tidarr base URL, its API key and the folder as Aurral sees it. Leave Quality limit blank to follow Tidarr. Test verifies configuration and local permissions only.
3. Enable the plugin and its source. Start with album exclusivity off to allow other sources to recover missing tracks. Disable built-in Tidarr and competing sources when isolating tests. Request an album from the album page.

This uses the API 1 keeps switch to restrict automatic routing to album requests. Tidarr stages the whole album. Aurral files it using the ordinary staged-file response. Confirm that routing on your Aurral build before relying on it.

Artist credit and title must match after case, punctuation, whitespace and NFC normalization. A known track-count mismatch is rejected. An unfamiliar edition, alias or compilation may yield no result. Aurral verifies recordings, tags and quality. Multi-disc releases need a Tidarr layout that avoids filename collisions. Leave sufficient space for the shared copy and Aurral staging. Do not let another importer sweep these jobs.

For a manual install keep manifest.json, index.js and client.mjs together in /config/plugins/tidarr-albums. The plugin uses Tidarr's internal lidarr queue mode and removes only its own job directory after handoff or cancellation. Use trusted storage and a private or TLS-protected connection.
