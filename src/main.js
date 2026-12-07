const { app, BrowserWindow, ipcMain, session, safeStorage, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const lib = require('./lib');

const PARTITION = 'porchlight'; // not "persist:" - nothing from the provider is cached to disk
const DEFAULT_UA = 'VLC/3.0.20 LibVLC/3.0.20';
const GUIDE_MAX_AGE = 12 * 3600000;      // the guide keeps 36 hours, so refresh it well before it runs out
const GUIDE_CHECK_EVERY = 30 * 60000;

let win, ses;
let unresolvedHost = '';                 // host name only, never the full link
let config = null;                       // { url, epgUrl, extra: [], userAgent }
let user = { favourites: [], progress: {} };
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

  guide = {};
  status.guideAt = 0;                    // if the guide fails now, the background check tries again soon
  const fresh = await fetchGuide();
  stillCurrent();
  applyGuide(fresh);
  status = { ...status, loadedAt: Date.now(), notes };
  saveLibrary();
  return summary();
}

async function fetchGuide() {
  const epg = config.epgUrl || playlistEpg;
  if (!epg) return { guide: {}, note: 'No guide link yet. Add your EPG link in Settings to see listings.' };
  try {
    const res = await request(epg, 300000);
    const fresh = await lib.parseXmltv(res.body, items.filter(i => i.kind === 'live'));
    return { guide: fresh, note: `Guide: ${Object.keys(fresh).length} channels have listings` };
  } catch (e) { return { guide: null, note: 'Guide could not be loaded: ' + reason(e) }; }
}

// A failed download keeps whatever guide we already had.
function applyGuide(result) {
  if (result.guide) { guide = result.guide; status.guideAt = Date.now(); }
  status.guideNote = result.note;
}

// Runs in the background at start-up and every half hour. Libraries saved by 1.0.2 did not keep
// the playlist's own guide link, so those get one full refresh instead.
function refreshGuideIfStale() {
  if (!config || !items.length || refreshing || guideJob) return;
  if (Date.now() - (status.guideAt || 0) < GUIDE_MAX_AGE) return;
  const gen = generation;
  guideJob = (async () => {
    if (playlistEpg === undefined && !config.epgUrl) return refresh();
    const result = await fetchGuide();
    if (gen !== generation) return;
    applyGuide(result);
    saveLibrary();
  })().catch(() => { /* noted in status; tried again at the next check */ }).finally(() => { guideJob = null; });
}

function summary() {
  return {
    configured: !!config,
    canRemember: canEncrypt(),
    loadedAt: status.loadedAt,
    guideAt: status.guideAt,
    notes: [...status.notes, status.guideNote].filter(Boolean),
    counts: { live: items.filter(i => i.kind === 'live').length, movie: items.filter(i => i.kind === 'movie').length, show: shows.size },
  };
}

// Only what the screen needs. Stream links stay in this process until something is played.
function view(i) {
  const fav = user.favourites.includes(i.id);
  if (i.kind === 'show') return { id: i.id, kind: 'show', name: i.name, logo: i.logo, count: i.episodes.length, fav };
  const v = { id: i.id, kind: i.kind, name: i.name, logo: i.logo, group: i.group, fav };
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

const pool = kind => kind === 'show' ? [...shows.values()] : items.filter(i => i.kind === kind);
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
    if (item) out.push(view(item));
    if (out.length === 24) break;
  }
  return out;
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
    config = { url, epgUrl, extra, userAgent: clean(input.userAgent) };
    applyUserAgent();
    try { const s = await refresh(); saveSecret('config.bin', config); return s; }
    catch (e) { config = previous; applyUserAgent(); throw e; }
  },
  refresh,
  settings: () => ({ hasUrl: !!config, epgUrl: config?.epgUrl || '', extra: (config?.extra || []).join('\n'), userAgent: config?.userAgent || '' }),
  async forget() {
    generation++;
    config = null; guide = {}; playlistEpg = undefined; index([]);
    status = { loadedAt: 0, notes: [], guideAt: 0, guideNote: '' };
    user = { favourites: [], progress: {} };
    for (const n of ['config.bin', 'library.bin', 'user.json']) fs.rmSync(file(n), { force: true });
    await ses.clearCache();
    return summary();
  },
  home: () => ({
    continueWatching: continueWatching(),
    favourites: user.favourites.map(lookup).filter(Boolean).map(view),
  }),
  groups(kind) {
    const m = new Map();
    for (const i of pool(kind)) m.set(i.group, (m.get(i.group) || 0) + 1);
    return [...m].map(([name, count]) => ({ name, count }));
  },
  list({ kind, group, query, favourites, offset = 0, limit = 120 }) {
    let l = pool(kind);
    if (group) l = l.filter(i => i.group === group);
    if (favourites) l = l.filter(i => user.favourites.includes(i.id));
    if (query) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      l = l.filter(i => words.every(w => i.name.toLowerCase().includes(w)));
    }
    return { total: l.length, items: l.slice(offset, offset + limit).map(view) };
  },
  show(id) {
    const s = shows.get(id);
    return s ? { ...view(s), episodes: s.episodes.map(view) } : null;
  },
  guide: id => (guide[id] || []).filter(p => p.stop > Date.now()).slice(0, 12),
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
    }
    for (const [name, fn] of Object.entries(handlers)) {
      ipcMain.handle(name, async (_e, arg) => {
        try { return { ok: true, value: await fn(arg) }; }
        catch (e) { return { ok: false, error: reason(e) }; }
      });
    }
    createWindow();
    setTimeout(refreshGuideIfStale, 5000);
    setInterval(refreshGuideIfStale, GUIDE_CHECK_EVERY);
  });
  app.on('window-all-closed', () => app.quit());
}
