#!/usr/bin/env bash
# End-to-end check for the TV app, run by CI inside an Android TV emulator. It serves a made-up
# provider and TMDB from this computer, installs the debug APK, fills in Settings the way a phone
# would, walks through the screens with the remote and takes a screenshot of each one.
# Usage (from android/, with an emulator running): e2e/run.sh [output dir]
set -uo pipefail
OUT=$(realpath -m "${1:-e2e/out}")
cd "$(dirname "$0")"
PORT=8765
CODE=123456
PKG=app.porchlight.tv
mkdir -p "$OUT" media
failed=0

say() { echo "== $*"; }
# What has focus, from the accessibility tree (Compose reports the focused button or card).
focus() {
  timeout 15 adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || { echo "?"; return; }
  adb shell cat /sdcard/ui.xml 2>/dev/null | tr '>' '\n' | grep 'focused="true"' | grep -o '\(text\|content-desc\)="[^"]\+"' | head -3 | tr '\n' ' '
  echo
}
shot() { sleep "${2:-2}"; adb exec-out screencap -p > "$OUT/$1.png"; echo "   screenshot $1, focus: $(focus)"; }
key() { for k in "$@"; do adb shell input keyevent "KEYCODE_$k"; sleep 0.7; done; }
# Into the side menu from anywhere on a page: Left until there is nothing further left.
menu() { key DPAD_LEFT DPAD_LEFT DPAD_LEFT DPAD_LEFT DPAD_LEFT DPAD_LEFT; }

# Short made-up test clips (a test pattern and a tone) are in media/; this remakes them if missing.
if [ ! -f media/clip.ts ]; then
  say "Test pictures and sound"
  ffmpeg -loglevel error -y -f lavfi -i "testsrc=size=640x360:rate=25" -f lavfi -i "sine=frequency=440:sample_rate=48000" -t 10 \
    -c:v libx264 -preset veryfast -crf 34 -pix_fmt yuv420p -g 50 -c:a aac -b:a 32k -ac 2 -f mpegts media/clip.ts
  ffmpeg -loglevel error -y -i media/clip.ts -c copy -movflags +faststart media/clip.mp4
fi

say "Fake provider on port $PORT"
node fake-provider.js "$PORT" media > "$OUT/provider.log" 2>&1 &
provider=$!
trap 'kill $provider 2>/dev/null' EXIT
for _ in $(seq 20); do curl -sf "http://127.0.0.1:$PORT/log" > /dev/null && break; sleep 0.5; done

say "Install"
adb install -r ../app/build/outputs/apk/debug/app-debug.apk
adb logcat -c
adb shell settings put system screen_off_timeout 1800000 || true
adb shell am start -W -n "$PKG/.MainActivity" --es setupCode "$CODE"
shot 01-welcome 6

say "Send the settings from 'the phone'"
adb forward tcp:8642 tcp:8642
curl -s -o "$OUT/setup-answer.html" -w '   setup answered %{http_code}\n' \
  --data-urlencode "code=$CODE" \
  --data-urlencode "url=http://10.0.2.2:$PORT/api/list/user/pass" \
  --data-urlencode "tmdb=e2e-made-up-key" \
  http://127.0.0.1:8642/save
# The library loads, then posters arrive from the fake TMDB.
shot 02-loading 3
for _ in $(seq 60); do grep -q "/tmdb/3/search" "$OUT/provider.log" && break; sleep 1; done
shot 03-home 20

say "Home rows"
key DPAD_DOWN
shot 04-home-row
key DPAD_DOWN DPAD_DOWN DPAD_DOWN
shot 05-home-genres
key BACK
shot 06-home-top-after-back

say "Menu"
menu
shot 07-menu

say "Movies"
key DPAD_DOWN DPAD_CENTER
shot 08-movies 3
key DPAD_RIGHT DPAD_RIGHT DPAD_CENTER
shot 09-movie-details 3
key DPAD_CENTER
shot 10-movie-playing 5
key DPAD_DOWN
shot 11-player-options 1
key BACK BACK
shot 12-back-to-details
key BACK
shot 13-back-to-movies

say "Shows"
menu
key DPAD_DOWN DPAD_CENTER
shot 14-shows 3
key DPAD_CENTER
shot 15-show-details 3
key DPAD_DOWN DPAD_DOWN
shot 16-show-episodes
key BACK

say "Live TV"
menu
key DPAD_DOWN DPAD_CENTER
shot 17-live 3
key DPAD_RIGHT DPAD_CENTER
shot 18-live-playing 8
key BACK

say "Settings"
menu
key DPAD_DOWN DPAD_CENTER
shot 19-settings 3

say "Search"
menu
key DPAD_UP DPAD_UP DPAD_UP DPAD_UP DPAD_UP DPAD_CENTER
sleep 1
adb shell input text "glass"
key ENTER
shot 20-search 3

say "Back goes Home, now with Continue watching"
key BACK
shot 21-home-after 4
key DPAD_DOWN
shot 22-continue-watching

say "Crashes"
adb logcat -d > "$OUT/logcat.txt"
if grep -n "FATAL EXCEPTION" -A30 "$OUT/logcat.txt"; then failed=1; fi
if ! adb shell pidof "$PKG" > /dev/null; then echo "The app is not running any more."; failed=1; fi
curl -s "http://127.0.0.1:$PORT/log" > "$OUT/requests.txt"
grep -c "" "$OUT/requests.txt" | sed 's/^/   requests seen by the fake provider: /'
for need in "/api/list/user/pass/m3u8/movies" "/tmdb/3/search/movie" "/movie/user/pass/" "/live/user/pass/"; do
  grep -q "$need" "$OUT/requests.txt" || { echo "The app never asked for $need"; failed=1; }
done

# This cloud's tools can read job logs but not artifacts, so the screenshots (shrunk) and the
# app's own log lines are printed too. The artifact keeps the full-size pictures.
say "Screenshots as text"
for f in "$OUT"/*.png; do
  n=$(basename "$f" .png)
  small="$OUT/small-$n.jpg"
  convert "$f" -resize 960x -quality 70 "$small" 2>/dev/null || magick "$f" -resize 960x -quality 70 "$small" 2>/dev/null || cp "$f" "$small"
  base64 -w 0 "$small" | fold -w 6000 | sed "s/^/SHOT $n /"
  echo
done
sed 's/^/REQ /' "$OUT/requests.txt"
pid=$(adb shell pidof "$PKG" | tr -d '\r')
[ -n "$pid" ] && grep " $pid " "$OUT/logcat.txt" | grep -v " V \| D " | tail -150 | sed 's/^/APP /'
exit $failed
