# JoolzJamz

Started as a copy of Spotify Sync (since removed) and also manages the downloaded music files.

## Downloaded music
A download mark sits on the cover of every downloaded song, playlist and album (a count such as 3/12 when only part of one
is downloaded). A downloaded song's details view edits it (title, artist, album, album artist, track, year, genre, mp3/m4a
cover art, rename and move), plays it from the Umbrel, saves it to the device or deletes it. **Songs > Select downloads**
edits or deletes several at once. Files in the Music folder that match no Spotify song are listed under Songs too.

## Folders
The app can read and write umbrelOS **Home**, **External** drives and **Network** shares, nothing else on the machine.
The Music folder is `Home/Music` until another is picked in Settings.

Keeps a copy of your Spotify **playlists, saved albums, track details and artwork** on your Umbrel.

## Songs and saving
**Play** uses the downloaded file when there is one (with cover and details on the lock screen) and otherwise streams from Spotify inside the app. Tapping an artist lists all their albums, in your library or not. The search box takes names and years. **Save** makes a copy of a song, a playlist or an album as music files
(mp3 or m4a, with a choice of bitrate) — into the app's `Saved/` folder on the Umbrel, or straight to the device you
are using (a single song arrives as its own file; bigger saves as a zip). Songs already saved are skipped, so a save
resumes. Songs carry an explicit flag: lists show an E on the artwork, Settings can hide explicit songs or artwork. The player has a Lyrics button showing Spotify's lyrics for the playing song, line by line. Lyrics are also embedded in saved files' tags, with a synced `.lrc` side file next to them.
Format, bitrate and destination are picked once in Settings and serve every Save button. The Music folder
(where songs go on the Umbrel) is chosen in Settings with a folder picker — it offers Home, External
and Network.
The library syncs itself (full sync shortly after start, then every 6 hours) — there is no sync button.
The folder is rescanned every minute, so files other apps add or remove there show up on their own. The top bar's download icon shows save progress and opens the list of songs being
saved, each with its own progress and a Cancel button.

## The player
The bottom player has previous/next, a progress bar you tap to jump, a time display, and a download arrow that saves the
song now playing straight to the device.

## Playlists and the queue
In a playlist's song list each song has a **✕** to remove it (the playlist on Spotify changes too), and a song's details view
can add it to any playlist you own or help edit. A playlist's view has **Rename** and **Delete** buttons (owned playlists rename; deleting removes the
playlist from your Spotify account; followed ones are just unfollowed). The top bar has a play/pause button that mirrors the player and a queue
button (with a count) that opens the queue: add songs from their details view, reorder, remove, clear, or play from any point.
The queue lives on the device you're using; drag rows to reorder (or use ↑/↓).

## Playing music
Press **Play** on a playlist or album, or tap a song. It streams from Spotify inside the app (Web Playback SDK):
Spotify Premium (not a mobile-only plan), the https address and an internet connection are needed. Nothing is saved for offline use.

## Songs and search
The **Songs** tab lists every song from your synced playlists and saved albums. Tap one to see its cover and details, play it,
or download its details (text file) or cover (picture). **Downloads never contain music.**
Search looks through your library as you type; **Search all of Spotify** shows up to 10 more songs you can play.

## Set up (once)
1. Open the app on its https address (`https://joolzjamz.<tailnet>.ts.net`). Spotify refuses plain http addresses.
2. At https://developer.spotify.com/dashboard create an app, choose "Web API", and add the Redirect URI shown in the app's Settings.
3. Copy the **Client ID** into Settings, save, then **Connect Spotify**. No client secret is needed.

## Spotify's limits
- The owner of the Spotify developer app needs Premium, and at most 5 Spotify users can be added to it.
- Track lists are only given for playlists you own or collaborate on. Followed playlists show name and cover only.

## Data
In the app's data folder (`/data` in the container): `joolzjamz.db` (SQLite) and `spotify-library/`
(`Music/<artist>/<album>/cover.jpg`, `Playlists/<name> (<id>).json`, `Saved/<artist>/<album>/<nn> - <title>.<format>`).

## Access and updates
Sign in with your JoolzApp account (admin only). Updates come through the JoolzApp store and App Updater.

The heart likes a song, saves an album or follows an artist. Home shows recently played and top songs and artists, read live; Artists lists who you follow and finds more. New playlist makes a private playlist on Spotify. These need the library, follow, top and recently-played permissions, so a connection made before 1.0.2 is asked to connect again.

Home shows suggested artists, albums, playlists and songs (similar artists from ListenBrainz; only artist names are sent). The player, albums and playlists that are not yours have a heart.
