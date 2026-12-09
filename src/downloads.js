// Downloads movies and episodes for watching offline, one at a time.
//
// Many providers allow one connection per account, so only one download runs at a time and it
// steps aside while something plays from the provider (hold), carrying on afterwards. A download
// that stops part way (closed app, lost connection, busy provider) carries on from where it got to.
// Single files are fetched with byte ranges; HLS titles are fetched part by part and joined into
// one .ts (or .mp4) file.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const BUSY = new Set([401, 403, 408, 423, 425, 429, 456, 458, 500, 502, 503, 504, 509, 520, 521, 522, 523, 524]);
const WAITS = [2, 5, 10, 20, 30, 60];       // seconds between tries, then every minute
const MAX_TRIES = 30;                       // about 25 minutes of a provider saying no
const STALL_MS = 30000;
const SPARE = 300 * 1024 * 1024;            // keep this much of the drive free
const EXT_BY_TYPE = { 'video/mp4': '.mp4', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'video/mp2t': '.ts',
  'video/quicktime': '.mov', 'video/x-msvideo': '.avi', 'video/avi': '.avi', 'video/x-m4v': '.m4v' };
const VIDEO_EXT = /\.(mp4|mkv|m4v|mov|avi|webm|ts|wmv|flv|mpg|mpeg)$/i;

// A name Windows accepts for a file or folder.
function safeName(s) {
  let n = String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (!n) n = 'Untitled';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n += '_';
  return n.slice(0, 120).trim();
}

// Where a title goes inside the downloads folder, without the file ending.
function plannedPath(info) {
  if (info.kind === 'series') {
    const show = safeName(info.show);
    const code = `S${String(info.season || 0).padStart(2, '0')}E${String(info.episode || 0).padStart(2, '0')}`;
    return path.join('Shows', show, `Season ${info.season || 0}`, safeName(`${info.show} ${code}`));
  }
  return path.join('Movies', safeName(info.year && !/\((19|20)\d\d\)\s*$/.test(info.name) ? `${info.name} (${info.year})` : info.name));
}

function extOfUrl(url) {
  const m = /\.([a-z0-9]{2,4})$/i.exec(String(url).split(/[?#]/)[0]);
  return m && VIDEO_EXT.test('.' + m[1]) ? '.' + m[1].toLowerCase() : '';
}
const isHlsUrl = url => /\.m3u8$/i.test(String(url).split(/[?#]/)[0]);

// ---------- HLS playlists ----------
function attrs(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(line))) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  return out;
}

// -> { variants: [{ uri, bandwidth }] } or { segments: [{ uri, key, seq }], map, ended }
function parseHls(text, base) {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines[0] || !lines[0].startsWith('#EXTM3U')) throw new Error('not an HLS playlist');
  const abs = u => new URL(u, base).href;
  if (lines.some(l => l.startsWith('#EXT-X-STREAM-INF'))) {
    const variants = [];
    for (let n = 0; n < lines.length; n++) {
      if (!lines[n].startsWith('#EXT-X-STREAM-INF')) continue;
      const a = attrs(lines[n].slice(lines[n].indexOf(':') + 1));
      const uri = lines.slice(n + 1).find(l => !l.startsWith('#'));
      if (uri) variants.push({ uri: abs(uri), bandwidth: +a.BANDWIDTH || 0 });
    }
    return { variants: variants.sort((a, b) => b.bandwidth - a.bandwidth) };
  }
  const segments = [];
  let key = null, map = null, seq = 0, ended = false;
  for (const l of lines) {
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.split(':')[1], 10) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = attrs(l.slice(11));
      key = a.METHOD === 'NONE' ? null : { method: a.METHOD, uri: a.URI ? abs(a.URI) : '', iv: a.IV || '' };
    } else if (l.startsWith('#EXT-X-MAP:')) map = abs(attrs(l.slice(11)).URI);
    else if (l.startsWith('#EXT-X-ENDLIST')) ended = true;
    else if (!l.startsWith('#')) segments.push({ uri: abs(l), key, seq: seq++ });
  }
  return { segments, map, ended };
}

function ivFor(seg) {
  if (seg.key.iv) return Buffer.from(seg.key.iv.replace(/^0x/i, '').padStart(32, '0'), 'hex');
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(seg.seq >>> 0, 12);
  return iv;
}

// ---------- the queue ----------
function createDownloads({ stateFile, folder, userAgent, lookup, info, onChange = () => {} }) {
  let jobs = [];
  try { jobs = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* none yet */ }
  if (!Array.isArray(jobs)) jobs = [];
  for (const j of jobs) if (j.state === 'running') j.state = 'queued';
  let active = null;            // { job, abort() }
  let held = false;             // something is playing from the provider
  let speed = 0, samples = [];
  let changeTimer = null, saveTimer = null;

  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile + '.tmp', JSON.stringify(jobs));
      fs.renameSync(stateFile + '.tmp', stateFile);
    } catch { /* tried again on the next change */ }
  };
  const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(save, 3000); };
  const changed = (now = false) => {
    if (now) { save(); clearTimeout(changeTimer); changeTimer = null; return onChange(); }
    saveSoon();
    if (!changeTimer) changeTimer = setTimeout(() => { changeTimer = null; onChange(); }, 500);
  };

  const find = id => jobs.find(j => j.id === id);
  const partOf = j => j.base + '.part';

  function freeSpace(dir) {
    try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; }
  }

  // GET with redirects. Resolves { res, url } (url: where it ended up) or rejects.
  function get(url, headers, signal, hops = 5) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(url); } catch { return reject(new Error('bad link')); }
      const client = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
      if (!client) return reject(new Error('unsupported link'));
      const req = client.get(u, { headers: { 'User-Agent': userAgent(), Accept: '*/*', ...headers }, agent: false, ...(lookup ? { lookup } : {}) }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
          res.resume();
          req.destroy();
          return resolve(get(new URL(res.headers.location, u).href, headers, signal, hops - 1));
        }
        req.setTimeout(0);
        resolve({ res, url: u.href, req });
      });
      req.setTimeout(20000, () => req.destroy(new Error('no answer')));
      req.on('error', reject);
      if (signal) signal.addEventListener('abort', () => req.destroy(new Error('stopped')), { once: true });
    });
  }

  async function getBuffer(url, signal) {
    const { res } = await get(url, {}, signal);
    if (res.statusCode !== 200) { res.resume(); const e = new Error(`it answered ${res.statusCode}`); e.status = res.statusCode; throw e; }
    const chunks = [];
    let timer;
    const stuck = () => { clearTimeout(timer); timer = setTimeout(() => res.destroy(new Error('the connection went quiet')), STALL_MS); };
    stuck();
    try {
      for await (const c of res) { chunks.push(c); count(c.length); stuck(); }
    } finally { clearTimeout(timer); }
    return { body: Buffer.concat(chunks), type: res.headers['content-type'] || '' };
  }

  function count(n) {
    const now = Date.now();
    samples.push([now, n]);
    while (samples.length && now - samples[0][0] > 5000) samples.shift();
    const span = samples.length > 1 ? Math.max(1000, now - samples[0][0]) : 5000;
    speed = samples.reduce((s, x) => s + x[1], 0) / (span / 1000);
  }

  // One try at a single-file download, from the bytes already saved.
  async function fetchFile(job, url, signal) {
    const part = partOf(job);
    let have = 0;
    try { have = fs.statSync(part).size; } catch { /* nothing yet */ }
    const { res } = await get(url, have ? { Range: `bytes=${have}-` } : {}, signal);
    const status = res.statusCode;
    if (status === 416 && job.total && have >= job.total) { res.resume(); return; }
    if (status !== 200 && status !== 206) { res.resume(); const e = new Error(`it answered ${status}`); e.status = status; throw e; }
    if (status === 200 && have) { have = 0; fs.truncateSync(part, 0); }      // the provider started again from the top
    const len = Number(res.headers['content-length']);
    if (Number.isFinite(len)) job.total = have + len;
    if (!job.ext) job.ext = EXT_BY_TYPE[String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase()] || '.mp4';
    if (job.total && job.total - have > freeSpace(path.dirname(part)) - SPARE) {
      res.resume();
      throw Object.assign(new Error('There is not enough free space on the drive.'), { final: true });
    }
    job.bytes = have;
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    let timer;
    const stuck = () => { clearTimeout(timer); timer = setTimeout(() => res.destroy(new Error('the connection went quiet')), STALL_MS); };
    stuck();
    try {
      for await (const chunk of res) {
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
        job.bytes += chunk.length;
        job.tries = 0;
        count(chunk.length);
        stuck();
        changed();
      }
    } finally {
      clearTimeout(timer);
      await new Promise(r => out.end(r));
    }
    if (job.total && job.bytes < job.total) throw new Error('the connection dropped');
  }

  // HLS: every part in order, appended to one file. job.seg counts the parts saved so far.
  async function fetchHls(job, url, signal) {
    let list = parseHls((await getBuffer(url, signal)).body.toString('utf8'), url);
    if (list.variants) {
      if (!list.variants.length) throw Object.assign(new Error('That playlist has no video in it.'), { final: true });
      const best = list.variants[0].uri;
      list = parseHls((await getBuffer(best, signal)).body.toString('utf8'), best);
    }
    if (!list.ended) throw Object.assign(new Error('This is a live stream, so it cannot be downloaded.'), { final: true });
    if (list.segments.some(s => s.key && s.key.method !== 'AES-128')) throw Object.assign(new Error('This title is copy-protected, so it cannot be downloaded.'), { final: true });
    job.ext = job.ext || (list.map ? '.mp4' : '.ts');
    job.segs = list.segments.length;
    const part = partOf(job);
    // Start again from the last whole part saved.
    if (!job.seg) { job.seg = 0; job.bytes = 0; job.mapDone = false; fs.writeFileSync(part, ''); }
    else fs.truncateSync(part, job.bytes);
    const keys = new Map();
    if (list.map && job.seg === 0 && !job.mapDone) {
      const init = (await getBuffer(list.map, signal)).body;
      fs.appendFileSync(part, init);
      job.bytes += init.length;
      job.mapDone = true;
    }
    for (let n = job.seg; n < list.segments.length; n++) {
      const seg = list.segments[n];
      let data = (await getBuffer(seg.uri, signal)).body;
      if (seg.key) {
        if (!keys.has(seg.key.uri)) keys.set(seg.key.uri, (await getBuffer(seg.key.uri, signal)).body);
        const d = crypto.createDecipheriv('aes-128-cbc', keys.get(seg.key.uri), ivFor(seg));
        data = Buffer.concat([d.update(data), d.final()]);
      }
      fs.appendFileSync(part, data);
      job.bytes += data.length;
      job.seg = n + 1;
      job.total = Math.round(job.bytes / job.seg * job.segs);
      job.tries = 0;
      changed();
      if (job.bytes > 0 && n === 2 && job.total - job.bytes > freeSpace(path.dirname(part)) - SPARE) {
        throw Object.assign(new Error('There is not enough free space on the drive.'), { final: true });
      }
    }
    job.total = job.bytes;
  }

  function finish(job) {
    let final = job.base + (job.ext || '.mp4');
    for (let n = 2; fs.existsSync(final); n++) final = `${job.base} (${n})${job.ext || '.mp4'}`;
    fs.renameSync(partOf(job), final);
    Object.assign(job, { state: 'done', file: final, doneAt: Date.now(), error: '', tries: 0, waiting: '' });
    delete job.seg; delete job.mapDone;
  }

  async function runJob(job) {
    const ctrl = new AbortController();
    active = { job, abort: () => ctrl.abort() };
    job.state = 'running';
    job.waiting = '';
    samples = []; speed = 0;
    changed(true);
    try {
      const url = info(job.id) && info(job.id).url;
      if (!url) throw Object.assign(new Error('This title is no longer in your playlist.'), { final: true });
      fs.mkdirSync(path.dirname(job.base), { recursive: true });
      if (job.hls === undefined) job.hls = isHlsUrl(url);
      if (!job.ext && !job.hls) job.ext = extOfUrl(url);
      if (job.hls) await fetchHls(job, url, ctrl.signal); else await fetchFile(job, url, ctrl.signal);
      finish(job);
    } catch (e) {
      if (ctrl.signal.aborted) {
        // Paused, cancelled, or stepping aside for the player: the caller already set the state.
      } else if (e.final) {
        Object.assign(job, { state: 'failed', error: e.message });
      } else {
        job.tries = (job.tries || 0) + 1;
        if (job.tries >= MAX_TRIES) Object.assign(job, { state: 'failed', error: `Your provider kept saying no (${e.message}).` });
        else {
          job.state = 'queued';
          job.waiting = BUSY.has(e.status) ? `Your provider is busy (${e.message}). Trying again shortly.` : `Connection trouble (${e.message}). Trying again shortly.`;
          job.retryAt = Date.now() + WAITS[Math.min(job.tries - 1, WAITS.length - 1)] * 1000;
        }
      }
    } finally {
      active = null;
      speed = 0;
      // Cancelled while running: the file could only go once it was closed.
      if (job.state === 'removed') fs.rm(partOf(job), { force: true }, () => {});
      changed(true);
      setImmediate(pump);
    }
  }

  let wakeTimer = null;
  function pump() {
    clearTimeout(wakeTimer);
    if (active || held) return;
    const now = Date.now();
    const next = jobs.find(j => j.state === 'queued' && !(j.retryAt > now));
    if (next) return void runJob(next);
    const later = jobs.filter(j => j.state === 'queued' && j.retryAt > now).map(j => j.retryAt);
    if (later.length) wakeTimer = setTimeout(pump, Math.min(...later) - now + 50);
  }

  function stopActive(state, waiting = '') {
    if (!active) return;
    const j = active.job;
    j.state = state;
    j.waiting = waiting;
    active.abort();
  }

  return {
    list() {
      return jobs.map(j => {
        const left = j.state === 'running' && speed > 0 && j.total ? Math.max(0, (j.total - j.bytes) / speed) : null;
        return {
          id: j.id, kind: j.kind, name: j.name, show: j.show || '', showId: j.showId || '', season: j.season || 0, episode: j.episode || 0, year: j.year || null,
          poster: j.poster || '', state: j.state, bytes: j.bytes || 0, total: j.total || 0, error: j.error || '', waiting: j.waiting || '',
          held: held && j.state === 'queued', speed: j.state === 'running' ? speed : 0, left, addedAt: j.addedAt, doneAt: j.doneAt || 0,
          file: j.state === 'done' ? j.file : '',
        };
      });
    },
    // Adds titles to the queue. infos: [{ id, kind, name, show, showId, season, episode, year, poster }]
    add(infos) {
      const dir = folder();
      let added = 0;
      for (const i of infos) {
        const old = find(i.id);
        if (old && old.state !== 'failed') continue;
        if (old) jobs.splice(jobs.indexOf(old), 1);
        let base = path.join(dir, plannedPath(i));
        // Two titles with the same name: keep them apart.
        if (jobs.some(j => j.base === base)) base += ' ' + crypto.createHash('sha1').update(i.id).digest('hex').slice(0, 6);
        jobs.push({ ...i, base, state: 'queued', bytes: 0, total: 0, addedAt: Date.now() });
        added++;
      }
      changed(true);
      pump();
      return added;
    },
    pause(id) {
      const j = find(id);
      if (!j) return;
      if (active && active.job === j) stopActive('paused'); else if (j.state === 'queued') j.state = 'paused';
      changed(true);
    },
    resume(id) {
      const j = find(id);
      if (j && (j.state === 'paused' || j.state === 'failed')) Object.assign(j, { state: 'queued', error: '', tries: 0, retryAt: 0, waiting: '' });
      changed(true);
      pump();
    },
    // Cancel a download or delete a finished one: the file goes too.
    remove(id) {
      const j = find(id);
      if (!j) return;
      const running = active && active.job === j;
      jobs.splice(jobs.indexOf(j), 1);
      if (running) stopActive('removed');
      else for (const f of [partOf(j), j.state === 'done' && j.file].filter(Boolean)) fs.rm(f, { force: true }, () => {});
      changed(true);
      pump();
    },
    // Something started or stopped playing from the provider.
    hold(on) {
      if (held === !!on) return;
      held = !!on;
      if (held && active) stopActive('queued');
      changed(true);
      if (!held) pump();
    },
    // The file of a finished download, if it is still there.
    fileOf(id) {
      const j = find(id);
      return j && j.state === 'done' && j.file && fs.existsSync(j.file) ? j.file : '';
    },
    stateOf(id) { const j = find(id); return j ? { state: j.state, bytes: j.bytes || 0, total: j.total || 0 } : null; },
    record: id => find(id) || null,
    flush: save,
    start: pump,
  };
}

module.exports = { createDownloads, parseHls, safeName, plannedPath, extOfUrl };
