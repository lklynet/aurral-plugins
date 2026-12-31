# MusicBrainz Picard

Adds **Open in Picard** actions to albums and tracks in Aurral.

When MusicBrainz Picard is running with Browser Integration enabled (**Options > Advanced > Network**), selecting **Open in Picard** sends the album's release MBID (`/openalbum`) or track's recording MBID (`/opennat`) straight to Picard so you can inspect tags, submit AcoustID fingerprints, or edit release metadata without leaving Aurral's flow.

If Picard is running on a different computer than your Aurral server (or isn't open yet), the action falls back to direct MusicBrainz links with `?tport=` set so you can click the green Tagger button in your browser.
