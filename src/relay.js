// A small local relay between the built-in player and the provider, used for movies and episodes.
//
// Every seek makes the player open a new connection. Many providers allow one connection per
// account and take a few seconds to notice a closed one, so they turn that new connection away
// (often with 403), and the player gave up on the whole stream. The relay instead waits and asks
// again for a while, and when a connection drops part way it carries on from the byte it reached.
// The player only sees an answer that is slow to come, and shows its loading spinner meanwhile.
//
// VLC gets relay addresses too (with a v/ segment): it opens a new range before it closes the old
// one, so the relay closes the older request when the provider says busy, and waits up to two
// minutes instead of 30 seconds. Some links turn out to be HLS playlists: the relay rewrites the
// playlist so every part also comes through it, resolved against the address the playlist came
// from after redirects. A short history of what the provider answered (no links) can be copied
// from Settings as a playback report.
//
// Only links of the library's own movies and episodes are served, at an address with a random
// secret, on 127.0.0.1 only.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.ts': 'video/mp2t',
  '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// Downloaded files and saved posters, with byte ranges so the player can seek.
function sendFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end(); }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let from = 0, to = st.size - 1, status = 200;
    if (m && (m[1] || m[2])) {
      if (m[1]) { from = +m[1]; if (m[2]) to = Math.min(+m[2], st.size - 1); } else from = Math.max(0, st.size - +m[2]);
      if (from > to || from >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      status = 206;
    }
    const headers = { 'Content-Type': type, 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    if (status === 206) headers['Content-Range'] = `bytes ${from}-${to}/${st.size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || !st.size) return res.end();
    fs.createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
  });
}

// Answers that usually mean "busy" or "too many connections" rather than "no such film".
const BUSY = new Set([401, 403, 408, 423, 425, 429, 456, 458, 500, 502, 503, 504, 509, 520, 521, 522, 523, 524]);
const DELAYS = [400, 800, 1500, 2500, 4000];   // then every 5 s until patience runs out
const VLC_PATIENCE = 120000;                   // VLC waits quietly, so it can wait longer for a busy provider
const MAX_PLAYLIST = 8 * 1024 * 1024;

// HLS: every link in a playlist (parts, other playlists, keys) is turned into one of ours with
// toLocal(absolute link). Relative links are resolved against the playlist's own address (after
// redirects), which the player can't know when it only sees the relay.
function rewritePlaylist(text, base, toLocal) {
  let parts = 0, relative = 0;
  const local = u => {
    let abs;
    try { abs = new URL(u, base).href; } catch { return u; }
    if (!/^https?:/i.test(abs)) return u;
    if (!/^[a-z][\w+.-]*:/i.test(u)) relative++;
    parts++;
    return toLocal(abs);
  };
  const out = text.split(/\r?\n/).map(line => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_all, u) => `URI="${local(u)}"`);
    return local(t);
  }).join('\n');
  return { text: out, parts, relative };
}

const mb = n => `${(n / 1048576).toFixed(1)} MB`;
const endingOf = link => ((/\.([a-z0-9]{2,4})$/i.exec(String(link).split('?')[0]) || [])[1] || '').toLowerCase();

function createRelay({ resolve, userAgent, lookup, onState = () => {}, patience = 30000, idle = 20000, firstByte = 15000, vlcPatience = VLC_PATIENCE }) {
  const secret = crypto.randomBytes(16).toString('hex');
  let port = 0;
  const waiting = new Map();                     // requests waiting to ask the provider again -> 'player' | 'vlc'
  let why = '';
  const tellState = () => onState({ waiting: waiting.size > 0, why: waiting.size ? why : '', vlc: [...waiting.values()].includes('vlc') });

  // A short history for "Copy playback report": status codes, timings and sizes only, no links.
  const events = [];
  const born = Date.now();
  const log = text => {
    const t = new Date();
    events.push(`${t.toTimeString().slice(0, 8)} +${((Date.now() - born) / 1000).toFixed(1)}s ${text}`);
    if (events.length > 400) events.shift();
  };

  // GET a link, following redirects. Calls back once with (error) or (null, response, request,
  // { url: the final address, hops: redirects followed }).
  function get(url, headers, cb, hops = 0) {
    let u;
    try { u = new URL(url); } catch { return cb(new Error('bad link')); }
    const client = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!client) return cb(new Error('unsupported link'));
    let done = false;
    const once = (...a) => { if (!done) { done = true; cb(...a); } };
    const req = client.get(u, { headers, agent: false, ...(lookup ? { lookup } : {}) }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
        res.resume();
        req.destroy();
        return get(new URL(res.headers.location, u).href, headers, once, hops + 1);
      }
      req.setTimeout(0);
      once(null, res, req, { url: u.href, hops });
    });
    req.setTimeout(firstByte, () => req.destroy(new Error('timed out')));
    req.on('error', e => once(e));
  }

  const files = new Map();                       // key -> path of a file on this PC
  // Links found in HLS playlists this relay served, per title: only those are fetched for parts.
  const subs = new Map();                        // id -> { list: [link], index: Map(link -> n) }
  // Requests being served, per title. A player that jumps ahead (VLC does this) asks for the new
  // spot before letting go of the old connection; a provider that allows one connection turns the
  // new one away while the old one is open, so then the older requests give way.
  const active = new Map();                      // id -> Set of { n, res }
  let seq = 0;

  function subPath(id, mode, link) {
    let s = subs.get(id);
    if (!s) subs.set(id, s = { list: [], index: new Map() });
    let n = s.index.get(link);
    if (n === undefined) { n = s.list.push(link) - 1; s.index.set(link, n); }
    const ending = endingOf(link);
    return `http://127.0.0.1:${port}/${secret}/${encodeURIComponent(id)}/${mode === 'vlc' ? 'v/' : ''}s${n}/part${ending ? '.' + ending : ''}`;
  }

  // Waits for the first bytes of a response (or its end), then leaves it paused.
  function peek(up, wait, cb) {
    let done = false;
    const timer = setTimeout(() => finish(null, 'silent'), wait);
    function finish(chunk, how) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      up.removeListener('data', onData);
      up.removeListener('end', onEnd);
      up.removeListener('close', onClose);
      up.pause();
      cb(chunk, how);
    }
    const onData = c => finish(c, 'data');
    const onEnd = () => finish(null, 'end');
    const onClose = () => finish(null, 'closed');
    up.on('data', onData);
    up.once('end', onEnd);
    up.once('close', onClose);
  }

  function handle(req, res) {
    const parts = req.url.split('?')[0].split('/');
    // '', secret, 'f', key, name                 a file on this PC
    // '', secret, id, [v,] name                  a movie or episode (v: for VLC)
    // '', secret, id, [v,] s<n>, name            a part of its HLS playlist
    if (parts[1] === secret && parts[2] === 'f' && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = files.get(decodeURIComponent(parts[3] || ''));
      if (!file) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, file);
    }
    let url = null, id = '', sub = null;
    const mode = parts[3] === 'v' ? 'vlc' : 'player';
    const rest = parts.slice(mode === 'vlc' ? 4 : 3);
    try {
      id = decodeURIComponent(parts[2] || '');
      if (parts[1] === secret && req.method === 'GET') {
        const s = rest.length >= 2 && /^s\d+$/.exec(rest[0]);
        if (s) { sub = +rest[0].slice(1); const known = subs.get(id); url = known ? known.list[sub] || null : null; }
        else url = resolve(id);
      }
    } catch { /* bad id */ }
    if (!url) { res.writeHead(404); return res.end(); }
    const me = { n: ++seq, res };
    let mine = active.get(id);
    if (!mine) active.set(id, mine = new Set());
    mine.add(me);
    const tag = `#${me.n}`;
    const yieldOlder = () => {
      for (const o of mine) if (o.n < me.n) { log(`${tag} closes #${o.n} to free the connection`); o.res.destroy(); }
    };

    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const from = m ? +m[1] : 0, to = m && m[2] ? +m[2] : null;
    const wait = mode === 'vlc' ? vlcPatience : patience;
    let sent = 0, total = null, started = false, ranged = false, closed = false, finished = false;
    let current = null, timer = null, tries = 0, giveUpAt = 0, askedAt = 0;
    log(`${tag} ${mode} asks for ${sub === null ? 'the video' : 'part ' + sub}${m ? ` from ${mb(from)}` : ''} (link ending: ${endingOf(url) || 'none'})`);

    const stopWaiting = () => { if (waiting.delete(res)) tellState(); };
    const drop = () => { if (current) { current.destroy(); current = null; } };
    res.on('close', () => {
      closed = true;
      clearTimeout(timer);
      stopWaiting();
      drop();
      mine.delete(me);
      if (!mine.size && active.get(id) === mine) active.delete(id);
      if (!finished) log(`${tag} ${mode} let go after ${mb(sent)}`);
    });

    // Something went wrong: ask again after a pause, or give up once patience runs out.
    function retry(status, reason) {
      if (closed) return;
      drop();
      clearTimeout(timer);
      if (!giveUpAt) giveUpAt = Date.now() + wait;
      // Part way through, carry on only where the provider understood the byte range.
      const canResume = !started || (ranged && total !== null);
      if (!canResume || Date.now() >= giveUpAt) {
        log(`${tag} gave up (${reason})${tries ? ` after ${tries} tries` : ''}`);
        stopWaiting();
        if (!started) { res.writeHead(status || 502); res.end(); } else res.destroy();
        return;
      }
      why = reason;
      if (!waiting.has(res)) { waiting.set(res, mode); tellState(); }
      const delay = Math.min(tries < DELAYS.length ? DELAYS[tries] : 5000, Math.max(0, giveUpAt - Date.now()));
      tries++;
      log(`${tag} ${reason}; asks again in ${(delay / 1000).toFixed(1)}s`);
      // While the player is not reading (its buffer is full), wait for it before reconnecting.
      timer = setTimeout(() => (res.writableNeedDrain ? res.once('drain', ask) : ask()), delay);
    }

    function ask() {
      if (closed) return;
      const at = from + sent;
      const headers = { 'User-Agent': userAgent(), Accept: '*/*' };
      if (m || sent) headers.Range = `bytes=${at}-${to === null ? '' : to}`;
      askedAt = Date.now();
      get(url, headers, (err, up, request, where) => {
        if (closed) { if (request) request.destroy(); return; }
        if (err) return retry(0, 'no answer');
        current = request;
        const status = up.statusCode;
        const len = up.headers['content-length'] != null ? Number(up.headers['content-length']) : NaN;
        log(`${tag} answer ${status} in ${((Date.now() - askedAt) / 1000).toFixed(1)}s${where.hops ? `, after ${where.hops} redirect${where.hops > 1 ? 's' : ''}` : ''}` +
          `${up.headers['content-type'] ? ', ' + String(up.headers['content-type']).split(';')[0] : ''}${Number.isFinite(len) ? ', ' + mb(len) : ''}`);
        if (status !== 200 && status !== 206) {
          up.resume();
          if (BUSY.has(status)) { yieldOlder(); return retry(status, `it answered ${status}`); }
          drop();
          log(`${tag} not a busy answer: passed on`);
          if (!started) { res.writeHead(status); res.end(); } else res.destroy();
          return;
        }
        if (started) {
          // Carrying on: the provider must send the bytes from where we stopped.
          const cr = /^bytes (\d+)-/.exec(up.headers['content-range'] || '');
          if (status !== 206 || !cr || +cr[1] !== at) { up.resume(); return retry(0, 'it would not carry on'); }
          return pipe(up, request, null);
        }
        // Look at the first bytes before answering: an HLS playlist is rewritten so that its
        // parts come through the relay too.
        peek(up, idle, (first, how) => {
          if (closed || current !== request) return;
          if (how === 'silent' || how === 'closed') return retry(0, 'the connection dropped');
          const type = String(up.headers['content-type'] || '');
          const head = first ? first.subarray(0, 64).toString('latin1').replace(/^﻿/, '').trimStart() : '';
          if (head.startsWith('#EXTM3U') || (!first && /mpegurl/i.test(type))) return playlist(up, request, first, where.url);
          started = true;
          ranged = status === 206;
          total = Number.isFinite(len) ? len : null;
          const out = { 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'no-store' };
          if (total !== null) out['Content-Length'] = total;
          if (ranged && up.headers['content-range']) out['Content-Range'] = up.headers['content-range'];
          if (ranged || /bytes/i.test(up.headers['accept-ranges'] || '')) out['Accept-Ranges'] = 'bytes';
          res.writeHead(status, out);
          if (how === 'end') { finished = true; current = null; log(`${tag} done (empty)`); return res.end(); }
          pipe(up, request, first);
        });
      });
    }

    function playlist(up, request, first, base) {
      const chunks = first ? [first] : [];
      let size = first ? first.length : 0;
      up.on('data', c => { size += c.length; if (size > MAX_PLAYLIST) request.destroy(); else chunks.push(c); });
      up.on('error', () => {});
      up.on('end', () => {
        if (closed || current !== request) return;
        current = null;
        const r = rewritePlaylist(Buffer.concat(chunks).toString('utf8'), base, link => subPath(id, mode, link));
        log(`${tag} HLS playlist: ${r.parts} links${r.parts ? (r.relative ? `, ${r.relative} relative` : ', all full links') : ''}`);
        const body = Buffer.from(r.text, 'utf8');
        finished = true;
        started = true;
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        res.end(body);
      });
      up.on('close', () => { if (!closed && current === request) retry(0, 'the connection dropped'); });
      up.resume();
    }

    function pipe(up, request, first) {
      giveUpAt = 0;
      tries = 0;
      stopWaiting();
      // Silence while the player wants more means the connection is stuck: drop it and carry on.
      let ended = false, stuck = null;
      const watch = () => { clearTimeout(stuck); stuck = setTimeout(() => request.destroy(), idle); };
      const lost = () => {
        clearTimeout(stuck);
        if (!ended && current === request) { log(`${tag} connection dropped at ${mb(from + sent)}`); retry(0, 'the connection dropped'); }
      };
      const write = chunk => {
        sent += chunk.length;
        watch();
        if (!res.write(chunk)) {
          clearTimeout(stuck);
          up.pause();
          res.once('drain', () => { if (current === request) { watch(); up.resume(); } });
        }
      };
      watch();
      if (first) write(first);
      up.on('data', chunk => { if (!closed) write(chunk); });
      up.on('end', () => {
        ended = true;
        clearTimeout(stuck);
        if (closed || current !== request) return;
        current = null;
        if (total !== null && sent < total) { ended = false; log(`${tag} ended early at ${mb(from + sent)}`); return retry(0, 'the connection dropped'); }
        finished = true;
        log(`${tag} done, ${mb(sent)}`);
        res.end();
      });
      up.on('error', () => {});
      up.on('close', lost);
      if (!res.writableNeedDrain) up.resume();
    }
    ask();
  }

  const server = http.createServer(handle);
  return {
    start: () => new Promise((ok, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => { port = server.address().port; ok(); });
    }),
    // The address the player (or VLC: mode 'vlc') opens for an item. Keeps the link's file ending,
    // which helps the player.
    url(id, link, mode = 'player') {
      if (!port) return null;
      const ending = endingOf(link);
      return `http://127.0.0.1:${port}/${secret}/${encodeURIComponent(id)}/${mode === 'vlc' ? 'v/' : ''}video${ending ? '.' + ending : ''}`;
    },
    // The address of a file on this PC (a download, a saved poster). Only files handed in here are served.
    fileUrl(file) {
      if (!port || !file) return null;
      const key = crypto.createHash('sha1').update(secret + file).digest('hex').slice(0, 20);
      files.set(key, file);
      return `http://127.0.0.1:${port}/${secret}/f/${key}/file${path.extname(file).toLowerCase()}`;
    },
    // What happened lately, without links (for "Copy playback report").
    history: () => events.slice(),
    note: log,
    close: () => server.close(),
  };
}

module.exports = { createRelay, rewritePlaylist };
