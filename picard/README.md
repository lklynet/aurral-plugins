# MusicBrainz Picard

Adds **Open in Picard** actions to albums and tracks in Aurral.

When MusicBrainz Picard is running with Browser Integration enabled (**Options > Advanced > Network**), selecting **Open in Picard** sends the album's release MBID (`/openalbum`) or track's recording MBID (`/opennat`) straight to Picard so you can inspect tags, submit AcoustID fingerprints, or edit release metadata without leaving Aurral's flow.

If Picard is running on a different computer than your Aurral server (or isn't open yet), the action falls back to direct MusicBrainz links with `?tport=` set so you can click the green Tagger button in your browser.

## Picard on a server

If Picard runs on a server and you use it in your browser, fill in both addresses:

- **Picard URL** is the address Aurral reaches, such as `http://picard:8000` inside your network or cluster.
- **Picard web page** is the address you open in your browser. After Aurral sends something to Picard, it shows a link to this page. It needs a domain name, because Aurral doesn't let plugins link to IP addresses, `localhost`, or `.local` names.
