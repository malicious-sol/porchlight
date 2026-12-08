# Porchlight

A personal Windows player for an M3U IPTV playlist: live TV with a guide, movies and shows,
favourites, and resume where you left off. Built with Electron, with no UI framework and no
bundler.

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
If none of those gives listings, Porchlight falls back to the free US and Canada guides from
[epgshare01](https://epgshare01.online/) and matches them to channels by name
(`looseKeys` in `src/lib.js`). Channels whose name or category points at another country are
skipped, so they do not get the wrong listings. The guide is only downloaded while Live TV is
open, at most every 12 hours.

## Layout

- `src/main.js`: main process. Keeps the settings, library, guide, favourites and progress,
  does all network requests, checks for updates, and answers the window over IPC.
- `src/lib.js`: M3U, episode and XMLTV parsing and sorting, covered by `test/lib.test.js`.
- `src/meta.js`: TMDB lookups and the `meta.json` cache, covered by `test/meta.test.js`.
- `src/preload.js`: exposes the IPC calls to the window as `window.api`.
- `src/ui/`: the window (`index.html`, `app.js`, `style.css`) and the vendored players
  (hls.js 1.7.4, mpegts.js 1.8.2).
- `build/release-notes.md`: the notes published with the next release.

Settings and the library are stored encrypted in `%APPDATA%\Porchlight`; favourites, progress
and sort choices are in `user.json` there, and TMDB details in `meta.json`.
