# Porchlight

A personal Windows player for an M3U IPTV playlist: live TV with a guide, movies and shows,
favourites, and resume where you left off. Built with Electron, with no UI framework and no
bundler.

## Working on it

You need Node.js 22.12 or newer.

```sh
npm install          # also downloads Electron for your system
npm start            # run the app from source
npm test             # parser tests
npm run package:win  # build dist/Porchlight-win32-x64
```

`package:win` works on Windows, macOS and Linux. Zip the `dist/Porchlight-win32-x64` folder
and copy it to the PC. Every push to `main` and every pull request also builds it on GitHub:
open the run under **Actions** and download **Porchlight-win32-x64** (kept for 7 days).

Never commit a real playlist, guide link or login, in code, tests or fixtures.

## Layout

- `src/main.js`: main process. Keeps the settings, library, guide, favourites and progress,
  does all network requests, and answers the window over IPC.
- `src/lib.js`: M3U, episode and XMLTV parsing, covered by `test/lib.test.js`.
- `src/preload.js`: exposes the IPC calls to the window as `window.api`.
- `src/ui/`: the window (`index.html`, `app.js`, `style.css`) and the vendored players
  (hls.js 1.7.4, mpegts.js 1.8.2).
- `build/READ ME FIRST.txt`: copied next to `Porchlight.exe` in the build.
- `scripts/package.mjs`: the Windows build.

Settings and the library are stored encrypted in `%APPDATA%\Porchlight`; favourites and
progress are in `user.json` there.
