# Porchlight

A personal Windows player for an M3U IPTV playlist: live TV with a guide, movies and shows,
favourites, and resume where you left off. Built with Electron, with no UI framework and no
bundler.

There is also a version for Google TV and Fire TV in [`android/`](android/README.md), with its
own install steps.

## Working on it

You need Node.js 22.12 or newer.

```sh
npm install          # also downloads Electron for your system
npm start            # run the app from source
npm test             # parser and TMDB tests
npm run dist:win     # build dist/Porchlight-Setup-<version>.exe (on Windows; Linux needs Wine)
```

Every pull request builds the installer on GitHub: open the run under **Actions** and download
**Porchlight-Setup** (kept for 7 days).

Never commit a real playlist, guide link, login or API key, in code, tests or fixtures.

## Releases and updates

Installed copies check this repository's GitHub Releases at start-up and every 6 hours,
download a newer version in the background, and install it when the app closes (or at once
from the button in the sidebar or Settings).

To release: raise `version` in `package.json` and update `build/release-notes.md` in the pull
request. When it is merged, the **release** job on `main` builds the installer and publishes it
as release `v<version>`. Merges that keep the same version publish nothing.

## Posters and details

Movie and show details come from [TMDB](https://www.themoviedb.org/). Each user adds their own
free API key in Settings; it is stored encrypted with the playlist link. Results are cached in
`meta.json` in the app's data folder. This product uses the TMDB API but is not endorsed or
certified by TMDB.

## TV guide

Live TV listings come from the provider's XMLTV guide: the link pasted in Settings, the one the
playlist names, or, for Apollo-style `/api/list/` links, the guide published beside the lists.
The guide is only downloaded while Live TV is
open, at most every 12 hours.

## Sports

Apollo-style providers publish sports replays as a list of their own (`/m3u8/events`, in pages).
Porchlight loads it with the library and again when Sports is opened and the list is more than
an hour old. Names often hold the day the game was played (`2026-12-08`, `Dec 8, 2026`,
`08.12.2026` and similar); that day sorts the list and comes out of the title. The provider's
category is the league; when every replay shares one category, a name prefix such as
`NBA | ...` is used instead. Sports also links to the Live TV categories whose names are about
sport. See `describeSports` in `src/lib.js`; the TV app follows the same rules in
`android/core/.../Sports.kt`, and both give a replay the same id, so sync matches them.

## Downloads

Movies and episodes can be saved for offline viewing (Downloads in the sidebar). One file
downloads at a time, and downloads pause while something plays from the provider, since most
providers allow one connection. Files are plain videos in the chosen folder (default
`Videos\Porchlight`), named `Movies\Name (Year)` and `Shows\Show\Season N\Show S01E02`; HLS
streams are saved as one `.ts` (or `.mp4`) file. The queue survives restarts (`downloads.json`).

## Profiles and sync

Each profile has its own favourites, progress and sort choices (`user.json` for the first,
`user-<id>.json` for the others, listed in `profiles.json`). Sync keeps a profile the same on
several PCs and TVs through a private GitHub repository: every device writes its own encrypted
file, `people/<person>/<device>`, and keeps the newest change for each title from the others.
A sync code (`PL1-…`) holds the repository, a fine-grained token limited to it, the person's id
and their encryption key, so only the person who sets it up needs a GitHub account. The format
lives in `src/sync-core.js` and, for the TV app, `android/core/.../Sync.kt`; both read each
other's codes and files (see the tests).

## Layout

- `src/main.js`: main process. Keeps the settings, library, guide, favourites and progress,
  does all network requests, checks for updates, and answers the window over IPC.
- `src/lib.js`: M3U, episode and XMLTV parsing and sorting, covered by `test/lib.test.js`.
- `src/meta.js`: TMDB lookups and the `meta.json` cache, covered by `test/meta.test.js`.
- `src/preload.js`: exposes the IPC calls to the window as `window.api`.
- `src/relay.js`: local HTTP relay for movies and episodes in the built-in player and VLC
  (retries busy providers, resumes dropped connections, rewrites HLS playlists so their parts
  come through it, keeps a link-free history for the playback report) and for playing
  downloaded files.
- `src/downloads.js`: the download queue (direct files and HLS), covered by `test/downloads.test.js`.
- `src/sync-core.js`, `src/sync.js`: sync codes, encryption, merging, and the GitHub calls,
  covered by `test/sync.test.js`.
- `src/vlc.js`: finds VLC (registry, Start menu shortcuts, usual folders, PATH).
- `src/ui/`: the window (`index.html`, `app.js`, `style.css`) and the vendored players
  (hls.js 1.7.4, mpegts.js 1.8.2).
- `build/release-notes.md`: the notes published with the next release.

Settings and the library are stored encrypted in `%APPDATA%\Porchlight`; favourites, progress
and sort choices are in `user.json` there, and TMDB details in `meta.json`.
