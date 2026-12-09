const { app, BrowserWindow, ipcMain, session, safeStorage, Menu, net, shell, dialog, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const dns = require('dns');
const crypto = require('crypto');
const { execFile } = require('child_process');
const os = require('os');
const lib = require('./lib');
const { MetaStore } = require('./meta');
const { createRelay } = require('./relay');
const { createDownloads } = require('./downloads');
const syncCore = require('./sync-core');
const { createGitHub, syncOnce, SyncError } = require('./sync');
const { findVlc } = require('./vlc');

const PARTITION = 'porchlight'; // not "persist:" - nothing from the provider is cached to disk
const DEFAULT_UA = 'VLC/3.0.20 LibVLC/3.0.20';
const GUIDE_MAX_AGE = 12 * 3600000;      // the guide keeps 36 hours, so refresh it well before it runs out
const UPDATE_CHECK_EVERY = 6 * 3600000;

let win, ses;
let relay = null;                        // local relay for movies and episodes, see relay.js
// Downloads pause while the provider is in use: the player is open, or VLC is playing from it.
let playerOn = false, vlcOn = 0;
const holdDownloads = () => { if (downloads) downloads.hold(playerOn || vlcOn > 0); };
let unresolvedHost = '';                 // host name only, never the full link
let config = null;                       // { url, epgUrl, extra: [], userAgent, tmdbKey }
let meta = null;                         // TMDB posters and details, see meta.js
let metaIndex = new Map();               // TMDB title key -> ids of the movies and shows it belongs to
// The current profile's history: progress { id: { pos, dur, done, at } }, gone { id: at } (removed
// from Continue watching), fav { id: { on, at } } (favourites, with removals kept for sync), prefs.
let user = { progress: {}, gone: {}, fav: {}, prefs: {} };
let device = {};                         // this PC's own choices: { downloadsFolder, vlcPath }
let downloads = null;                    // see downloads.js
const SORTS = ['added', 'year', 'az'];
const SPORT_SORTS = ['date', 'added', 'az'];
const DEFAULT_SORT = { movie: 'year', show: 'az', sport: 'date' };
// Sports replays are added every day: their list (a small one) is fetched again when Sports is
// opened and it is more than an hour old, without reloading the whole library.
const SPORTS_MAX_AGE = 3600000;
// Pages Settings may open in the browser. Nothing else leaves the app.
const LINKS = {
  'tmdb-api': 'https://www.themoviedb.org/settings/api',
  'tmdb': 'https://www.themoviedb.org/',
  'releases': 'https://github.com/malicious-sol/porchlight/releases',
  'vlc': 'https://www.videolan.org/vlc/',
  'new-repo': 'https://github.com/new',
  'new-token': 'https://github.com/settings/personal-access-tokens/new',
};
let sortedCache = new Map();             // `${kind}|${sort}` -> sorted list, rebuilt with the library
let genreRowsCache = null;               // Home's genre rows, rebuilt when the library or TMDB details change
let items = [], byId = new Map(), shows = new Map(), guide = {};
let status = { loadedAt: 0, notes: [], guideAt: 0, guideNote: '' };
// When each movie and show first turned up in the lists, for Home's Recently added row: { id: ms }.
// 0 means it was already there when Porchlight started keeping track. null until the first load.
let added = null;
let addedBaseline = true;                // false after the playlist link changes: the old library says nothing
let libraryTriedAt = 0;                  // last background check for new titles, see refreshIfStale
let playlistEpg;                         // guide link named by the playlist itself; undefined until known
let refreshing = false, guideJob = null;
let sportsAt = 0, sportsNote = '', sportsJob = null, sportsTriedAt = 0;   // when the sports replays were fetched, or why not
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
// favourites is written too, so an older Porchlight still finds them.
const saveUser = () => writeAtomic(userFile(profiles.current), JSON.stringify({ ...user, favourites: favList() }));
const saveDevice = () => writeAtomic('device.json', JSON.stringify(device));
const isFav = id => !!(user.fav[id] && user.fav[id].on);
const favList = () => Object.entries(user.fav).filter(([, f]) => f.on).sort((a, b) => b[1].at - a[1].at).map(([id]) => id);
// Sports replays have a file of their own, so fetching the latest ones does not rewrite the whole library.
const saveSports = () => saveSecret('sports.bin', { items: items.filter(i => i.kind === 'sport'), at: sportsAt, note: sportsNote });
function saveLibrary() {
  saveSecret('library.bin', { items: items.filter(i => i.kind !== 'sport'), guide, status, playlistEpg, added });
  saveSports();
}

// ---------- profiles ----------
// Everyone on this PC can have a profile with their own Continue watching, favourites and sort
// choices. The first one keeps its history in user.json (as before profiles); others in user-<id>.json.
let profiles = { current: 'main', list: [{ id: 'main', name: 'Me' }] };
const userFile = id => (id === 'main' ? 'user.json' : `user-${id}.json`);
const saveProfiles = () => writeAtomic('profiles.json', JSON.stringify(profiles));
const cleanProfileName = name => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 30);

function loadUser(id) {
  let u = {};
  try { u = JSON.parse(fs.readFileSync(file(userFile(id)), 'utf8')) || {}; } catch { /* a new profile */ }
  const out = { progress: u.progress || {}, gone: u.gone || {}, fav: u.fav || {}, prefs: u.prefs || {} };
  // Up to 1.4 favourites were a plain list, newest first.
  if (!u.fav && Array.isArray(u.favourites)) {
    const now = Date.now();
    u.favourites.forEach((fid, n) => { out.fav[fid] = { on: true, at: now - n * 1000 }; });
  }
  return out;
}

function loadProfiles() {
  try {
    const p = JSON.parse(fs.readFileSync(file('profiles.json'), 'utf8'));
    if (p && Array.isArray(p.list) && p.list.length) profiles = { current: p.list.some(x => x.id === p.current) ? p.current : p.list[0].id, list: p.list };
  } catch { /* one profile, as before */ }
  user = loadUser(profiles.current);
}

function profileList() {
  return {
    current: profiles.current,
    list: profiles.list.map(p => ({ id: p.id, name: p.name, synced: syncCfg.links[p.id] ? syncCfg.links[p.id].name || p.name : '' })),
  };
}

async function switchProfile(id) {
  if (!profiles.list.some(p => p.id === id)) throw new Error('That profile is gone.');
  if (id === profiles.current) return profileList();
  if (syncRunning) await syncRunning.catch(() => {});
  saveUser();
  profiles.current = id;
  saveProfiles();
  user = loadUser(id);
  syncSoon(500);
  return profileList();
}

// ---------- sync between devices (see sync-core.js) ----------
// sync.bin (encrypted): { device, owner: { repo, token } | null, people: [{ name, person, key }],
// links: { profileId: { repo, token, person, key, name } } }. sync.json: what was seen last time.
let syncCfg = { device: '', owner: null, people: [], links: {} };
let syncMemo = {};
let syncInfo = { at: 0, error: '' };
let syncRunning = null, syncTimer = null;
let github = null;

function loadSync() {
  syncCfg = { device: '', owner: null, people: [], links: {}, ...(loadSecret('sync.bin') || {}) };
  try { syncMemo = JSON.parse(fs.readFileSync(file('sync.json'), 'utf8')) || {}; } catch { syncMemo = {}; }
  if (!syncCfg.device) syncCfg.device = syncCore.randomId();
}
const saveSync = () => saveSecret('sync.bin', syncCfg);
const currentLink = () => syncCfg.links[profiles.current] || null;

function syncStatus() {
  const link = currentLink();
  return {
    canSave: canEncrypt(),
    linked: !!link,
    name: link ? link.name : '',
    person: link ? link.person : '',
    repo: link ? link.repo : '',
    at: syncInfo.at,
    error: syncInfo.error,
    busy: !!syncRunning,
    owner: syncCfg.owner ? { repo: syncCfg.owner.repo } : null,
    people: syncCfg.people.map(p => ({ name: p.name, person: p.person })),
  };
}
const tellSync = () => { if (win && !win.isDestroyed()) win.webContents.send('sync', syncStatus()); };

function syncSoon(ms = 4000) {
  clearTimeout(syncTimer);
  if (currentLink()) syncTimer = setTimeout(() => syncNow().catch(() => {}), ms);
}

function syncNow() {
  const link = currentLink();
  if (!link) return Promise.resolve(syncStatus());
  if (syncRunning) return syncRunning;
  syncRunning = (async () => {
    try {
      const state = { progress: user.progress, gone: user.gone, fav: user.fav };
      const r = await syncOnce(github, link, syncCfg.device, state, syncMemo[link.person]);
      syncMemo[link.person] = r.memo;
      writeAtomic('sync.json', JSON.stringify(syncMemo));
      if (r.changed) {
        saveUser();
        if (win && !win.isDestroyed()) win.webContents.send('synced');
      }
      syncInfo = { at: Date.now(), error: r.unreadable ? 'Some sync files could not be read. They were made with an old code, and were skipped.' : '' };
    } catch (e) {
      syncInfo = { ...syncInfo, error: e instanceof SyncError ? e.message : `Sync failed: ${reason(e)}` };
    } finally {
      syncRunning = null;
      tellSync();
    }
    return syncStatus();
  })();
  tellSync();
  return syncRunning;
}

const syncHandlers = {
  syncStatus,
  syncNow,
  // The person who owns the GitHub repository sets it up once. This profile joins straight away.
  async syncSetup({ token, repo, name }) {
    if (!canEncrypt()) throw new Error('This PC cannot keep the token encrypted, so sync cannot be set up here.');
    token = String(token || '').trim();
    repo = await github.checkRepo(token, repo);
    // The name this profile goes by on every device (and on "Who's watching?").
    const me = profiles.list.find(p => p.id === profiles.current);
    if (cleanProfileName(name)) { me.name = cleanProfileName(name); saveProfiles(); }
    syncCfg.owner = { repo, token };
    // Codes made before (if the token changed) get the new token.
    for (const l of Object.values(syncCfg.links)) if (l.repo === repo) l.token = token;
    if (!currentLink()) {
      const person = { name: me.name, person: syncCore.randomId(), key: syncCore.newKey() };
      syncCfg.people.push(person);
      syncCfg.links[profiles.current] = { repo, token, ...person };
    }
    saveSync();
    return syncNow();
  },
  // A code from whoever set up sync. A profile already synced as someone else gets a new profile.
  async syncLink(code) {
    if (!canEncrypt()) throw new Error('This PC cannot keep the code encrypted, so sync cannot be set up here.');
    const c = syncCore.readCode(code);
    let link = currentLink();
    if (link && link.person === c.person) { syncCfg.links[profiles.current] = { ...link, ...c }; saveSync(); return { ...(await syncNow()), profiles: profileList() }; }
    // Someone who already has a profile here: switch to it.
    const theirs = profiles.list.find(p => syncCfg.links[p.id] && syncCfg.links[p.id].person === c.person);
    if (theirs) {
      await switchProfile(theirs.id);
      syncCfg.links[theirs.id] = { ...syncCfg.links[theirs.id], ...c };
      saveSync();
      return { ...(await syncNow()), profiles: profileList() };
    }
    if (link) {
      const id = syncCore.randomId();
      profiles.list.push({ id, name: cleanProfileName(c.name) || 'Profile' });
      saveProfiles();
      await switchProfile(id);
    } else {
      const me = profiles.list.find(p => p.id === profiles.current);
      if (me.name === 'Me' && c.name) { me.name = cleanProfileName(c.name); saveProfiles(); }
    }
    syncCfg.links[profiles.current] = { repo: c.repo, token: c.token, person: c.person, key: c.key, name: c.name };
    saveSync();
    return { ...(await syncNow()), profiles: profileList() };
  },
  // Stop syncing this profile. Its history stays on this PC.
  syncUnlink() {
    delete syncCfg.links[profiles.current];
    saveSync();
    syncInfo = { at: 0, error: '' };
    return syncStatus();
  },
  // A code for someone else (or for this profile on another device).
  syncMakeCode(name) {
    const owner = syncCfg.owner;
    if (!owner) throw new Error('Set up sync first.');
    name = cleanProfileName(name);
    if (!name) throw new Error('Type their name first.');
    const person = { name, person: syncCore.randomId(), key: syncCore.newKey() };
    syncCfg.people.push(person);
    saveSync();
    return syncCore.makeCode({ ...owner, ...person });
  },
  syncCode(person) {
    const link = currentLink();
    if (link && (!person || person === link.person)) return syncCore.makeCode(link);
    const p = syncCfg.owner && syncCfg.people.find(x => x.person === person);
    if (!p) throw new Error('That code is gone.');
    return syncCore.makeCode({ ...syncCfg.owner, ...p });
  },
  copy: text => clipboard.writeText(String(text || '').slice(0, 4000)),
  syncForgetPerson(person) {
    syncCfg.people = syncCfg.people.filter(p => p.person !== person);
    saveSync();
    return syncStatus();
  },
};

const profileHandlers = {
  profiles: profileList,
  switchProfile,
  addProfile(name) {
    name = cleanProfileName(name);
    if (!name) throw new Error('Type a name first.');
    if (profiles.list.length >= 8) throw new Error('That is the most profiles one PC can have.');
    const id = syncCore.randomId();
    profiles.list.push({ id, name });
    saveProfiles();
    return profileList();
  },
  renameProfile({ id, name }) {
    const p = profiles.list.find(x => x.id === id);
    name = cleanProfileName(name);
    if (!p || !name) throw new Error('Type a name first.');
    p.name = name;
    saveProfiles();
    return profileList();
  },
  async removeProfile(id) {
    if (profiles.list.length < 2) throw new Error('This is the only profile.');
    if (!profiles.list.some(p => p.id === id)) return profileList();
    if (id === profiles.current) await switchProfile(profiles.list.find(p => p.id !== id).id);
    profiles.list = profiles.list.filter(p => p.id !== id);
    saveProfiles();
    // The first profile's file is user.json; if it goes, the history goes with it.
    fs.rmSync(file(userFile(id)), { force: true });
    if (syncCfg.links[id]) { delete syncCfg.links[id]; saveSync(); }
    return profileList();
  },
};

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
  lib.describeSports(items.filter(i => i.kind === 'sport'));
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
// Only movies and shows are on TMDB: not channels or sports replays.
const onTmdb = i => !!i && (i.kind === 'movie' || i.kind === 'series' || i.kind === 'show');
const metaFor = i => meta && onTmdb(i) ? meta.get(metaKind(i), metaName(i)) : null;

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

// The provider's sports replays: /m3u8/events in pages (1, 2, ...) until a page brings nothing new,
// or the whole list at once where pages are not offered.
async function sportsEntries(base) {
  const seen = new Set(), out = [];
  let firstError = null;
  for (let page = 1; page <= 30; page++) {
    let r;
    try { r = await playlist(`${base}/m3u8/events/${page}`, 'sport'); }
    catch (e) { if (page === 1) firstError = e; break; }
    const fresh = r.entries.filter(e => !seen.has(e.url));
    if (!fresh.length) break;
    fresh.forEach(e => seen.add(e.url));
    append(out, fresh);
  }
  if (!out.length) {
    try { append(out, (await playlist(base + '/m3u8/events', 'sport')).entries); }
    catch (e) { throw firstError || e; }
  }
  return out;
}

// Sports opened: fetch the replays again if they are more than an hour old (at most every five
// minutes after a failure). The rest of the library stays as it is. true while it downloads.
function refreshSportsIfStale() {
  if (sportsJob) return true;
  const base = config && lib.apiListBase(config.url);
  if (!base || !items.length || refreshing) return false;
  if (Date.now() - sportsAt < SPORTS_MAX_AGE || Date.now() - sportsTriedAt < 5 * 60000) return false;
  sportsTriedAt = Date.now();
  const gen = generation;
  sportsJob = (async () => {
    let fresh;
    try { fresh = lib.buildLibrary(await sportsEntries(base)); }
    catch (e) {
      if (gen !== generation) return;
      const had = items.some(i => i.kind === 'sport') && sportsAt;
      sportsNote = `Sports replays could not be fetched: ${reason(e)}.${had ? ` Showing the ones from ${new Date(sportsAt).toLocaleString()}.` : ''}`;
      return;
    }
    if (gen !== generation || refreshing) return;
    // Links already in the library as something else stay as they are.
    const rest = items.filter(i => i.kind !== 'sport');
    const taken = new Set(rest.map(i => i.url));
    index([...rest, ...fresh.filter(i => !taken.has(i.url))]);
    sportsAt = Date.now();
    sportsNote = '';
    saveSports();
  })().catch(() => { /* noted above */ }).finally(() => {
    sportsJob = null;
    if (win && !win.isDestroyed()) win.webContents.send('sports');
  });
  return true;
}

// Every movie and show id in the library, each set to the same value.
function libraryIds(value) {
  const out = {};
  for (const i of items) if (i.kind === 'movie') out[i.id] = value;
  for (const s of shows.values()) out[s.id] = value;
  return out;
}
const noteAdded = known => lib.noteAdded(known, Object.keys(libraryIds(0)), Date.now());
const recentlyAdded = (limit = 24) => lib.newestAdded(added, id => {
  const i = lookup(id);
  return i && (i.kind === 'movie' || i.kind === 'show') ? i : null;
}, limit);

// Once a day the lists are fetched again in the background, so new titles show up in Recently
// added without pressing Refresh library. Never while something is playing; after a failed try,
// waits three hours.
const LIBRARY_MAX_AGE = 24 * 3600000;
function refreshIfStale() {
  if (!config || !items.length || refreshing || playerOn || vlcOn > 0) return;
  if (Date.now() - (status.loadedAt || 0) < LIBRARY_MAX_AGE || Date.now() - libraryTriedAt < 3 * 3600000) return;
  libraryTriedAt = Date.now();
  refresh().catch(() => { /* tried again later */ });
}

async function refresh() {
  if (!config) throw new Error('Add your playlist link first.');
  refreshing = true;
  try { return await refreshLibrary(); } finally { refreshing = false; }
}

async function refreshLibrary() {
  const gen = ++generation;
  const stillCurrent = () => { if (gen !== generation) throw new Error('Stopped because your login was changed or removed.'); };
  const notes = [], entries = [];
  let sportsFetched = 0, sportsFailed = '';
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
    try {
      append(extras, await sportsEntries(base));
      sportsFetched = Date.now();
    } catch (e) { sportsFailed = `Sports replays could not be fetched: ${reason(e)}.`; }
  }
  for (const [n, url] of (config.extra || []).entries()) {
    try { append(extras, (await playlist(url)).entries); }
    catch (e) { notes.push(`Extra playlist ${n + 1} failed: ${reason(e)}`); }
  }
  // Extras go first so their movie/series labels win when the same link is also in the main list.
  append(entries, extras);
  append(entries, main.entries);
  stillCurrent();
  // What was there before this load. Libraries saved before 1.6.0 kept no dates, so their titles
  // count as already there and only titles new since then count as added now.
  const known = added || (addedBaseline && items.length ? libraryIds(0) : null);
  index(lib.buildLibrary(entries));
  playlistEpg = main.epg;
  added = noteAdded(known);
  addedBaseline = true;

  // The guide waits until Live TV is opened. Listings already saved stay (channel ids are stable)
  // but count as stale, so opening Live TV fetches fresh ones.
  status.guideAt = 0;
  status = { ...status, loadedAt: Date.now(), notes };
  sportsAt = sportsFetched;
  sportsNote = sportsFailed;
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

// Tries each of the provider's guide links until one gives listings for at least one channel.
// (Free public guides matched by name were tried in 1.2.4-1.2.6 and removed: this provider's
// stream names do not reliably say what the stream plays.)
async function fetchGuide() {
  const live = items.filter(i => i.kind === 'live');
  const links = guideLinks();
  const failed = [];
  for (const [label, url] of links) {
    try {
      const { body, via } = await downloadGuide(url);
      const fresh = await lib.parseXmltv(body, live);
      const count = Object.keys(fresh).length;
      if (!count) { failed.push(`${label} had no listings for your channels`); continue; }
      const also = failed.length || via ? ` (from ${label}${via}${failed.length ? '; ' + failed.join('; ') : ''})` : '';
      return { guide: fresh, note: `Guide: ${count.toLocaleString()} channels have listings${also}` };
    } catch (e) { failed.push(`${label}: ${reason(e)}`); }
  }

  if (!links.length) return { guide: null, note: '' };
  const all = failed.map(f => f[0].toUpperCase() + f.slice(1));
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
    notes: [...status.notes, sportsNote, status.guideNote].filter(Boolean),
    counts: { live: items.filter(i => i.kind === 'live').length, movie: items.filter(i => i.kind === 'movie').length, show: shows.size,
      sport: items.filter(i => i.kind === 'sport').length },
    pictures: {
      live: items.filter(i => i.kind === 'live' && i.logo).length,
      movie: items.filter(i => i.kind === 'movie' && i.logo).length,
      show: [...shows.values()].filter(s => s.logo).length,
    },
  };
}

// Only what the screen needs. Stream links stay in this process until something is played.
function view(i) {
  const fav = isFav(i.id);
  const m = i.kind !== 'series' ? metaFor(i) : null;
  const logo = i.logo || (onTmdb(i) && meta && meta.poster(m || metaFor(i))) || '';
  // Shown when the pointer rests on a poster.
  const extra = m ? { rating: m.r || null, genres: meta.genreNames(metaKind(i), m).slice(0, 2) } : {};
  if (i.kind === 'show') return { id: i.id, kind: 'show', name: i.name, logo, year: yearFor(i) || null, count: i.episodes.length, fav, ...extra };
  const v = { id: i.id, kind: i.kind, name: i.name, logo, group: i.group, fav, ...extra };
  if (i.kind === 'movie') v.year = yearFor(i) || null;
  if (i.kind === 'series') Object.assign(v, { show: i.show, showId: i.showId, season: i.season, episode: i.episode });
  if (i.kind === 'sport') Object.assign(v, { title: i.title || i.name, league: i.league || i.group, when: i.when || 0 });
  if (i.kind === 'live') {
    const now = Date.now(), list = guide[i.id] || [];
    v.now = list.find(p => p.start <= now && p.stop > now) || null;
    v.next = list.find(p => p.start > now) || null;
  }
  const p = user.progress[i.id];
  if (p && p.dur) v.progress = Math.min(1, p.pos / p.dur);
  if (p && !p.done) v.resumeAt = Math.round(p.pos);   // where Resume starts; finished ones start over
  if (i.kind === 'movie' || i.kind === 'series') { const d = downloadState(i.id); if (d) v.download = d; }
  return v;
}

function pool(kind, sort) {
  const base = kind === 'show' ? [...shows.values()] : items.filter(i => i.kind === kind);
  if (kind === 'sport') {
    if (sort !== 'date' && sort !== 'az') return base;
    // Games move from "upcoming" to played as days pass, so the date order is kept for an hour at most.
    const key = `sport|${sort}|${sort === 'date' ? Math.floor(Date.now() / 3600000) : ''}`;
    if (!sortedCache.has(key)) {
      for (const k of sortedCache.keys()) if (k.startsWith(`sport|${sort}|`)) sortedCache.delete(k);
      sortedCache.set(key, lib.sortSports(base, sort));
    }
    return sortedCache.get(key);
  }
  if (kind === 'live' || !SORTS.includes(sort) || sort === 'added') return base;
  const key = `${kind}|${sort}`;
  if (!sortedCache.has(key)) sortedCache.set(key, lib.sortTitles(base, sort, yearFor));
  return sortedCache.get(key);
}
// Sports replays are filed by league; everything else by the provider's category.
const groupOf = i => (i.kind === 'sport' ? i.league || i.group : i.group);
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

// ---------- VLC ----------
const vlcPath = () => findVlc({ chosen: device.vlcPath, readShortcut: p => shell.readShortcutLink(p).target });

// ---------- downloads (see downloads.js) ----------
const downloadsFolder = () => device.downloadsFolder || path.join(app.getPath('videos'), 'Porchlight');
function existingParent(dir) {
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

// What the queue keeps about a title, so it shows (and plays) even with no internet.
function downloadEntry(i) {
  const parent = i.kind === 'series' ? shows.get(i.showId) : i;
  const m = metaFor(parent);
  const poster = (parent && parent.logo) || (m && meta.poster(m)) || '';
  return { id: i.id, kind: i.kind, name: i.name, show: i.show || '', showId: i.showId || '', season: i.season || 0, episode: i.episode || 0,
    year: i.kind === 'movie' ? yearFor(i) || null : null, poster };
}

// Posters are saved beside the list, so the Downloads page looks right offline.
async function savePoster(id) {
  const r = downloads.record(id);
  if (!r || !r.poster || r.posterFile || !/^https?:/i.test(r.poster)) return;
  try {
    const res = await net.fetch(r.poster, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) return;
    fs.mkdirSync(file('posters'), { recursive: true });
    const f = path.join(file('posters'), crypto.createHash('sha1').update(id).digest('hex').slice(0, 16) + '.jpg');
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
    r.posterFile = f;
    downloads.flush();
  } catch { /* the page shows the online poster, or initials */ }
}

function downloadsView() {
  const list = downloads.list().map(d => {
    const r = downloads.record(d.id);
    const poster = r && r.posterFile && relay && fs.existsSync(r.posterFile) ? relay.fileUrl(r.posterFile) : d.poster;
    const p = user.progress[d.id];
    return { ...d, poster, progress: p && p.dur ? Math.min(1, p.pos / p.dur) : 0, resumeAt: p && !p.done ? Math.round(p.pos) : 0 };
  });
  let free = null;
  try { const st = fs.statfsSync(existingParent(downloadsFolder())); free = st.bavail * st.bsize; } catch { /* unknown */ }
  return { list, folder: downloadsFolder(), free };
}

function downloadState(id) {
  const d = downloads && downloads.stateOf(id);
  if (!d) return null;
  return { state: d.state, percent: d.total ? Math.min(99, Math.floor(d.bytes * 100 / d.total)) : 0 };
}

const downloadHandlers = {
  downloads: downloadsView,
  // Movies and episodes, by id. Returns how many were added.
  download(ids) {
    const list = [].concat(ids).map(id => byId.get(id)).filter(i => i && (i.kind === 'movie' || i.kind === 'series'));
    if (!list.length) throw new Error('Only movies and episodes can be downloaded.');
    const added = downloads.add(list.map(downloadEntry));
    for (const i of list) savePoster(i.id);
    return added;
  },
  downloadSeason({ showId, season }) {
    const s = shows.get(showId);
    if (!s) throw new Error('That show is no longer in your playlist.');
    return downloadHandlers.download(s.episodes.filter(e => e.season === season).map(e => e.id));
  },
  downloadState,
  downloadPause: id => downloads.pause(id),
  downloadResume: id => downloads.resume(id),
  downloadRemove(id) {
    const r = downloads.record(id);
    if (r && r.posterFile) fs.rm(r.posterFile, { force: true }, () => {});
    downloads.remove(id);
  },
  async downloadFolder() {
    const r = await dialog.showOpenDialog(win, { title: 'Save downloads in', defaultPath: existingParent(downloadsFolder()), properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0]) { device.downloadsFolder = r.filePaths[0]; saveDevice(); }
    return downloadsView();
  },
  openDownloads() {
    fs.mkdirSync(downloadsFolder(), { recursive: true });
    shell.openPath(downloadsFolder());
  },
  showDownload(id) {
    const f = downloads.fileOf(id);
    if (f) shell.showItemInFolder(f);
  },
};

const handlers = {
  ...profileHandlers,
  ...syncHandlers,
  ...downloadHandlers,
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
    // A different playlist: nothing in it counts as recently added.
    const before = { added, addedBaseline };
    if (!previous || previous.url !== url) { added = null; addedBaseline = false; }
    try { const s = await refresh(); saveSecret('config.bin', config); return s; }
    catch (e) { config = previous; ({ added, addedBaseline } = before); applyUserAgent(); throw e; }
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
    config = null; guide = {}; playlistEpg = undefined; index([]); added = null;
    status = { loadedAt: 0, notes: [], guideAt: 0, guideNote: '' };
    sportsAt = 0; sportsNote = ''; sportsTriedAt = 0;
    // Every profile and the sync settings go too. Downloaded files stay where they are.
    for (const p of profiles.list) fs.rmSync(file(userFile(p.id)), { force: true });
    profiles = { current: 'main', list: [{ id: 'main', name: 'Me' }] };
    user = loadUser('main');
    syncCfg = { device: syncCfg.device, owner: null, people: [], links: {} };
    syncMemo = {};
    for (const n of ['config.bin', 'library.bin', 'sports.bin', 'user.json', 'profiles.json', 'sync.bin', 'sync.json']) fs.rmSync(file(n), { force: true });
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
      { title: 'Favourites', items: favList().map(lookup).filter(Boolean).map(view) },
      { title: 'Recently added', items: recentlyAdded().map(view) },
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
    for (const i of pool(kind)) m.set(groupOf(i), (m.get(groupOf(i)) || 0) + 1);
    const list = [...m].map(([name, count]) => ({ name, count }));
    if (kind === 'live') return list;                        // live keeps the provider's order
    // Some providers file every show under its own name, which makes no useful category.
    if (list.length > 20 && list.length > pool(kind).length / 2) return [];
    return lib.sortGroups(list);
  },
  genres(kind) {
    if (!meta || kind === 'live' || kind === 'sport') return [];
    const counts = new Map();
    for (const i of pool(kind)) for (const g of new Set((metaFor(i) || {}).g)) counts.set(g, (counts.get(g) || 0) + 1);
    const names = meta.data.genres[kind === 'movie' ? 'movie' : 'tv'] || {};
    return [...counts].filter(([id]) => names[id]).map(([id, count]) => ({ id, name: names[id], count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
  list({ kind, group, genre, query, favourites, sort, offset = 0, limit = 120 }) {
    let l = pool(kind, sort);
    if (group) l = l.filter(i => groupOf(i) === group);
    if (genre) l = l.filter(i => ((metaFor(i) || {}).g || []).includes(+genre));
    if (favourites) l = l.filter(i => isFav(i.id));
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
    return onTmdb(i) ? details(i) : null;
  },
  // Titles on screen without details are looked up first.
  want(ids) {
    if (!meta || !config || !config.tmdbKey) return;
    meta.want(ids.map(lookup).filter(onTmdb).map(i => [metaKind(i), metaName(i)]), true);
  },
  // Sports is open: fetch the latest replays if the list is old. true while it downloads.
  wantSports: () => refreshSportsIfStale(),
  // Live TV categories about sport, in the provider's order.
  liveSports() {
    const m = new Map();
    for (const i of items) if (i.kind === 'live' && lib.isSportsCategory(i.group)) m.set(i.group, (m.get(i.group) || 0) + 1);
    return [...m].map(([name, count]) => ({ name, count }));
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
    const on = !isFav(id);
    user.fav[id] = { on, at: Date.now() };
    saveUser();
    syncSoon();
    return on;
  },
  play(id) {
    const i = byId.get(id);
    const p = user.progress[id];
    const position = p && !p.done ? p.pos : 0;
    // A downloaded copy plays from this PC, and leaves the provider's connection free.
    const saved = downloads && downloads.fileOf(id);
    const savedUrl = saved && relay ? relay.fileUrl(saved) : null;
    if (!i) {
      const r = savedUrl && downloads.record(id);
      return r ? { id, kind: r.kind, name: r.name, show: r.show, showId: r.showId, season: r.season, episode: r.episode, logo: '', fav: isFav(id),
        url: savedUrl, local: savedUrl, offline: true, position, nextId: null } : null;
    }
    const next = nextEpisode(i);
    if (savedUrl) return { ...view(i), url: savedUrl, local: savedUrl, offline: true, position, nextId: next ? next.id : null };
    const pausing = !!downloads && downloads.list().some(j => j.state === 'running');
    playerOn = true;
    holdDownloads();
    if (relay) relay.note(`Play pressed for a ${i.kind === 'series' ? 'episode' : i.kind}${pausing ? ' (paused a download)' : ''}`);
    // Movies and episodes play through the local relay, which rides out a busy provider after a seek.
    const local = relay && i.kind !== 'live' && /^https?:/i.test(i.url) ? relay.url(i.id, i.url) : null;
    return { ...view(i), url: i.url, local, position, nextId: next ? next.id : null };
  },
  // The player closed: downloads carry on, and the new progress is shared.
  stopped() {
    if (relay) relay.note('Player window closed');
    playerOn = false;
    holdDownloads();
    syncSoon(1500);
  },
  progress({ id, position, duration }) {
    const i = byId.get(id) || (downloads && downloads.record(id));
    if (!i || i.kind === 'live' || !(duration > 0) || !(position >= 0)) return;
    const done = position / duration > 0.93;
    if (position < 10 && !done) return;
    user.progress[id] = { pos: position, dur: duration, done, at: Date.now() };
    saveUser();
  },
  prefs: () => ({ 'sort.movie': DEFAULT_SORT.movie, 'sort.show': DEFAULT_SORT.show, 'sort.sport': DEFAULT_SORT.sport, ...user.prefs }),
  setPref({ key, value }) {
    const ok = /^sort\.(movie|show)$/.test(key) ? SORTS.includes(value)
      : key === 'sort.sport' ? SPORT_SORTS.includes(value)
        : key === 'sidebar' && ['full', 'icons'].includes(value);
    if (!ok) throw new Error('Unknown setting.');
    user.prefs = { ...user.prefs, [key]: value };
    saveUser();
  },
  dismiss(id) {
    const i = byId.get(id);
    const ids = i && i.kind === 'series' ? shows.get(i.showId).episodes.map(e => e.id) : [id];
    const now = Date.now();
    ids.forEach(x => { if (user.progress[x]) { delete user.progress[x]; user.gone[x] = now; } });
    saveUser();
    syncSoon();
  },
  async vlc(id) {
    const saved = downloads && downloads.fileOf(id);
    const i = byId.get(id) || (saved && downloads.record(id));
    if (!i) return false;
    const exe = await vlcPath();
    if (!exe) return false;
    // Movies and episodes start where you left off.
    const p = user.progress[id];
    const from = i.kind !== 'live' && p && !p.done && p.pos > 5 ? [`--start-time=${Math.floor(p.pos)}`] : [];
    // Movies and episodes go through the relay: VLC asks for a new spot before closing the old
    // connection, which a provider that allows one connection turns away (VLC then shows no picture).
    const relayed = !saved && relay && i.kind !== 'live' && /^https?:/i.test(i.url) ? relay.url(i.id, i.url, 'vlc') : null;
    const agent = saved || relayed ? [] : ['--http-user-agent', config?.userAgent || DEFAULT_UA];
    const title = String(i.kind === 'series' && i.show ? `${i.show} S${i.season}E${i.episode}` : i.name || '').replace(/\s*\((19|20)\d\d\)\s*$/, '');
    const usesProvider = !saved;
    if (usesProvider) { vlcOn++; holdDownloads(); }
    if (relay) relay.note(`VLC opened for a ${i.kind === 'series' ? 'episode' : i.kind}${saved ? ' (downloaded copy)' : relayed ? ' through the relay' : ' straight from the provider'}${from.length ? ', resuming' : ''}`);
    // Downloads wait until VLC is closed, since it uses the provider's connection.
    execFile(exe, [...agent, ...from, ...(title ? [`--meta-title=${title}`] : []), saved || relayed || i.url], () => {
      if (usesProvider) { vlcOn--; holdDownloads(); }
      if (relay) relay.note('VLC closed');
    });
    return relayed ? 'relay' : true;
  },
  vlcStatus: async () => ({ path: await vlcPath(), chosen: !!device.vlcPath, always: !!device.vlcAlways }),
  // Settings: play movies and episodes in VLC straight away, so Porchlight never opens a
  // connection of its own first (many accounts allow one at a time).
  vlcAlways(on) {
    device.vlcAlways = !!on;
    saveDevice();
    return device.vlcAlways;
  },
  // Status codes, timings and sizes of the last connections to the provider, without links,
  // for when playback misbehaves.
  async playbackReport() {
    const exe = await vlcPath();
    const lines = [
      `Porchlight ${app.getVersion()} on Windows ${os.release()}`,
      `VLC: ${exe ? 'found' : 'not found'}${device.vlcAlways ? ', movies open in VLC straight away' : ''}`,
      `Downloads: ${downloads ? downloads.list().filter(j => j.state === 'running').length : 0} running`,
      '',
      ...(relay ? relay.history() : ['(the relay did not start)']),
    ];
    return lines.join('\n').replace(/https?:\/\/\S+/g, '[link]');
  },
  // Settings: point at vlc.exe by hand.
  async vlcChoose() {
    const r = await dialog.showOpenDialog(win, { title: 'Find vlc.exe', properties: ['openFile'], filters: [{ name: 'VLC', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return { path: await vlcPath(), chosen: !!device.vlcPath, always: !!device.vlcAlways };
    if (!/(^|[\\/])vlc\.exe$/i.test(r.filePaths[0])) throw new Error('Pick vlc.exe. It is in the folder VLC was installed to.');
    device.vlcPath = r.filePaths[0];
    saveDevice();
    return { path: device.vlcPath, chosen: true, always: !!device.vlcAlways };
  },
  fullscreen(on) { win.setFullScreen(on ?? !win.isFullScreen()); },
  isFullscreen: () => win.isFullScreen(),
  openLink(which) { if (LINKS[which]) shell.openExternal(LINKS[which]); },
  updateStatus: () => update,
  checkForUpdates,
  installUpdate() {
    if (update.state !== 'ready') throw new Error('No update is ready yet.');
    saveUser();
    if (downloads) downloads.flush();
    setImmediate(() => updater.quitAndInstall(true, true));   // silent install, then start again
  },
};

function applyUserAgent() { ses.setUserAgent(config?.userAgent || DEFAULT_UA); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 900, minHeight: 600,
    backgroundColor: '#14120f', title: 'Porchlight', autoHideMenuBar: true,
    // No grey Windows title bar: the page draws its own (#titlebar in style.css, same colour and
    // height) and Windows keeps its own minimise, maximise (with snap layouts) and close buttons.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1d1a16', symbolColor: '#f4efe6', height: 40 },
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
    const r = createRelay({
      resolve: id => { const i = byId.get(id); return i && i.kind !== 'live' ? i.url : null; },
      userAgent: () => config?.userAgent || DEFAULT_UA,
      lookup: lookupWithFallback,
      onState: state => { if (win && !win.isDestroyed()) win.webContents.send('stream', state); },
    });
    r.start().then(() => { relay = r; }, () => { /* no relay: movies play straight from the provider */ });
    try { device = JSON.parse(fs.readFileSync(file('device.json'), 'utf8')) || {}; } catch { device = {}; }
    loadProfiles();
    loadSync();
    github = createGitHub((url, options) => net.fetch(url, options));
    downloads = createDownloads({
      stateFile: file('downloads.json'),
      folder: downloadsFolder,
      userAgent: () => config?.userAgent || DEFAULT_UA,
      lookup: lookupWithFallback,
      info: id => { const i = byId.get(id); return i ? { url: i.url } : null; },
      onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('downloads', downloadsView()); },
    });
    const cached = config && loadSecret('library.bin');
    if (cached) {
      const sports = loadSecret('sports.bin');
      index(sports ? [...cached.items.filter(i => i.kind !== 'sport'), ...sports.items] : cached.items);
      if (sports) { sportsAt = sports.at || 0; sportsNote = sports.note || ''; }
      guide = cached.guide;
      playlistEpg = cached.playlistEpg;
      added = cached.added || null;
      status = { guideAt: 0, guideNote: '', ...cached.status };
      // 1.0.2 kept the guide's status line with the other notes.
      if (!('guideAt' in cached.status)) status.notes = status.notes.filter(n => !/^(Guide|No guide link)/.test(n));
      // Saved before the guide link could be worked out from the playlist link: fetch it now.
      if (/^No guide link/.test(status.guideNote || '') && guideLink()) status.guideAt = 0;
      // 1.2.3 and earlier counted a guide with no listings as up to date: fetch it again.
      if (!guide || !Object.keys(guide).length) status.guideAt = 0;
      // Listings from the free guides (1.2.4-1.2.6) were often wrong: drop them.
      if (/free US guide|free Canada guide/.test(status.guideNote || '')) { guide = {}; status.guideAt = 0; }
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
    downloads.start();
    // Sync shortly after start, every five minutes, and when the window comes back to the front.
    syncSoon(3000);
    setInterval(() => syncNow().catch(() => {}), 5 * 60000);
    setTimeout(refreshIfStale, 2 * 60000);
    setInterval(refreshIfStale, 30 * 60000);
    win.on('focus', () => { if (currentLink() && Date.now() - syncInfo.at > 60000) syncNow().catch(() => {}); });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { if (downloads) downloads.flush(); });
}
