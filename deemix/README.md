# deemix

An [Aurral](https://github.com/lklynet/aurral) plugin that downloads songs and albums from Deezer through your own [deemix](https://github.com/bambanah/deemix) server.

Aurral asks for a song or an album, the plugin finds it on Deezer and deemix downloads it. Aurral then checks the files and files them in your library.

> Looking for a maintainer who uses deemix. If that's you, open an issue or a pull request.

## Install

Needs Aurral 3.5 and a deemix server that's signed in to Deezer. Aurral never sees your Deezer login.

1. Share deemix's download folder with Aurral, with write access. For example, mount the same host folder at `/downloads` in deemix and at `/deemix` in Aurral. Keep it apart from your library. What Aurral downloads is moved out of it, and files that were already there stay.
2. In **Settings > Plugins**, select **use the official plugins** under **Install from a link**, and choose **deemix**.
3. Open **deemix** and enter its URL, the folder as Aurral sees it (`/deemix` in the example), and a quality your Deezer plan includes.
4. Select **Test**, then turn the plugin on.

Test can't tell whether both folders are the same one. If downloads finish in deemix but Aurral finds no file, check that first.

## Use

deemix joins your other download sources, and its priority decides when Aurral tries it.

- **Songs** download on their own. When Deezer's search misses a song, the plugin looks for it on its album.
- **Albums** are matched by their songs, so an edition with a slightly different title still counts. When you already have some of the songs, only the missing ones download.
- **Upgrades** are offered only when the quality you chose beats the file you have.
- **Manual Search** also takes a link to a Deezer track.
- **Cancelling** in Aurral removes the download from deemix.

## Privacy

The plugin talks only to your deemix server, which passes searches and downloads on to Deezer.

## License

MIT
