# Lyrics Fetcher

An [Aurral](https://github.com/lklynet/aurral) plugin that fetches lyrics for your library and writes them beside the audio file: `.lrc` for synced lyrics and `.txt` for plain text.

Aurral shows lyrics in its player from an `.lrc` sidecar or an embedded tag, and falls back to LRCLIB when neither exists. Navidrome 0.63 and newer reads `.lrc` and `.txt` from the song folder. The plugin writes sidecars only and never edits tags, moves, or deletes audio.

## What this adds next to Metadata

Aurral core and the official Metadata plugin both fetch lyrics from LRCLIB only: core for the player and, on a download, as a sidecar in its own folders; Metadata for tags and sidecars on new downloads. LRCLIB is thin for Thai, K-pop and other non-English catalogues.

This plugin does the part they leave open:

- Six sources, so a track LRCLIB does not hold still has a chance.
- Scored matching with a duration guard instead of the first hit.
- A nightly sweep over what you already have, with a real progress state.
- Playlist, album and track actions to run it on purpose.

Metadata embeds lyrics into your files; this plugin never touches them. Run both if you want the tags as well. If Metadata also saves lyrics on `download.finished`, turn that event off here so only one of them looks up a new download. With Metadata's **Replace existing values** on, its unvalidated lyrics can replace a validated `.lrc` here; keep that off or let this plugin own lyrics.

## Install

1. In Aurral, open **Settings > Plugins**.
2. Select **use the official plugins**, choose **Lyrics Fetcher**, then install.
3. Open the plugin, review the settings and run **Test**.
4. Turn the plugin on.

## Settings

| Setting                               | Default                                     | Meaning                                                                                                                        |
| ------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Source order                          | `lrclib,lrcmux,netease,qq,genius,lyricsovh` | Tried left to right. `lrclib`, `lrcmux`, `netease` and `qq` can return synced lyrics; `genius` and `lyricsovh` are plain only. |
| Output format                         | `prefer-synced`                             | `synced-only`, `prefer-synced`, `both`, or `plain-only`.                                                                       |
| Also write .txt next to a synced .lrc | off                                         | Writes both formats on a synced hit.                                                                                           |
| Overwrite existing sidecar files      | off                                         | Without it an existing sidecar is kept. A manual action always refetches.                                                      |
| Duration tolerance (seconds)          | 3                                           | A candidate further away may still supply plain text, never timings.                                                           |
| Minimum match score                   | 0.62                                        | Range 0.4 to 0.95. Higher is stricter.                                                                                         |
| LRCLIB application ID                 | empty                                       | Free registration at lrclib.net raises the rate limit.                                                                         |
| lrcmux sources                        | empty                                       | Restricts lrcmux to `deezer`, `kugou` or `ytmusic`. Empty uses all.                                                            |
| ffprobe path                          | `/usr/local/bin/ffprobe`                    | Reads tags and duration.                                                                                                       |
| Do not run on download.finished       | off                                         | Keeps the event inactive.                                                                                                      |
| Do not run the nightly sweep          | off                                         | Keeps the sweep inactive.                                                                                                      |
| Hour the sweep starts                 | 3                                           | Server time zone, 0 to 23. The window lasts 6 hours.                                                                           |
| Dry run                               | off                                         | Logs what would be written under `plugin:lyrics-fetcher` and changes nothing.                                                  |
| User-Agent sent to lyric services     | `AurralLyrics/1.0.0`                        | LRCLIB and lrcmux ask for an identifying agent.                                                                                |

## Use

The three **Fetch lyrics** actions appear in track, album and playlist menus. Only admins see them. They run in the background and report what they did. An existing sidecar is kept unless **Overwrite existing sidecar files** is on.

New downloads are noted and worked on by the 15-minute schedule, once the album folder has been quiet for five minutes, so a whole album is there first.

## Sweep

Once a night, from the start hour, the plugin walks the Library for six hours and writes lyrics for tracks that have none. It skips Aurral's own folders (`_flows`, `_staging`, `_playlists`, `_fallback`, `aurral-weekly-flow`) and any file it handled unchanged. A library too big for one night carries on the next; an album folder too big for one run is skipped after three tries, and **Fetch lyrics for album** handles it with a longer budget. Tracks looked up without a result are skipped for two weeks.

## Privacy

The plugin sends the artist, title, album and length of a track to the sources you leave enabled: lrclib.net, lrcmux.dev, music.163.com, c.y.qq.com, genius.com and api.lyrics.ovh. File paths and the Library never leave the server. No account is needed for any of them.

## Known limits

- Genius answers `403` from many addresses. It is treated as a dead source and skipped.
- NetEase and QQ use undocumented public endpoints that can change without notice.
- A plain-only hit writes a `.txt`, which Aurral does not display but Navidrome does.
- A live or upload-only track can match a different edit; the duration guard drops its timings when they are far off.
- The sweep runs inside the plugin process and costs a few seconds of walking per run.

## Development

```sh
npm install
TMPDIR=/root/tmp npm test
npm run lint
npm run typecheck
npm run fmt:check
```

Tests use captured fixtures and no network. To recapture a fixture, request the endpoint with a browser User-Agent and trim the response; the capture date goes in `fixtures/README.md`.

## Deploy to a live Aurral

`tools/mcp.py` needs a developer key from **Settings > Plugins** and an admin session token for the toggle:

```sh
export AURRAL_TOKEN=aurral_dev_...
export AURRAL_SESSION=<session token>
python3 tools/mcp.py off
python3 tools/mcp.py deploy
python3 tools/mcp.py on
python3 tools/mcp.py test
```

## Release

1. Bump `version` in `package.json`, `manifest.json` and `lib/version.mjs`, and add a `CHANGELOG.md` entry.
2. Run the gate from the README.
3. Commit, tag `vX.Y.Z`, push the tag. The workflow builds `lyrics-fetcher-vX.Y.Z.zip` from `index.js`, `manifest.json`, `lib/`, `README.md` and `LICENSE`.

## Credits

The queue claim, nightly sweep, seen and miss patterns follow the official [Metadata plugin](https://github.com/lklynet/aurral-plugins/tree/main/metadata) (MIT).

## License

MIT. The lyrics stay with their authors and publishers; the plugin grants no redistribution right.
