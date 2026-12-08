const { app, BrowserWindow, ipcMain, session, safeStorage, Menu, net, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const dns = require('dns');
const { execFile } = require('child_process');
const lib = require('./lib');
const { MetaStore } = require('./meta');

const PARTITION = 'porchlight'; // not "persist:" - nothing from the provider is cached to disk
const DEFAULT_UA = 'VLC/3.0.20 LibVLC/3.0.20';
const GUIDE_MAX_AGE = 12 * 3600000;      // the guide keeps 36 hours, so refresh it well before it runs out
const UPDATE_CHECK_EVERY = 6 * 3600000;

let win, ses;
let unresolvedHost = '';                 // host name only, never the full link
let config = null;                       // { url, epgUrl, extra: [], userAgent, tmdbKey }
let meta = null;                         // TMDB posters and details, see meta.js
let metaIndex = new Map();               // TMDB title key -> ids of the movies and shows it belongs to
let user = { favourites: [], progress: {}, prefs: {} };
const SORTS = ['added', 'year', 'az'];
const DEFAULT_SORT = { movie: 'year', show: 'az' };
// Pages Settings may open in the browser. Nothing else leaves the app.
const LINKS = {
  'tmdb-api': 'https://www.themoviedb.org/settings/api',
  'tmdb': 'https://www.themoviedb.org/',
  'releases': 'https://github.com/malicious-sol/porchlight/releases',
};
let sortedCache = new Map();             // `${kind}|${sort}` -> sorted list, rebuilt with the library
let genreRowsCache = null;               // Home's genre rows, rebuilt when the library or TMDB details change
let items = [], byId = new Map(), shows = new Map(), guide = {};
let status = { loadedAt: 0, notes: [], guideAt: 0, guideNote: '' };
let playlistEpg;                         // guide link named by the playlist itself; undefined until known
let refreshing = false, guideJob = null;
let generation = 0;                      // bumped when the library is replaced or forgotten, so late background work is dropped

const file = name => path.join(app.getPath('userData'), name);
const canEncrypt = () => safeStorage.isEncryptionAvailable();

function writeAtomic(name, data) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(file(name) + '.tmp', data);
  fs.renameSync(file(name) + '.tmp', file(name));
}
function saveSecret(name, value) {
  if (canEncrypt()) writeAtomic(name, safeStorage.encryptString(JSON.stringify(value)));
}
function loadSecret(name) {
  try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(file(name)))); } catch { return null; }
}
const saveUser = () => writeAtomic('user.json', JSON.stringify(user));
const saveLibrary = () => saveSecret('library.bin', { items, guide, status, playlistEpg });

function index(list) {
  items = list;
  sortedCache = new Map();
  genreRowsCache = null;
  byId = new Map(items.map(i => [i.id, i]));
  shows = new Map();
  for (const i of items) {
    if (i.kind !== 'series') continue;
    let s = shows.get(i.showId);
    if (!s) shows.set(i.showId, s = { id: i.showId, kind: 'show', name: i.show, logo: i.logo, group: i.group, episodes: [] });
    if (!s.logo) s.logo = i.logo;
    s.episodes.push(i);
  }
  for (const s of shows.values()) s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  metaIndex = new Map();
  const add = (k, id) => { const l = metaIndex.get(k); if (l) l.push(id); else metaIndex.set(k, [id]); };
  for (const i of items) if (i.kind === 'movie') add(MetaStore.titleKey('movie', metaName(i)), i.id);
  for (const s of shows.values()) add(MetaStore.titleKey('tv', s.name), s.id);
}

// ---------- TMDB details ----------
const metaKind = i => i.kind === 'movie' ? 'movie' : 'tv';
// Providers that file movies under "Movies 2024" leave the year out of the title, so add it back
// for the TMDB search: it tells remakes apart.
function metaName(i) {
  if (i.kind === 'series') return i.show;
  const year = i.kind === 'movie' && !/\((19|20)\d\d\)/.test(i.name) && lib.yearOf(i.group);
  return year ? `${i.name} (${year})` : i.name;
}
// Movies filed under "Movies 2024" take that year; a show's category year is more likely when it
// was added, so TMDB's first-air year comes first for shows.
const yearFor = i => lib.yearOf(i.name) || (i.kind === 'show'
  ? (metaFor(i) || {}).y || lib.yearOf(i.group)
  : lib.yearOf(i.group) || (metaFor(i) || {}).y) || 0;
const metaFor = i => meta && i && i.kind !== 'live' ? meta.get(metaKind(i), metaName(i)) : null;

// Queues every movie and show that has no details yet: newest movies first, taking turns with
// shows so both pages fill in together. Titles on screen jump ahead (see want).
function lookUpAll() {
  if (!meta || !config || !config.tmdbKey) return;
  const movies = pool('movie', 'year').map(i => ['movie', metaName(i)]);
  const tv = [...shows.values()].map(s => ['tv', s.name]);
  const list = [];
  for (let n = 0; n < Math.max(movies.length, tv.length); n++) {
    if (n < movies.length) list.push(movies[n]);
    if (n < tv.length) list.push(tv[n]);
  }
  meta.want(list);
}

async function fetchJson(url, headers) {
  const res = await net.fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000) });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

function startMeta() {
  meta = new MetaStore(file('meta.json'), fetchJson);
  // Tell the window about new posters so cards fill in as they arrive.
  meta.onChange(keys => {
    for (const k of sortedCache.keys()) if (k.endsWith('|year')) sortedCache.delete(k);
    genreRowsCache = null;
    // Episode names and stills for Continue watching cards already on screen.
    const episodes = {};
    for (const k of keys) {
      if (!k.startsWith('episode:')) continue;
      const [t, season, episode] = k.slice(8).split(':');
      const e = meta.episode(+t, +season, +episode);
      if (e) episodes[k.slice(8)] = { still: meta.still(e), name: e.n || '' };
    }
    if (Object.keys(episodes).length && win && !win.isDestroyed()) win.webContents.send('episodes', episodes);
    const posters = {};
    for (const k of keys) {
      for (const id of metaIndex.get(k) || []) {
        const i = lookup(id), m = metaFor(i);
        if (m && m.p && !i.logo) posters[id] = meta.poster(m);
      }
    }
    if (Object.keys(posters).length && win && !win.isDestroyed()) win.webContents.send('posters', posters);
  });
  if (config && config.tmdbKey) { meta.setKey(config.tmdbKey); lookUpAll(); }
}

function details(i) {
  const m = metaFor(i), kind = metaKind(i);
  return {
    ...view(i),
    year: yearFor(i) || null,
    rating: m && m.r ? m.r : null,
    overview: m ? m.o : '',
    genres: m ? meta.genreNames(kind, m) : [],
    backdrop: m ? meta.backdrop(m) : '',
    backdropLarge: m ? meta.backdrop(m, 'original') : '',
    poster: i.logo || (m ? meta.poster(m, 'w500') : ''),
  };
}

function metaStatus() {
  if (!meta || !config || !config.tmdbKey) return { hasKey: false };
  const movies = items.filter(i => i.kind === 'movie');
  return {
    hasKey: true,
    state: meta.state,
    pending: meta.pending(),
    found: { movie: movies.filter(i => metaFor(i)).length, show: [...shows.values()].filter(s => metaFor(s)).length },
    total: { movie: movies.length, show: shows.size },
  };
}

// Library items that are on TMDB's trending list this week, in trending order.
function trending(kind) {
  const ids = (meta && meta.data.trending[kind === 'movie' ? 'movie' : 'tv']) || [];
  if (!ids.length) return [];
  const rank = new Map(ids.map((id, n) => [id, n]));
  const found = [], seen = new Set();
  for (const i of pool(kind)) {
    const m = metaFor(i);
    if (m && rank.has(m.t) && !seen.has(m.t)) { seen.add(m.t); found.push([rank.get(m.t), i]); }
  }
  return found.sort((a, b) => a[0] - b[0]).map(x => x[1]);
}

// ---------- updates ----------
// New versions are published as GitHub Releases of the app's public repository. An installed copy
// downloads one in the background and installs it when Porchlight closes, or at once on request.
let updater = null;
let update = { state: 'off', version: app.getVersion(), next: '', percent: 0, checkedAt: 0, error: '' };

function setUpdate(change) {
  update = { ...update, ...change };
  if (win && !win.isDestroyed()) win.webContents.send('update', update);
}

function startUpdates() {
  // Only the installed app can update itself; a copy unzipped by hand or run from source cannot.
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return setUpdate({ state: 'not-installed' });
  try { updater = require('electron-updater').autoUpdater; }
  catch { return setUpdate({ state: 'not-installed' }); }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => setUpdate({ state: 'checking', error: '' }));
  updater.on('update-not-available', () => setUpdate({ state: 'current', checkedAt: Date.now() }));
  updater.on('update-available', i => setUpdate({ state: 'downloading', next: i.version, percent: 0, checkedAt: Date.now() }));
  updater.on('download-progress', p => setUpdate({ state: 'downloading', percent: Math.floor(p.percent) }));
  updater.on('update-downloaded', i => setUpdate({ state: 'ready', next: i.version, percent: 100 }));
  updater.on('error', updateFailed);
  setUpdate({ state: 'idle' });
  setTimeout(checkForUpdates, 15000);
  setInterval(checkForUpdates, UPDATE_CHECK_EVERY);
}

function checkForUpdates() {
  if (!updater || update.state === 'downloading' || update.state === 'ready') return update;
  updater.checkForUpdates().catch(updateFailed);
  return update;
}

// The updater's errors carry whole HTTP responses. A release that is missing or still uploading
// just means there is nothing to install yet; anything else gets one short line.
function updateFailed(e) {
  const text = reason(e);
  if (/latest\.yml|No published versions|\b404\b/i.test(text)) return setUpdate({ state: 'current', checkedAt: Date.now() });
  const offline = /ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|CONNECTION|TIMED_OUT)/.test(text);
  setUpdate({ state: 'error', error: offline ? 'no internet connection.' : text.split(/\n|\s+at\s|\(/)[0].trim().slice(0, 120) });
}

async function request(url, ms = 180000) {
  unresolvedHost = '';
  let res;
  try { res = await ses.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) }); }
  catch (e) {
    if (unresolvedHost) throw new Error(`${e.message} (could not look up "${unresolvedHost}")`);
    throw e;
  }
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  return res;
}
const playlist = async (url, kind) => lib.parseM3U(await (await request(url)).text(), kind);

// ---------- public DNS fallback ----------
// Some guides live on a storage server that this PC's own DNS cannot find even though it exists.
// When a normal lookup has failed, downloadPublicDns asks a public DNS-over-HTTPS service for the
// address instead. Certificates are still checked against the real host name.
const PUBLIC_DNS = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve'];

async function publicLookup(host) {
  let lastError;
  for (const server of PUBLIC_DNS) {
    try {
      const res = await net.fetch(`${server}?name=${encodeURIComponent(host)}&type=A`,
        { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(10000) });
      const body = await res.json();
      const found = (body.Answer || []).filter(r => r.type === 1).map(r => r.data);
      if (found.length) return found[0];
      lastError = new Error(`"${host}" does not exist, even on public DNS`);
    } catch (e) { lastError = lastError || e; }
  }
  throw lastError;
}

function lookupWithFallback(host, options, cb) {
  dns.lookup(host, options, (err, address, family) => {
    if (!err) return cb(null, address, family);
    publicLookup(host).then(ip => (options && options.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)), cb);
  });
}

// GET that follows redirects and resolves names through the fallback. Resolves to the response stream.
function downloadPublicDns(url, ms = 300000, hops = 5) {
  const u = new URL(url);
  const client = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
  if (!client) return Promise.reject(new Error('unsupported link'));
  return new Promise((resolve, reject) => {
    const req = client.get(u, { headers: { 'User-Agent': config?.userAgent || DEFAULT_UA }, lookup: lookupWithFallback, timeout: ms }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (!hops) return reject(new Error('too many redirects'));
        return resolve(downloadPublicDns(new URL(res.headers.location, u).href, ms, hops - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`the server answered ${res.statusCode}`)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
// Not target.push(...source): spreading a very large list overflows the call stack.
const append = (target, source) => { for (const x of source) target.push(x); };
const reason = e => String(e && e.message || e).replace(/https?:\/\/\S+/g, '[link]');

async function refresh() {
  if (!config) throw new Error('Add your playlist link first.');
  refreshing = true;
  try { return await refreshLibrary(); } finally { refreshing = false; }
}

async function refreshLibrary() {
  const gen = ++generation;
  const stillCurrent = () => { if (gen !== generation) throw new Error('Stopped because your login was changed or removed.'); };
  const notes = [], entries = [];
  const main = await playlist(config.url).catch(e => { throw new Error('Could not load the playlist: ' + reason(e)); });
  if (!main.entries.length) throw new Error('That link did not return any channels. Check it and try again.');

  const extras = [];
  const base = lib.apiListBase(config.url);
  if (base) {
    try {
      const movies = await playlist(base + '/m3u8/movies', 'movie');
      append(extras, movies.entries);
      notes.push(`Movies list: ${movies.entries.length}`);
    } catch (e) { notes.push('Movies list not available: ' + reason(e)); }
    const seen = new Set();
    let count = 0;
    for (let page = 1; page <= 100; page++) {
      try {
        const r = await playlist(`${base}/m3u8/tvshows/${page}`, 'series');
        const fresh = r.entries.filter(e => !seen.has(e.url));
        if (!fresh.length) break;
        fresh.forEach(e => seen.add(e.url));
        append(extras, fresh);
        count += fresh.length;
      } catch (e) { if (page === 1) notes.push('TV show pages not available: ' + reason(e)); break; }
    }
    if (!count) {
      try {
        const r = await playlist(base + '/m3u8/tvshows', 'series');
        append(extras, r.entries);
        count = r.entries.length;
      } catch { /* already noted above */ }
    }
    notes.push(`TV episodes: ${count}`);
  }
  for (const [n, url] of (config.extra || []).entries()) {
    try { append(extras, (await playlist(url)).entries); }
    catch (e) { notes.push(`Extra playlist ${n + 1} failed: ${reason(e)}`); }
  }
  // Extras go first so their movie/series labels win when the same link is also in the main list.
  append(entries, extras);
  append(entries, main.entries);
  stillCurrent();
  index(lib.buildLibrary(entries));
  playlistEpg = main.epg;

  // The guide waits until Live TV is opened. Listings already saved stay (channel ids are stable)
  // but count as stale, so opening Live TV fetches fresh ones.
  status.guideAt = 0;
  status = { ...status, loadedAt: Date.now(), notes };
  saveLibrary();
  lookUpAll();
  return summary();
}

// Where the guide might be, best first: the link pasted in Settings, the one the playlist names,
// then the guides that Apollo-style providers publish beside their lists. Labels only, never the
// links themselves, go into notes.
function guideLinks() {
  if (!config) return [];
  const seen = new Set();
  return [['your guide link', config.epgUrl], ["the playlist's guide link", playlistEpg],
    ...lib.apiGuideUrls(config.url).map((u, n) => [n ? 'the automatic 7-day guide' : 'the automatic guide', u])]
    .filter(([, url]) => url && !seen.has(url) && seen.add(url));
}
const guideLink = () => guideLinks().length > 0;

// Free guides for US and Canadian channels, used when the provider's own guide gives nothing.
// They do not know the provider's channel ids, so channels are matched by name.
const PUBLIC_GUIDES = [
  ['the free US guide', 'https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz'],
  ['the free Canada guide', 'https://epgshare01.online/epgshare01/epg_ripper_CA2.xml.gz'],
];

async function downloadGuide(url) {
  try { return { body: (await request(url, 300000)).body, via: '' }; }
  catch (e) {
    // This PC could not find the guide's server: look it up on public DNS instead.
    if (!/ERR_NAME_NOT_RESOLVED/.test(e.message)) throw e;
    const host = unresolvedHost;
    const body = await downloadPublicDns(url).catch(e2 => { throw new Error(`${e.message}; public DNS: ${reason(e2)}`); });
    return { body, via: host ? `, found ${host} through public DNS` : ', found through public DNS' };
  }
}

// Tries each of the provider's guide links until one gives listings for at least one channel,
// then falls back to the free guides.
async function fetchGuide() {
  const live = items.filter(i => i.kind === 'live');
  const links = guideLinks();
  const failed = [];
  for (const [label, url] of links) {
    try {
      const { body, via } = await downloadGuide(url);
      // Loose names too: a guide the provider did not make for this playlist (like a pasted one)
      // rarely shares its channel ids.
      const fresh = await lib.parseXmltv(body, live, Date.now(), { loose: true });
      const count = Object.keys(fresh).length;
      if (!count) { failed.push(`${label} had no listings for your channels`); continue; }
      const also = failed.length || via ? ` (from ${label}${via}${failed.length ? '; ' + failed.join('; ') : ''})` : '';
      return { guide: fresh, note: `Guide: ${count.toLocaleString()} channels have listings${also}` };
    } catch (e) { failed.push(`${label}: ${reason(e)}`); }
  }

  const merged = {}, claimed = new Set(), used = [], publicFailed = [];
  for (const [label, url] of PUBLIC_GUIDES) {
    try {
      const { body } = await downloadGuide(url);
      const fresh = await lib.parseXmltv(body, live, Date.now(), { loose: true, claimed });
      if (Object.keys(fresh).length) { Object.assign(merged, fresh); used.push(label); }
      else publicFailed.push(`${label} had no listings for your channels`);
    } catch (e) { publicFailed.push(`${label}: ${reason(e)}`); }
  }
  const count = Object.keys(merged).length;
  const own = links.length ? "Your provider's own guide could not be loaded" : 'You have not added a guide link';
  if (count) {
    return { guide: merged, note: `Guide: ${count.toLocaleString()} channels have listings from ${used.join(' and ')}, ` +
      `matched by channel name, so a few may be missing or wrong. ${own}.` };
  }
  const all = [...failed, ...publicFailed].map(f => f[0].toUpperCase() + f.slice(1));
  return { guide: null, note: `Guide could not be loaded. ${all.join('. ')}.` };
}

// A failed download keeps whatever guide we already had.
function applyGuide(result) {
  if (result.guide && Object.keys(result.guide).length) { guide = result.guide; status.guideAt = Date.now(); }
  status.guideNote = result.note;
}

// The guide is only fetched while Live TV is open (when it opens, then every half hour while it
// stays open), at most every 12 hours, so people who never watch live TV never download it.
// Libraries saved by 1.0.2 did not keep the playlist's own guide link, so those get one full
// library refresh first. Returns true while a download is running.
function refreshGuideIfStale() {
  if (guideJob) return true;
  if (!config || !items.length || refreshing) return false;
  if (Date.now() - (status.guideAt || 0) < GUIDE_MAX_AGE) return false;
  const gen = generation;
  guideJob = (async () => {
    if (playlistEpg === undefined && !guideLink()) await refresh();
    const result = await fetchGuide();
    if (gen !== generation) return;
    applyGuide(result);
    saveLibrary();
  })().catch(() => { /* noted in status; tried again the next time Live TV is opened */ }).finally(() => {
    guideJob = null;
    if (win && !win.isDestroyed()) win.webContents.send('guide');
  });
  return true;
}

function summary() {
  return {
    configured: !!config,
    canRemember: canEncrypt(),
    loadedAt: status.loadedAt,
    guideAt: status.guideAt,
    notes: [...status.notes, status.guideNote].filter(Boolean),
    counts: { live: items.filter(i => i.kind === 'live').length, movie: items.filter(i => i.kind === 'movie').length, show: shows.size },
    pictures: {
      live: items.filter(i => i.kind === 'live' && i.logo).length,
      movie: items.filter(i => i.kind === 'movie' && i.logo).length,
      show: [...shows.values()].filter(s => s.logo).length,
    },
  };
}

// Only what the screen needs. Stream links stay in this process until something is played.
function view(i) {
  const fav = user.favourites.includes(i.id);
  const m = i.kind !== 'live' && i.kind !== 'series' ? metaFor(i) : null;
  const logo = i.logo || (i.kind !== 'live' && meta && meta.poster(m || metaFor(i))) || '';
  // Shown when the pointer rests on a poster.
  const extra = m ? { rating: m.r || null, genres: meta.genreNames(metaKind(i), m).slice(0, 2) } : {};
  if (i.kind === 'show') return { id: i.id, kind: 'show', name: i.name, logo, year: yearFor(i) || null, count: i.episodes.length, fav, ...extra };
  const v = { id: i.id, kind: i.kind, name: i.name, logo, group: i.group, fav, ...extra };
  if (i.kind === 'movie') v.year = yearFor(i) || null;
  if (i.kind === 'series') Object.assign(v, { show: i.show, showId: i.showId, season: i.season, episode: i.episode });
  if (i.kind === 'live') {
    const now = Date.now(), list = guide[i.id] || [];
    v.now = list.find(p => p.start <= now && p.stop > now) || null;
    v.next = list.find(p => p.start > now) || null;
  }
  const p = user.progress[i.id];
  if (p && p.dur) v.progress = Math.min(1, p.pos / p.dur);
  return v;
}

function pool(kind, sort) {
  const base = kind === 'show' ? [...shows.values()] : items.filter(i => i.kind === kind);
  if (kind === 'live' || !SORTS.includes(sort) || sort === 'added') return base;
  const key = `${kind}|${sort}`;
  if (!sortedCache.has(key)) sortedCache.set(key, lib.sortTitles(base, sort, yearFor));
  return sortedCache.get(key);
}
const lookup = id => byId.get(id) || shows.get(id);

function nextEpisode(item) {
  if (!item || item.kind !== 'series') return null;
  const eps = shows.get(item.showId).episodes;
  return eps[eps.findIndex(e => e.id === item.id) + 1] || null;
}

function continueWatching() {
  const out = [], seenShows = new Set();
  const recent = Object.entries(user.progress).sort((a, b) => b[1].at - a[1].at);
  for (const [id, p] of recent) {
    let item = byId.get(id);
    if (!item) continue;
    if (item.kind === 'series') {
      if (seenShows.has(item.showId)) continue;
      seenShows.add(item.showId);
    }
    if (p.done) item = nextEpisode(item);
    if (item) out.push(wideView(item));
    if (out.length === 24) break;
  }
  return out;
}

// A Continue watching card: a wide picture (the episode's still once TMDB has it, else the show's
// or movie's backdrop), the episode name and the time left.
function wideView(i) {
  const v = view(i);
  const parent = i.kind === 'series' ? shows.get(i.showId) : i;
  const m = metaFor(parent);
  v.still = m ? meta.backdrop(m, 'w780') : '';
  if (i.kind === 'series' && m && m.t && i.season && i.episode) {
    v.episodeKey = MetaStore.episodeKey(m.t, i.season, i.episode);
    const e = meta.episode(m.t, i.season, i.episode);
    if (e && e.s) v.still = meta.still(e);
    if (e && e.n) v.episodeName = e.n;
  }
  const p = user.progress[i.id];
  if (p && !p.done && p.dur > p.pos) v.left = Math.round(p.dur - p.pos);
  return v;
}

const takeTurns = (a, b) => {
  const out = [];
  for (let n = 0; n < Math.max(a.length, b.length); n++) { if (n < a.length) out.push(a[n]); if (n < b.length) out.push(b[n]); }
  return out;
};

// The big banner on Home rotates through up to five titles that have a wide picture: what you
// were watching, then this week's trending movies and shows, taking turns.
function featured(cw) {
  const watching = cw.map(v => lookup(v.kind === 'series' ? v.showId : v.id)).slice(0, 2);
  const out = [], seen = new Set();
  for (const i of [...watching, ...takeTurns(trending('movie'), trending('show'))]) {
    if (!i || seen.has(i.id) || !(metaFor(i) || {}).b) continue;
    seen.add(i.id);
    const d = details(i);
    d.reason = watching.includes(i) ? 'Continue watching' : 'Trending this week';
    // What the Play button starts: the episode Continue watching has for this show, else the first.
    if (i.kind === 'show') {
      const next = cw.find(v => v.showId === i.id) || view(i.episodes[0]);
      d.play = { id: next.id, season: next.season, episode: next.episode, resume: !!next.progress };
    } else d.play = { id: i.id, resume: !!d.progress };
    out.push(d);
    if (out.length === 5) break;
  }
  return out;
}

// Genre rows on Home: the newest titles with posters, movies and shows taking turns. TMDB names
// genres differently for movies and shows.
const HOME_GENRES = [
  ['Comedy', ['Comedy'], ['Comedy']],
  ['Reality', [], ['Reality']],
  ['Crime', ['Crime'], ['Crime']],
  ['Action and adventure', ['Action', 'Adventure'], ['Action & Adventure']],
];
function genreRows() {
  if (genreRowsCache) return genreRowsCache;
  const pick = (kind, names) => {
    const all = meta.data.genres[kind === 'movie' ? 'movie' : 'tv'] || {};
    const ids = new Set(Object.keys(all).filter(id => names.includes(all[id])).map(Number));
    const out = [];
    if (!ids.size) return out;
    for (const i of pool(kind, 'year')) {
      const m = metaFor(i);
      if (m && (i.logo || m.p) && (m.g || []).some(g => ids.has(g)) && out.push(i) === 24) break;
    }
    return out;
  };
  if (!meta) return [];
  const rows = HOME_GENRES.map(([title, movie, tv]) => ({ title, ids: takeTurns(pick('movie', movie), pick('show', tv)).slice(0, 24).map(i => i.id) }));
  if (rows.some(r => r.ids.length)) genreRowsCache = rows;     // empty until TMDB's genre list arrives
  return rows;
}

const handlers = {
  summary,
  async connect(input) {
    const clean = s => String(s || '').trim();
    const url = clean(input.url) || (config && config.url) || '';
    const epgUrl = clean(input.epgUrl);
    const extra = String(input.extra || '').split(/\s+/).filter(Boolean);
    for (const u of [url, epgUrl, ...extra].filter(Boolean)) {
      if (!/^https?:\/\//i.test(u)) throw new Error('Links must start with http:// or https://');
    }
    if (!url) throw new Error('Paste your M3U link.');
    const previous = config;
    config = { url, epgUrl, extra, userAgent: clean(input.userAgent), tmdbKey: previous ? previous.tmdbKey : '' };
    applyUserAgent();
    try { const s = await refresh(); saveSecret('config.bin', config); return s; }
    catch (e) { config = previous; applyUserAgent(); throw e; }
  },
  refresh,
  settings: () => ({ hasUrl: !!config, epgUrl: config?.epgUrl || '', extra: (config?.extra || []).join('\n'), userAgent: config?.userAgent || '', tmdb: metaStatus() }),
  async setTmdbKey(key) {
    if (!config) throw new Error('Add your playlist link first.');
    key = String(key || '').trim();
    if (key && !(await meta.test(key))) throw new Error('TMDB did not accept that key. Copy the "API Key" or the "API Read Access Token" from your TMDB settings.');
    config = { ...config, tmdbKey: key };
    saveSecret('config.bin', config);
    meta.setKey(key);
    lookUpAll();
    return metaStatus();
  },
  async forget() {
    generation++;
    config = null; guide = {}; playlistEpg = undefined; index([]);
    status = { loadedAt: 0, notes: [], guideAt: 0, guideNote: '' };
    user = { favourites: [], progress: {}, prefs: {} };
    for (const n of ['config.bin', 'library.bin', 'user.json']) fs.rmSync(file(n), { force: true });
    meta.setKey('');
    meta.clear();
    await ses.clearCache();
    return summary();
  },
  home() {
    if (meta) meta.pump();               // keeps the trending lists fresh
    const cw = continueWatching();
    if (meta && config && config.tmdbKey) {
      meta.wantEpisodes(cw.filter(v => v.episodeKey && !v.episodeName).map(v => v.episodeKey.split(':').map(Number)));
    }
    const rows = [
      { title: 'Continue watching', wide: true, items: cw },
      { title: 'Favourites', items: user.favourites.map(lookup).filter(Boolean).map(view) },
      { title: 'Trending movies', items: trending('movie').slice(0, 24).map(view) },
      { title: 'Trending shows', items: trending('show').slice(0, 24).map(view) },
      { title: 'Newest movies', items: pool('movie', 'year').slice(0, 24).map(view) },
      { title: 'Newest shows', items: pool('show', 'year').slice(0, 24).map(view) },
      ...genreRows().map(r => ({ title: r.title, items: r.ids.map(lookup).filter(Boolean).map(view) })),
    ].filter(r => r.items.length);
    return { featured: featured(cw), rows };
  },
  groups(kind) {
    const m = new Map();
    for (const i of pool(kind)) m.set(i.group, (m.get(i.group) || 0) + 1);
    const list = [...m].map(([name, count]) => ({ name, count }));
    if (kind === 'live') return list;                        // live keeps the provider's order
    // Some providers file every show under its own name, which makes no useful category.
    if (list.length > 20 && list.length > pool(kind).length / 2) return [];
    return lib.sortGroups(list);
  },
  genres(kind) {
    if (!meta || kind === 'live') return [];
    const counts = new Map();
    for (const i of pool(kind)) for (const g of new Set((metaFor(i) || {}).g)) counts.set(g, (counts.get(g) || 0) + 1);
    const names = meta.data.genres[kind === 'movie' ? 'movie' : 'tv'] || {};
    return [...counts].filter(([id]) => names[id]).map(([id, count]) => ({ id, name: names[id], count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
  list({ kind, group, genre, query, favourites, sort, offset = 0, limit = 120 }) {
    let l = pool(kind, sort);
    if (group) l = l.filter(i => i.group === group);
    if (genre) l = l.filter(i => ((metaFor(i) || {}).g || []).includes(+genre));
    if (favourites) l = l.filter(i => user.favourites.includes(i.id));
    if (query) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      l = l.filter(i => words.every(w => i.name.toLowerCase().includes(w)));
    }
    return { total: l.length, items: l.slice(offset, offset + limit).map(view) };
  },
  show(id) {
    const s = shows.get(id);
    return s ? { ...details(s), episodes: s.episodes.map(view) } : null;
  },
  details(id) {
    const i = lookup(id);
    return i && i.kind !== 'live' ? details(i) : null;
  },
  // Titles on screen without details are looked up first.
  want(ids) {
    if (!meta || !config || !config.tmdbKey) return;
    meta.want(ids.map(lookup).filter(i => i && i.kind !== 'live').map(i => [metaKind(i), metaName(i)]), true);
  },
  guide: id => (guide[id] || []).filter(p => p.stop > Date.now()).slice(0, 12),
  // Live TV is open: fetch the guide if it is missing or old. true while it downloads.
  wantGuide: () => refreshGuideIfStale(),
  // What is on now for channels already on screen, after the guide arrives.
  onAir(ids) {
    const now = Date.now();
    return Object.fromEntries((ids || []).map(id => [id, (guide[id] || []).find(p => p.start <= now && p.stop > now) || null]));
  },
  favourite(id) {
    const at = user.favourites.indexOf(id);
    if (at >= 0) user.favourites.splice(at, 1); else user.favourites.unshift(id);
    saveUser();
    return at < 0;
  },
  play(id) {
    const i = byId.get(id);
    if (!i) return null;
    const p = user.progress[id];
    const next = nextEpisode(i);
    return { ...view(i), url: i.url, position: p && !p.done ? p.pos : 0, nextId: next ? next.id : null };
  },
  progress({ id, position, duration }) {
    const i = byId.get(id);
    if (!i || i.kind === 'live' || !(duration > 0) || !(position >= 0)) return;
    const done = position / duration > 0.93;
    if (position < 10 && !done) return;
    user.progress[id] = { pos: position, dur: duration, done, at: Date.now() };
    saveUser();
  },
  prefs: () => ({ 'sort.movie': DEFAULT_SORT.movie, 'sort.show': DEFAULT_SORT.show, ...user.prefs }),
  setPref({ key, value }) {
    const ok = /^sort\.(movie|show)$/.test(key) ? SORTS.includes(value) : key === 'sidebar' && ['full', 'icons'].includes(value);
    if (!ok) throw new Error('Unknown setting.');
    user.prefs = { ...user.prefs, [key]: value };
    saveUser();
  },
  dismiss(id) {
    const i = byId.get(id);
    const ids = i && i.kind === 'series' ? shows.get(i.showId).episodes.map(e => e.id) : [id];
    ids.forEach(x => delete user.progress[x]);
    saveUser();
  },
  vlc(id) {
    const i = byId.get(id);
    if (!i) return false;
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    const exe = roots.map(r => path.join(r, 'VideoLAN', 'VLC', 'vlc.exe')).find(p => fs.existsSync(p));
    if (!exe) return false;
    execFile(exe, ['--http-user-agent', config.userAgent || DEFAULT_UA, i.url], () => {});
    return true;
  },
  fullscreen(on) { win.setFullScreen(on ?? !win.isFullScreen()); },
  isFullscreen: () => win.isFullScreen(),
  openLink(which) { if (LINKS[which]) shell.openExternal(LINKS[which]); },
  updateStatus: () => update,
  checkForUpdates,
  installUpdate() {
    if (update.state !== 'ready') throw new Error('No update is ready yet.');
    saveUser();
    setImmediate(() => updater.quitAndInstall(true, true));   // silent install, then start again
  },
};

function applyUserAgent() { ses.setUserAgent(config?.userAgent || DEFAULT_UA); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 900, minHeight: 600,
    backgroundColor: '#14120f', title: 'Porchlight', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), partition: PARTITION, contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  // The player hides its bar while the window is full screen.
  for (const [event, on] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    win.on(event, () => win.webContents.send('fullscreen', on));
  }
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // Look names up the way Windows does, so VPN and router DNS settings apply to this app too.
    app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' });
    ses = session.fromPartition(PARTITION);
    ses.webRequest.onErrorOccurred(details => {
      if (details.error === 'net::ERR_NAME_NOT_RESOLVED') unresolvedHost = new URL(details.url).hostname;
    });
    ses.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'fullscreen'));
    // Providers rarely send CORS headers, which the built-in player needs to read streams.
    ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      const headers = {};
      for (const [k, v] of Object.entries(details.responseHeaders || {})) {
        if (!/^access-control-allow-(origin|credentials)$/i.test(k)) headers[k] = v;
      }
      headers['Access-Control-Allow-Origin'] = ['*'];
      cb({ responseHeaders: headers });
    });
    config = loadSecret('config.bin');
    applyUserAgent();
    try { user = { ...user, ...JSON.parse(fs.readFileSync(file('user.json'), 'utf8')) }; } catch { /* first run */ }
    const cached = config && loadSecret('library.bin');
    if (cached) {
      index(cached.items);
      guide = cached.guide;
      playlistEpg = cached.playlistEpg;
      status = { guideAt: 0, guideNote: '', ...cached.status };
      // 1.0.2 kept the guide's status line with the other notes.
      if (!('guideAt' in cached.status)) status.notes = status.notes.filter(n => !/^(Guide|No guide link)/.test(n));
      // Saved before the guide link could be worked out from the playlist link: fetch it now.
      if (/^No guide link/.test(status.guideNote || '') && guideLink()) status.guideAt = 0;
      // 1.2.3 and earlier counted a guide with no listings as up to date: fetch it again.
      if (!guide || !Object.keys(guide).length) status.guideAt = 0;
      if (!status.guideAt) status.guideNote = '';
    }
    for (const [name, fn] of Object.entries(handlers)) {
      ipcMain.handle(name, async (_e, arg) => {
        try { return { ok: true, value: await fn(arg) }; }
        catch (e) { return { ok: false, error: reason(e) }; }
      });
    }
    startMeta();
    createWindow();
    startUpdates();
  });
  app.on('window-all-closed', () => app.quit());
}
