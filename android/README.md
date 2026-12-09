# Porchlight for Google TV and Fire TV

The TV version of Porchlight: the same library, posters and resume points idea as the Windows
app, built for a remote. Kotlin, Jetpack Compose for TV and Media3 (ExoPlayer), with software
decoding for Dolby Digital, DTS and TrueHD audio when the TV can't pass it on.

It runs on Fire TV devices with Fire OS (Fire TV Stick, Stick 4K, 4K Max, Cube, Fire TV
televisions), Chromecast with Google TV, Google TV Streamer, and TVs with Google TV or Android
TV 6 or newer. Fire TV models that run **Vega OS** (such as the Fire TV Stick 4K Select) can't
install Android apps at all, so Porchlight can't run on them.

## Install

The app is one file: <https://github.com/malicious-sol/porchlight/releases/download/tv/Porchlight-TV.apk>.
The easiest way onto a TV is the free **Downloader** app.

### Fire TV

1. On the Fire TV, search for **Downloader** and install it.
2. Open **Settings > My Fire TV > Developer options > Install unknown apps** and turn
   **Downloader** on. Older Fire TVs (Fire OS 6, such as the first Fire TV Stick 4K) have one
   switch there instead: turn on **Apps from Unknown Sources**. (No Developer options? Open
   **Settings > My Fire TV > About** and press OK on the device name seven times.)
3. Open Downloader, type the link above into the address box and choose **Go**. When the
   download finishes, choose **Install**, then **Done** (Downloader offers to delete the file;
   you can).
4. Porchlight is in **Your apps & channels**. Hold the menu button on it to move it to the front.

### Google TV and Android TV

1. Install **Downloader** from the Google Play Store on the TV.
2. Turn on developer options: **Settings > System > About**, then press OK on
   **Android TV OS build** seven times.
3. Open **Settings > Apps > Security & restrictions > Unknown sources** and turn **Downloader** on.
4. Open Downloader, type the link above, choose **Go**, then **Install**.
5. Porchlight shows up in your apps row.

### From a computer instead (adb)

Turn on **ADB debugging** (Fire TV: Developer options; Google TV: Developer options, then
**Wireless debugging**), then on the computer:

```sh
adb connect <TV address>          # Fire TV: <address>:5555; Google TV: pair first with adb pair
adb install Porchlight-TV.apk
```

## First start

Porchlight shows a QR code and a six-digit code. Scan it with a phone on the same Wi-Fi, paste
your M3U playlist link (and your TMDB key for posters, if you have one), type the code from the
TV and press **Send to TV**. Nothing leaves your home network; the TV keeps the link encrypted
with a key that only exists on that TV. You can also type everything with the remote in
**Settings**.

## Updates

Porchlight checks for a new version a little after it starts. **Settings > Updates** shows what
it found: **Download** and then **Install**. The first time, Android asks you to allow Porchlight
to install apps (on Fire TV: **Developer options > Install unknown apps > Porchlight**; on Fire
OS 6 the **Apps from Unknown Sources** switch already covers it).

## Remote

- **OK** plays, pauses and opens things. **Hold OK** on a poster adds it to Favourites or
  takes it off; on Continue watching it takes the title off that row.
- In the player, **Left/Right** skip back and forward 10 seconds (hold for 30 and 60),
  **Up/Down** or **Menu** open audio, subtitles and next episode, **Back** leaves.
- **Back** on Home goes to the top; from the top it asks before closing Porchlight.

## Working on it

```sh
./gradlew -p core test               # parser, ids and TMDB matching tests (plain JVM, no Android SDK)
./gradlew :app:assembleDebug         # needs the Android SDK (Android Studio installs it)
```

Every pull request that touches `android/` builds the APK on GitHub (download **Porchlight-TV**
from the run) and walks through the app in an Android TV emulator against the made-up provider
and TMDB in `e2e/` (download **TV-screenshots**). Never commit a real playlist link, login or
API key.

### Releases

Raise `versionCode` and `versionName` in `app/build.gradle.kts` and update `release-notes.md`
in the pull request. When it is merged, the **release** job publishes the APK and
`tv-version.json` to the `tv` release of this repository, which installed copies check. That
release is never marked "latest", so the Windows app keeps finding its own releases.

Updates only install over an existing copy when both are signed with the same key. CI signs with
the keystore in the `TV_KEYSTORE_B64` secret (base64, key alias `porchlight`) and its password in
`TV_KEYSTORE_PASSWORD`. Keep a copy of that keystore somewhere safe: without it every TV would
need to uninstall Porchlight (and set it up again) to get the next version.

### Layout

- `core/`: plain Kotlin shared logic with its own tests: M3U parsing (`M3u.kt`), titles and
  sorting (`Titles.kt`), stable ids that match the Windows app (`Ids.kt`), TMDB search terms and
  matching (`Tmdb.kt`), sports replay dates, titles and leagues (`Sports.kt`, the same rules as
  `describeSports` in `src/lib.js`).
- `app/src/main/java/app/porchlight/tv/`
  - `Graph.kt`: the app object that wires everything together.
  - `data/`: encrypted settings (`Config.kt`), network (`Http.kt`), the SQLite library
    (`Db.kt`, `Repo.kt`, `LibraryLoader.kt`), TMDB lookups (`Meta.kt`), updates (`Updater.kt`).
  - `setup/PhoneSetup.kt`: the small web page the phone opens to send settings to the TV.
  - `ui/`: the screens (Home, Movies, Shows, Sports, Live TV, details, Search, Settings, player).
- `e2e/`: the emulator walk-through (`run.sh`) and its made-up provider (`fake-provider.js`).
