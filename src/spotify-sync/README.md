# Spotify Sync

Keeps a copy of your Spotify **playlists, saved albums, track details and artwork** on your Umbrel.

## Songs and saving
Playing streams from Spotify inside the app. **Save** makes a copy of a song, a playlist or an album as regular music files
(mp3, m4a, opus, flac or wav, with a choice of bitrate) — into the app's `Saved/` folder on the Umbrel, or straight to the
device you are using (a zip, offered when the save finishes). Songs already saved are skipped, so a save can be resumed.

## Playing music
Press **Play** on a playlist or album, or tap a song. It streams from Spotify inside the app (Web Playback SDK):
Spotify Premium (not a mobile-only plan), the https address and an internet connection are needed. Nothing is saved for offline use.

## Songs and search
The **Songs** tab lists every song from your synced playlists and saved albums. Tap one to see its cover and details, play it,
or download its details (text file) or cover (picture). **Downloads never contain music.**
Search looks through your library as you type; **Search all of Spotify** shows up to 10 more songs you can play.

## Set up (once)
1. Open the app on its https address (`https://spotify-sync.<tailnet>.ts.net`). Spotify refuses plain http addresses.
2. At https://developer.spotify.com/dashboard create an app, choose "Web API", and add the Redirect URI shown in the app's Settings.
3. Copy the **Client ID** into Settings, save, then **Connect Spotify**. No client secret is needed.

## Spotify's limits
- The owner of the Spotify developer app needs Premium, and at most 5 Spotify users can be added to it.
- Track lists are only given for playlists you own or collaborate on. Followed playlists show name and cover only.

## Data
In the app's data folder (`/data` in the container): `spotify-sync.db` (SQLite) and `spotify-library/`
(`Music/<artist>/<album>/cover.jpg`, `Playlists/<name> (<id>).json`, `Saved/<artist>/<album>/<nn> - <title>.<format>`).

## Access and updates
Sign in with your JoolzApp account (admin only). Updates come through the JoolzApp store and App Updater.
