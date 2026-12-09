// A made-up IPTV provider, TMDB and GitHub (for sync) for the TV app's end-to-end test. Nothing
// here is real.
// Usage: node fake-provider.js <port> <media dir with clip.ts and clip.mp4>
// Lists follow the Apollo-style /api/list/USER/PASS layout the app recognises.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
// The desktop app's sync code: what the TV writes must read back with it, and the other way round.
const syncCore = require('../../src/sync-core');

const [port, dir] = [+process.argv[2], process.argv[3]];
const clipTs = fs.readFileSync(path.join(dir, 'clip.ts'));
const clipMp4 = fs.readFileSync(path.join(dir, 'clip.mp4'));
const host = 'http://10.0.2.2:' + port;   // the emulator's name for this computer

const words1 = ['Quiet', 'Glass', 'Northern', 'Hidden', 'Silver', 'Last', 'Paper', 'Winter', 'Golden', 'Broken'];
const words2 = ['Harbor', 'Orchard', 'Signal', 'Garden', 'Engine', 'Lantern', 'Meadow', 'Circuit', 'Tide', 'Ember'];
const movies = [];
for (let i = 0; i < 40; i++) movies.push(`The ${words1[i % 10]} ${words2[(i * 3 + Math.floor(i / 10)) % 10]}`);
const shows = ['Kitchen Rivals', 'Island Couples', 'Precinct Nine', 'Starlight Diner', 'Backyard Builders', 'Cold Case Files West', 'Mountain Rescue Crew', 'The Night Desk'];
const channels = [
  ['News', 'News One'], ['News', 'World Report'], ['News', 'City 24'], ['News', 'Business Now'],
  ['Sports', 'Sports Central'], ['Sports', 'Goal Line'], ['Sports', 'Track and Field TV'], ['Sports', 'Fight Night'],
  ['Kids', 'Cartoon Corner'], ['Kids', 'Science Club'], ['Kids', 'Puppet Town'], ['Kids', 'Nature Kids'],
];
// Sports replays (made-up teams), dated around today: one still to come, one with no date.
const isoDay = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const sports = [
  ['NBA', `NBA: Harbor Hawks vs Valley Kings ${isoDay(0)}`, 'wide'],
  ['NHL', `NHL: North Bears vs Lake Pilots ${isoDay(0)}`, ''],
  ['NBA', `NBA: Metro Owls @ Canyon Suns ${isoDay(1)}`, 'logo'],
  ['NFL', `NFL Week 14: River Bisons @ Bay Captains ${isoDay(1)}`, ''],
  ['NHL', `NHL: Iron Wolves vs Prairie Storm ${isoDay(2)}`, ''],
  ['EPL', `EPL: Northgate v Eastfield ${isoDay(3)}`, 'logo'],
  ['Formula 1', `Formula 1: Desert Grand Prix - Race ${isoDay(4)}`, ''],
  ['UFC', `UFC 999: Stone vs Rivera ${isoDay(5)}`, ''],
  ['NFL', `NFL Week 14: Pine Rangers vs Coast Jets ${isoDay(2)}`, ''],
  ['EPL', `EPL: Westbrook v Southend ${isoDay(6)}`, ''],
  ['NBA', `NBA: Summit Peaks vs Delta Rays ${isoDay(-3)}`, ''],
  ['WWE', 'WWE Weekly Highlights', ''],
];
const movieGenres = [[28, 'Action'], [35, 'Comedy'], [18, 'Drama'], [10751, 'Family'], [53, 'Thriller']];
const tvGenres = [[10764, 'Reality'], [80, 'Crime'], [35, 'Comedy'], [18, 'Drama']];

// ---------- pictures: a gradient with a soft disc, as PNG ----------
const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = b => { let c = -1; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const cache = new Map();
function png(w, h, seed) {
  const k = `${w}x${h}:${seed}`;
  if (cache.has(k)) return cache.get(k);
  const hue = (seed * 47) % 360;
  const rgb = (hh, s, l) => {
    const a = s * Math.min(l, 1 - l);
    const f = n => { const kk = (n + hh / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(kk - 3, 9 - kk, 1)))); };
    return [f(0), f(8), f(4)];
  };
  const c1 = rgb(hue, 0.55, 0.42), c2 = rgb((hue + 60) % 360, 0.6, 0.18), c3 = rgb((hue + 180) % 360, 0.7, 0.62);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const cx = w * 0.68, cy = h * 0.38, r = Math.min(w, h) * 0.28;
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const t = (x / w + y / h) / 2;
      let p = [0, 1, 2].map(i => c1[i] * (1 - t) + c2[i] * t);
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d < 1.4) { const m = Math.max(0, 1 - Math.max(0, d - 0.9) / 0.5) * 0.8; p = p.map((v, i) => v * (1 - m) + c3[i] * m); }
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2];
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const out = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  cache.set(k, out);
  return out;
}
const sizes = { w342: [228, 342], w500: [334, 500], w780: [780, 439], w1280: [1280, 720] };

// ---------- TMDB ----------
function movieResult(i) {
  return {
    id: 1000 + i, title: movies[i], original_title: movies[i], release_date: `${i % 2 ? 2024 : 2025}-0${1 + (i % 9)}-15`,
    poster_path: `/p/${1000 + i}.png`, backdrop_path: `/b/${1000 + i}.png`,
    genre_ids: [movieGenres[i % 5][0], movieGenres[(i + 2) % 5][0]], vote_average: 6 + (i % 30) / 10,
    overview: `${movies[i]} is a made-up film for testing Porchlight. Someone returns home after a long time away and finds the town has kept a secret about the old ${words2[i % 10].toLowerCase()}.`,
  };
}
function showResult(i) {
  return {
    id: 2000 + i, name: shows[i], original_name: shows[i], first_air_date: `${2019 + (i % 6)}-09-01`,
    poster_path: `/p/${2000 + i}.png`, backdrop_path: `/b/${2000 + i}.png`,
    genre_ids: [tvGenres[i % 4][0]], vote_average: 7 + (i % 20) / 10,
    overview: `${shows[i]} is a made-up series for testing Porchlight, with new faces and old rivalries every week.`,
  };
}
const json = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

function tmdb(res, p, q) {
  if (p === '/3/genre/movie/list') return json(res, { genres: movieGenres.map(([id, name]) => ({ id, name })) });
  if (p === '/3/genre/tv/list') return json(res, { genres: tvGenres.map(([id, name]) => ({ id, name })) });
  if (p === '/3/trending/movie/week') return json(res, { results: [3, 0, 7, 12, 5, 21].map(movieResult) });
  if (p === '/3/trending/tv/week') return json(res, { results: [1, 0, 2, 4].map(showResult) });
  const query = (q.get('query') || '').toLowerCase();
  if (p === '/3/search/movie') { const i = movies.findIndex(m => m.toLowerCase() === query); return json(res, { results: i >= 0 ? [movieResult(i)] : [] }); }
  if (p === '/3/search/tv') { const i = shows.findIndex(s => s.toLowerCase() === query); return json(res, { results: i >= 0 ? [showResult(i)] : [] }); }
  res.writeHead(404); res.end();
}

// ---------- streams ----------
function paced(res) {
  res.writeHead(200, { 'Content-Type': 'video/mp2t' });
  let off = Math.min(clipTs.length, 188 * 400);
  res.write(clipTs.subarray(0, off));
  const perTick = Math.ceil(clipTs.length / 30 * 1.5 / 20);
  const timer = setInterval(() => {
    if (off >= clipTs.length) off = 0;   // loop the clip, like a channel that never ends
    res.write(clipTs.subarray(off, off + perTick)); off += perTick;
  }, 50);
  res.on('close', () => clearInterval(timer));
}
function file(req, res, data, type) {
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const a = +m[1], b = m[2] ? +m[2] : data.length - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${data.length}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
    return res.end(data.subarray(a, b + 1));
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': data.length });
  res.end(data);
}

// ---------- GitHub (sync) ----------
// Two people with made-up keys. Mason's PC already wrote a file: one favourite and one movie half
// watched, so the TV should show both once it syncs.
const REPO = 'tester/porchlight-sync', TOKEN = 'github_pat_FAKE';
const people = {
  mason: { person: 'a1a1a1a1a1a1', key: crypto.createHash('sha256').update('mason').digest('base64url'), name: 'Mason' },
  dad: { person: 'd4d4d4d4d4d4', key: crypto.createHash('sha256').update('dad').digest('base64url'), name: 'Dad' },
};
const movieId = i => crypto.createHash('sha1').update(`movie|${movies[i]}|Movies ${i % 2 ? 2024 : 2025}`).digest('hex').slice(0, 16);
const PC = 'pc0000000001';
const files = new Map();   // path under the repo -> { sha, content (base64) }
function putFile(key, bytes) {
  const sha = crypto.createHash('sha1').update(bytes).update(String(Date.now() + Math.random())).digest('hex');
  files.set(key, { sha, content: Buffer.from(bytes).toString('base64') });
  return sha;
}
{
  const now = Date.now();
  const state = { progress: { [movieId(8)]: { pos: 1200, dur: 2700, done: false, at: now - 3600e3 } }, gone: {}, fav: { [movieId(5)]: { on: true, at: now - 7200e3 } } };
  putFile(`people/${people.mason.person}/${PC}`, syncCore.encrypt(people.mason.key, syncCore.toFile(state, PC)));
}
function github(req, res, p, body) {
  const send = (status, o, h = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...h }); res.end(o === undefined ? '' : JSON.stringify(o)); };
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: 'Bad credentials' });
  if (p === `/repos/${REPO}`) return send(200, { full_name: REPO, private: true });
  let m = /^\/repos\/tester\/porchlight-sync\/git\/blobs\/(\w+)$/.exec(p);
  if (m) {
    const f = [...files.values()].find(x => x.sha === m[1]);
    // GitHub wraps blob contents at 60 characters.
    return f ? send(200, { sha: f.sha, encoding: 'base64', content: f.content.replace(/(.{60})/g, '$1\n') }) : send(404, { message: 'Not Found' });
  }
  m = /^\/repos\/tester\/porchlight-sync\/contents\/(.+)$/.exec(p);
  if (!m) return send(404, { message: 'Not Found' });
  const key = m[1];
  if (req.method === 'PUT') {
    const b = JSON.parse(body || '{}');
    const old = files.get(key);
    if (old && b.sha !== old.sha) return send(409, { message: 'sha mismatch' });
    if (!old && b.sha) return send(422, { message: 'sha given for a new file' });
    const sha = putFile(key, Buffer.from(b.content, 'base64'));
    return send(old ? 200 : 201, { content: { sha, path: key } });
  }
  const f = files.get(key);
  if (f) return send(200, { type: 'file', sha: f.sha, content: f.content });
  const kids = [...files].filter(([k]) => k.startsWith(key + '/') && !k.slice(key.length + 1).includes('/'));
  if (!kids.length) return send(404, { message: 'Not Found' });
  const listing = kids.map(([k, v]) => ({ type: 'file', name: k.slice(key.length + 1), path: k, sha: v.sha }));
  const etag = '"' + crypto.createHash('sha1').update(JSON.stringify(listing)).digest('hex') + '"';
  if (req.headers['if-none-match'] === etag) return send(304, undefined, { ETag: etag });
  return send(200, listing, { ETag: etag });
}
// What every device wrote, decrypted, for run.sh to check.
function syncReport() {
  const out = { ids: { favourite: movieId(5), halfWatched: movieId(8) }, files: {} };
  for (const [k, f] of files) {
    const who = Object.values(people).find(x => k.startsWith(`people/${x.person}/`));
    try { out.files[k] = syncCore.fromFile(syncCore.decrypt(who.key, Buffer.from(f.content, 'base64'))); } catch (e) { out.files[k] = { error: String(e.message) }; }
  }
  return out;
}

const m3u = lines => ['#EXTM3U', ...lines].join('\n') + '\n';
const log = [];

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => handle(req, res, body));
}).listen(port, '0.0.0.0', () => console.log('fake provider on', port));

function handle(req, res, body) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  log.push(`${req.method} ${p} ${req.headers['user-agent'] || ''}`);
  if (p === '/log') { res.end(log.join('\n')); return; }
  if (p.startsWith('/gh/')) return github(req, res, p.slice(3), body);
  let code = /^\/sync-code\/(\w+)$/.exec(p);
  if (code && people[code[1]]) { res.end(syncCore.makeCode({ repo: REPO, token: TOKEN, ...people[code[1]] })); return; }
  if (p === '/sync-report') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(syncReport())); return; }
  if (p.startsWith('/tmdb/3/')) return tmdb(res, p.slice(5), url.searchParams);
  let m = /^\/tmdb\/img\/(w\d+)\/[pb]\/(\d+)\.png$/.exec(p);
  if (m) { const [w, h] = sizes[m[1]] || [300, 450]; res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png(w, h, +m[2])); }
  m = /^\/sportlogo\/(\d+)\.png$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png(200, 200, 700 + +m[1])); }
  m = /^\/logo\/(\d+)\.png$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png(320, 180, 500 + +m[1])); }

  if (p === '/api/list/user/pass' || p === '/api/list/user/pass/m3u8') {
    res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
    return res.end(m3u(channels.flatMap(([g, n], i) => [`#EXTINF:-1 tvg-id="ch${i}" tvg-logo="${host}/logo/${i}.png" group-title="${g}",${n}`, `${host}/live/user/pass/${i}.ts`])));
  }
  if (p === '/api/list/user/pass/m3u8/movies') {
    res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
    return res.end(m3u(movies.flatMap((n, i) => [`#EXTINF:-1 group-title="Movies ${i % 2 ? 2024 : 2025}",${n}`, `${host}/movie/user/pass/${i}.mp4`])));
  }
  m = /^\/api\/list\/user\/pass\/m3u8\/tvshows\/(\d+)$/.exec(p);
  if (m) {
    const page = +m[1];
    const mine = page === 1 ? shows.slice(0, 5) : page === 2 ? shows.slice(5) : [];
    const lines = [];
    for (const s of mine) for (let season = 1; season <= 2; season++) for (let e = 1; e <= 4; e++) {
      const code = `S0${season}E0${e}`;
      lines.push(`#EXTINF:-1 group-title="${s} (2024)",${s} ${code}`, `${host}/series/user/pass/${encodeURIComponent(s)}/${code}.mp4`);
    }
    res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
    return res.end(m3u(lines));
  }
  // Sports replays come in pages too: 8 on the first, the rest on the second, then nothing new.
  m = /^\/api\/list\/user\/pass\/m3u8\/events\/(\d+)$/.exec(p);
  if (m) {
    const page = +m[1];
    const mine = page === 1 ? sports.slice(0, 8).map((s, i) => [s, i]) : page === 2 ? sports.slice(8).map((s, i) => [s, i + 8]) : [];
    const lines = mine.flatMap(([[league, name, art], i]) => {
      const logo = art === 'wide' ? ` tvg-logo="${host}/logo/${i}.png"` : art === 'logo' ? ` tvg-logo="${host}/sportlogo/${i}.png"` : '';
      return [`#EXTINF:-1${logo} group-title="${league}",${name}`, `${host}/events/user/pass/${i}.mp4`];
    });
    res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
    return res.end(m3u(lines));
  }
  if (/^\/live\/user\/pass\/\d+\.ts$/.test(p)) return paced(res);
  if (/^\/(movie|series|events)\/user\/pass\/.+\.mp4$/.test(p)) return file(req, res, clipMp4, 'video/mp4');
  res.writeHead(404); res.end();
}
