# Artist news

Open an artist in your Library and choose **More > News** to see recent stories. Each headline opens the original article in a new tab. If the menu groups several actions under **Plugins**, look there for **News**.

## Set up

Install **Artist news** in **Settings > Plugins** and turn it on. Use an Aurral version that supports links in plugin actions.

The plugin reads Consequence, NME, NPR Music, Pitchfork, The Guardian and Metal Injection by default. To replace these sources, enter up to ten public RSS or Atom URLs in **Feed URLs**, separated by spaces. You can use **Test** to check the feeds. If you used custom feeds in the old Discover page, enter their addresses here.

## How it works

Opening **News** or testing the plugin fetches the feeds. The plugin matches artist names against headlines and tags on your server. Publishers never receive the name of the artist you selected. Results depend on what the publishers include in their latest feeds.

The plugin reuses each feed for three hours. If a publisher is unavailable, it waits five minutes before trying that feed again and can use a copy up to a day old.
