# Spotify Sync

Keeps a copy of your Spotify **playlists, saved albums, track details and artwork** on your Umbrel.

## No offline music
**Spotify Sync does not download songs.** Spotify's Web API does not provide audio files, even with Premium.
What you get is a record of your library and the cover art. To listen offline, use the download button in Spotify's own app.

## Playing music
Press **Play** on a playlist or album, or tap a song. It streams from Spotify inside the app (Web Playback SDK):
Spotify Premium (not a mobile-only plan), the https address and an internet connection are needed. Nothing is saved for offline use.

## Search and editing
The **Search** tab looks in two places at once: your saved library (songs already synced here) and all of Spotify.
- **Save** on a Spotify result adds just that song to your library (details and artwork), without syncing a whole playlist.
- **Add** puts a Spotify result into one of your playlists — the playlist on Spotify itself changes too.
- In a playlist, each song has a **✕** button to remove it (on Spotify as well), and **Add songs** jumps to Search with that playlist picked.
Editing playlists needs the playlist-modify permissions: if they were granted before this version, disconnect and connect Spotify again in Settings.

## Set up (once)
1. Open the app on its https address (`https://spotify-sync.<tailnet>.ts.net`). Spotify refuses plain http addresses.
2. At https://developer.spotify.com/dashboard create an app, choose "Web API", and add the Redirect URI shown in the app's Settings.
3. Copy the **Client ID** into Settings, save, then **Connect Spotify**. No client secret is needed.

## Spotify's limits
- The owner of the Spotify developer app needs Premium, and at most 5 Spotify users can be added to it.
- Track lists are only given for playlists you own or collaborate on. Followed playlists show name and cover only.

## Data
In the app's data folder (`/data` in the container): `spotify-sync.db` (SQLite) and `spotify-library/`
(`Music/<artist>/<album>/cover.jpg`, `Playlists/<name> (<id>).json`).

## Access and updates
Sign in with your JoolzApp account (admin only). Updates come through the JoolzApp store and App Updater.
