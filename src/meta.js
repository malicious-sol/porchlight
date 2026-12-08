// Movie and show details from TMDB (themoviedb.org): posters, backdrops, genres, ratings and plots.
// Each title is looked up once in the background and kept in meta.json beside the other data. The
// file holds only public film information, keyed by title; no links or logins.
const fs = require('fs');

const API = 'https://api.themoviedb.org/3';
const IMAGES = 'https://image.tmdb.org/t/p/';
const MISS_RETRY = 30 * 86400000;        // titles TMDB did not know are tried again after 30 days
const LISTS_MAX_AGE = 12 * 3600000;      // genres and trending
const CONCURRENCY = 4;
const SPACING = 40;                      // ms between requests: at most about 25 a second

const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

// What to search for, from names like "The Designer (2026)" or "EN - Some Film [4K]".
// Only a year in brackets counts, so "Blade Runner 2049" keeps its number.
function searchTerms(name) {
  const s = String(name || '');
  const y = s.match(/\((19\d\d|20\d\d)\)/);
  const query = s
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((19|20)\d\d\)/g, ' ')
    .replace(/^\s*[A-Z]{2,3}\s*[:|-]\s+/, ' ')
    .replace(/\b(4K|UHD|FHD|HD|SD|HDR|HEVC|1080p|720p|2160p)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  return { query, year: y ? +y[1] : 0 };
}

const resultYear = r => +String(r.release_date || r.first_air_date || '').slice(0, 4) || 0;
const resultTitles = r => [r.title, r.original_title, r.name, r.original_name].filter(Boolean).map(norm);

// Picks the best TMDB search result, or null. An exact title wins; otherwise TMDB's own first
// result is trusted when its year agrees (within a year, for late releases) or we have no year.
function pickResult(results, { query, year }) {
  const list = (results || []).filter(r => r && r.id);
  if (!list.length) return null;
  const want = norm(query);
  const yearOk = r => !year || !resultYear(r) || Math.abs(resultYear(r) - year) <= 1;
  return list.find(r => resultTitles(r).includes(want) && yearOk(r))
    || (yearOk(list[0]) ? list[0] : null);
}

function record(r) {
  return {
    t: r.id,
    p: r.poster_path || '',
    b: r.backdrop_path || '',
    g: r.genre_ids || [],
    r: Math.round((r.vote_average || 0) * 10) / 10,
    y: resultYear(r),
    o: String(r.overview || '').slice(0, 600),
    at: Date.now(),
  };
}

class MetaStore {
  // fetchJson(url, headers) resolves to { status, body }.
  constructor(path, fetchJson) {
    this.path = path;
    this.fetchJson = fetchJson;
    this.key = '';
    this.data = { titles: {}, genres: { movie: {}, tv: {} }, trending: { movie: [], tv: [] }, listsAt: 0, episodes: {} };
    this.resetQueue();
    this.episodeQueue = [];
    this.running = 0;
    this.last = 0;
    this.state = 'off';                    // off | ready | bad-key | offline
    this.listeners = new Set();
    this.changed = new Set();
    this.flushTimer = null;
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.path, 'utf8'));
      if (d && d.titles) this.data = { ...this.data, ...d };
    } catch { /* first run */ }
  }
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      fs.writeFileSync(this.path + '.tmp', JSON.stringify(this.data));
      fs.renameSync(this.path + '.tmp', this.path);
    } catch { /* tried again with the next change */ }
  }
  saveSoon() { if (!this.saveTimer) { this.saveTimer = setTimeout(() => this.save(), 10000); this.saveTimer.unref?.(); } }
  // Titles to look up, as [kind, name, key]. "front" holds the ones on screen, looked up first;
  // "back" holds everything else in order. A key leaves "queued" once it is done or dropped, so
  // copies left behind in either list are skipped.
  resetQueue() {
    this.front = [];
    this.back = [];
    this.backAt = 0;
    this.queued = new Set();
    this.inFlight = new Set();
  }
  clear() {
    this.resetQueue();
    this.episodeQueue = [];
    this.data = { titles: {}, genres: { movie: {}, tv: {} }, trending: { movie: [], tv: [] }, listsAt: 0, episodes: {} };
    clearTimeout(this.saveTimer); this.saveTimer = null;
    fs.rmSync(this.path, { force: true });
  }

  setKey(key) {
    this.key = String(key || '').trim();
    this.state = this.key ? 'ready' : 'off';
    if (this.key) this.pump();
  }
  onChange(fn) { this.listeners.add(fn); }

  static titleKey(kind, name) {
    const { query, year } = searchTerms(name);
    return `${kind}:${norm(query)}:${year}`;
  }
  get(kind, name) {
    const r = this.data.titles[MetaStore.titleKey(kind, name)];
    return r && r.t ? r : null;
  }
  known(kind, name) {
    const r = this.data.titles[MetaStore.titleKey(kind, name)];
    return !!r && (r.t || Date.now() - r.at < MISS_RETRY);
  }

  // Adds titles to look up. front = the ones on screen now: they jump ahead, even of titles
  // that were already waiting.
  want(list, front = false) {
    const batch = [], keys = new Set();
    for (const [kind, name] of list) {
      const k = MetaStore.titleKey(kind, name);
      if (this.known(kind, name) || keys.has(k)) continue;
      if (!front && this.queued.has(k)) continue;
      keys.add(k);
      this.queued.add(k);
      batch.push([kind, name, k]);
    }
    if (front) this.front = [...batch, ...this.front.filter(e => !keys.has(e[2]))];
    else for (const e of batch) this.back.push(e);
    this.pump();
  }
  pending() { return this.queued.size; }

  // Episode names and stills (wide pictures) for Continue watching, by TMDB show id, season and
  // episode. Each is fetched once, and only for the episodes Home shows.
  static episodeKey(t, season, episode) { return `${t}:${season}:${episode}`; }
  episode(t, season, episode) {
    const r = this.data.episodes[MetaStore.episodeKey(t, season, episode)];
    return r && (r.n || r.s) ? r : null;
  }
  wantEpisodes(list) {
    for (const [t, season, episode] of list) {
      const k = MetaStore.episodeKey(t, season, episode);
      const r = this.data.episodes[k];
      if (!t || (r && (r.n || r.s || Date.now() - r.at < MISS_RETRY)) || this.episodeQueue.some(e => e[3] === k)) continue;
      this.episodeQueue.push([t, season, episode, k]);
    }
    this.pumpEpisodes();
  }
  pumpEpisodes() {
    if (this.episodeJob || this.state !== 'ready' || !this.episodeQueue.length) return;
    this.episodeJob = (async () => {
      while (this.episodeQueue.length && this.state === 'ready') {
        const [t, season, episode, k] = this.episodeQueue[0];
        try {
          const r = await this.api(`/tv/${t}/season/${season}/episode/${episode}`);
          this.data.episodes[k] = { n: String(r.name || '').slice(0, 200), s: r.still_path || '', at: Date.now() };
        } catch (e) {
          if (e.retry) break;                                    // offline or busy: try again next time
          this.data.episodes[k] = { at: Date.now() };            // TMDB does not have this episode
        }
        this.episodeQueue.shift();
        this.changed.add('episode:' + k);
        this.flushSoon();
        this.saveSoon();
      }
    })().catch(() => {}).finally(() => { this.episodeJob = null; });
  }

  next() {
    const usable = e => this.queued.has(e[2]) && !this.inFlight.has(e[2]);
    while (this.front.length) { const e = this.front.shift(); if (usable(e)) return e; }
    while (this.backAt < this.back.length) {
      const e = this.back[this.backAt++];
      if (this.backAt > 10000 && this.backAt * 2 > this.back.length) { this.back = this.back.slice(this.backAt); this.backAt = 0; }
      if (usable(e)) return e;
    }
    return null;
  }

  async request(pathAndQuery, key) {
    const wait = this.last + SPACING - Date.now();
    this.last = Math.max(Date.now(), this.last + SPACING);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const v4 = key.length > 40;            // the long "read access token"; the short one is the v3 key
    const url = `${API}${pathAndQuery}${v4 ? '' : `${pathAndQuery.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`}`;
    try { return await this.fetchJson(url, v4 ? { Authorization: `Bearer ${key}` } : {}); }
    catch { throw Object.assign(new Error('offline'), { retry: true, pause: 30000 }); }
  }

  async api(pathAndQuery) {
    const res = await this.request(pathAndQuery, this.key);
    if (res.status === 401) { this.state = 'bad-key'; throw new Error('TMDB did not accept the key.'); }
    if (res.status === 429 || res.status >= 500) throw Object.assign(new Error('busy'), { retry: true, pause: 2000 });
    if (res.status !== 200) throw new Error(`TMDB answered ${res.status}`);
    return res.body;
  }

  // Checks a key before it is saved.
  async test(key) {
    try { return (await this.request('/genre/movie/list', String(key || '').trim())).status === 200; }
    catch { return false; }
  }

  async refreshLists() {
    if (Date.now() - this.data.listsAt < LISTS_MAX_AGE) return;
    const names = list => Object.fromEntries((list.genres || []).map(g => [g.id, g.name]));
    const ids = list => (list.results || []).map(r => r.id);
    const [gm, gt, tm, tt] = await Promise.all([
      this.api('/genre/movie/list'), this.api('/genre/tv/list'),
      this.api('/trending/movie/week'), this.api('/trending/tv/week'),
    ]);
    this.data.genres = { movie: names(gm), tv: names(gt) };
    this.data.trending = { movie: ids(tm), tv: ids(tt) };
    this.data.listsAt = Date.now();
    this.saveSoon();
  }

  async lookup(kind, name) {
    const terms = searchTerms(name);
    if (!terms.query) return { at: Date.now() };
    const base = `/search/${kind}?include_adult=false&query=${encodeURIComponent(terms.query)}`;
    const yearParam = kind === 'movie' ? 'year' : 'first_air_date_year';
    let body = await this.api(terms.year ? `${base}&${yearParam}=${terms.year}` : base);
    let best = pickResult(body.results, terms);
    if (!best && terms.year) best = pickResult((await this.api(base)).results, terms);
    return best ? record(best) : { at: Date.now() };
  }

  pump() {
    if (this.state !== 'ready') return;
    if (!this.listsJob && Date.now() - (this.listsTried || 0) > 10 * 60000) {
      this.listsTried = Date.now();
      this.listsJob = this.refreshLists().catch(() => {}).finally(() => { this.listsJob = null; });
    }
    while (this.running < CONCURRENCY) {
      const entry = this.next();
      if (!entry) break;
      const [kind, name, k] = entry;
      this.running++;
      this.inFlight.add(k);
      this.lookup(kind, name)
        .then(r => { this.data.titles[k] = r; this.queued.delete(k); this.changed.add(k); this.flushSoon(); this.saveSoon(); })
        .catch(e => {
          if (e.retry) { this.back.push(entry); this.last = Math.max(this.last, Date.now() + e.pause); }
          else this.queued.delete(k);
          if (this.state === 'bad-key') this.resetQueue();
        })
        .finally(() => { this.running--; this.inFlight.delete(k); this.pump(); if (!this.pending()) this.save(); });
    }
  }

  flushSoon() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const keys = this.changed; this.changed = new Set();
      for (const fn of this.listeners) fn(keys);
    }, 400);
  }

  poster(r, size = 'w342') { return r && r.p ? IMAGES + size + r.p : ''; }
  backdrop(r, size = 'w1280') { return r && r.b ? IMAGES + size + r.b : ''; }
  still(r, size = 'w780') { return r && r.s ? IMAGES + size + r.s : ''; }
  genreNames(kind, r) {
    const names = this.data.genres[kind === 'movie' ? 'movie' : 'tv'] || {};
    return [...new Set((r && r.g || []).map(id => names[id]).filter(Boolean))];
  }
}

module.exports = { MetaStore, searchTerms, pickResult };
