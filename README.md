# Aurral plugins

Official plugins for [Aurral](https://github.com/lklynet/aurral).

| Plugin | What it does |
| --- | --- |
| [Artist news](news) | Finds recent stories about an artist in your Library. |
| [CritiqueBrainz](critiquebrainz) | Reads community album and artist reviews from CritiqueBrainz. |
| [deemix](deemix) | Downloads songs and albums from Deezer through your own deemix server. |
| [Deezer playlists](deezer) | Imports and syncs public Deezer playlists. |
| [Lidarr](lidarr) | Downloads albums through Lidarr and plays them from Lidarr's folders. |
| [Metadata](metadata) | Embeds covers, saves lyrics, adds release details, cleans junk tags, and adds ReplayGain. |
| [MusicBrainz Picard](picard) | Sends albums and tracks to MusicBrainz Picard for manual tagging or opens them on MusicBrainz. |
| [Organizer](organizer) | Moves finished downloads into a folder of your own, named the way you name your music. |
| [Road Trip](road-trip) | Turns Google Maps directions into a playlist as long as the drive. |
| [Setlists](setlists) | Imports setlist.fm links as playlists: one show, or an artist's current tour. |
| [Tidarr](tidarr) | Downloads songs and albums from Tidal through your own Tidarr server. |

## Install

Needs an Aurral with plugins, currently nightly.

1. In **Settings > Plugins**, paste `https://github.com/lklynet/aurral-plugins` under **Install from a link** and select **Check**.
2. Choose the plugins you want and install them.
3. Open each one, fill in its settings, and turn it on.

Aurral checks this repo for new versions once a day and shows **Update** on each plugin that changed.

## Contributing

Each plugin is a folder with a `manifest.json`, an `index.js`, and a `README.md`. The [plugin API](https://docs.aurral.org/api/plugins/) covers the rest.

Bump the `version` in each plugin you change so existing installs see the update. Run `pnpm build` and commit the updated `catalog.json` and any bundled `vendor` files. Aurral installs no packages, so a plugin that uses one keeps it bundled in its `vendor` folder.

Pull requests check the build, tests and plugin versions. When a catalog change lands on `main` and passes those checks, GitHub publishes the whole collection automatically. Changes to docs or tests alone need no version bump or release.

## License

MIT
