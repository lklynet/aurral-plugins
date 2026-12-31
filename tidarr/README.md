# Tidarr

An [Aurral](https://github.com/lklynet/aurral) plugin that downloads songs and albums from Tidal through your own [Tidarr](https://github.com/cstaelen/tidarr) server.

Aurral asks for a song or an album, the plugin finds it on Tidal and Tidarr downloads it. Aurral then checks the files, files them in your library, and the plugin clears its own download from Tidarr.

> Looking for a maintainer who uses Tidarr. If that's you, open an issue or a pull request.

## Install

Needs Aurral 3.5 and a Tidarr server that's signed in to Tidal.

1. Share Tidarr's `/shared/nzb_downloads` folder with Aurral, with write access. For example, mount the same host folder at `/shared/nzb_downloads` in Tidarr and at `/tidarr` in Aurral. Keep it apart from your library.
2. In **Settings > Plugins**, select **use the official plugins** under **Install from a link**, and choose **Tidarr**.
3. Open **Tidarr** and enter its URL, its API key, and the folder as Aurral sees it (`/tidarr` in the example).
4. Select **Test**, then turn the plugin on.

Test can't tell whether both folders are the same one. If downloads finish in Tidarr but Aurral finds no music, check that first.

## Use

Tidarr joins your other download sources, and its priority decides when Aurral tries it.

- **Songs** download on their own, never as part of a whole album.
- **Albums** are matched by their songs, so an edition with a slightly different title still counts. When you already have some of the songs, only the missing ones download.
- **Quality** follows Tidarr's own setting. For upgrades, the plugin offers only what Tidal lists in a better quality than your file.
- **Cancelling** in Aurral removes that download from Tidarr. The plugin never touches your other Tidarr downloads.

Lidarr isn't needed. The plugin uses the download mode Tidarr made for it, so don't let Lidarr or another app import from the same folder.

## Privacy

The plugin talks only to your Tidarr server, which passes searches and downloads on to Tidal.

## License

MIT
