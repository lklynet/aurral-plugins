# Tidarr Tracks 0.2.1

A track-only download source for Aurral plugin API 1. Each request uses a Tidal track URL, including songs from multi-track releases. For explicit album requests install Tidarr Albums too. This is a community beta.

1. Sign in to Tidal in Tidarr. Give Aurral read/write access to the same host directory mounted at Tidarr's `/shared/nzb_downloads`, for example at `/downloads`. Keep the library separate.
2. In Settings → Plugins, select Tidarr Tracks. Enter the Tidarr base URL reachable from Aurral, Tidarr API key and the path inside Aurral. Leave Quality limit blank to follow Tidarr. Test checks account configuration and local access. It cannot prove both mounts point to the same storage.
3. Enable the plugin and the download source. Set its priority above any source that grabs albums for songs (lower numbers run first). Disable built-in Tidarr for isolated testing. Aurral can still fall back to other enabled sources.

The plugin reads Tidarr settings and searches its Tidal proxy, queues a unique job, then copies a single non-empty audio file to Aurral staging. Tidarr queue removal and cleanup target that job alone. Aurral decides which recording to accept and where to file it. This uses Tidarr's internal lidarr staging mode, without a Lidarr server. Do not let other importers sweep the shared directory. Use only trusted storage and a private or TLS-protected connection.

For a manual install keep manifest.json, index.js and client.mjs together in /config/plugins/tidarr-tracks. Drain old jobs before updating. No npm install required.
