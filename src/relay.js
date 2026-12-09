// A small local relay between the built-in player and the provider, used for movies and episodes.
//
// Every seek makes the player open a new connection. Many providers allow one connection per
// account and take a few seconds to notice a closed one, so they turn that new connection away
// (often with 403), and the player gave up on the whole stream. The relay instead waits and asks
// again for a while, and when a connection drops part way it carries on from the byte it reached.
// The player only sees an answer that is slow to come, and shows its loading spinner meanwhile.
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

function createRelay({ resolve, userAgent, lookup, onState = () => {}, patience = 30000, idle = 20000, firstByte = 15000 }) {
  const secret = crypto.randomBytes(16).toString('hex');
  let port = 0;
  const waiting = new Set();                     // requests waiting to ask the provider again
  let why = '';
  const report = () => onState({ waiting: waiting.size > 0, why: waiting.size ? why : '' });

  // GET a link, following redirects. Calls back once with (error) or (null, response, request).
  function get(url, headers, cb, hops = 5) {
    let u;
    try { u = new URL(url); } catch { return cb(new Error('bad link')); }
    const client = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!client) return cb(new Error('unsupported link'));
    let done = false;
    const once = (...a) => { if (!done) { done = true; cb(...a); } };
    const req = client.get(u, { headers, agent: false, ...(lookup ? { lookup } : {}) }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
        res.resume();
        req.destroy();
        return get(new URL(res.headers.location, u).href, headers, once, hops - 1);
      }
      req.setTimeout(0);
      once(null, res, req);
    });
    req.setTimeout(firstByte, () => req.destroy(new Error('timed out')));
    req.on('error', e => once(e));
  }

  const files = new Map();                       // key -> path of a file on this PC
  // Requests being served, per title. A player that jumps ahead (VLC does this) asks for the new
  // spot before letting go of the old connection; a provider that allows one connection turns the
  // new one away while the old one is open, so then the older requests give way.
  const active = new Map();                      // id -> Set of { n, res }
  let seq = 0;

  function handle(req, res) {
    const parts = req.url.split('?')[0].split('/');   // '', secret, id, name  or  '', secret, 'f', key, name
    if (parts[1] === secret && parts[2] === 'f' && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = files.get(decodeURIComponent(parts[3] || ''));
      if (!file) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, file);
    }
    let url = null, id = '';
    try {
      id = decodeURIComponent(parts[2] || '');
      url = parts[1] === secret && req.method === 'GET' ? resolve(id) : null;
    } catch { /* bad id */ }
    if (!url) { res.writeHead(404); return res.end(); }
    const me = { n: ++seq, res };
    let mine = active.get(id);
    if (!mine) active.set(id, mine = new Set());
    mine.add(me);
    const yieldOlder = () => { for (const o of mine) if (o.n < me.n) o.res.destroy(); };

    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const from = m ? +m[1] : 0, to = m && m[2] ? +m[2] : null;
    let sent = 0, total = null, started = false, ranged = false, closed = false;
    let current = null, timer = null, tries = 0, giveUpAt = 0;

    const stopWaiting = () => { if (waiting.delete(res)) report(); };
    const drop = () => { if (current) { current.destroy(); current = null; } };
    res.on('close', () => {
      closed = true;
      clearTimeout(timer);
      stopWaiting();
      drop();
      mine.delete(me);
      if (!mine.size && active.get(id) === mine) active.delete(id);
    });

    // Something went wrong: ask again after a pause, or give up once patience runs out.
    function retry(status, reason) {
      if (closed) return;
      drop();
      clearTimeout(timer);
      if (!giveUpAt) giveUpAt = Date.now() + patience;
      // Part way through, carry on only where the provider understood the byte range.
      const canResume = !started || (ranged && total !== null);
      if (!canResume || Date.now() >= giveUpAt) {
        stopWaiting();
        if (!started) { res.writeHead(status || 502); res.end(); } else res.destroy();
        return;
      }
      why = reason;
      if (!waiting.has(res)) { waiting.add(res); report(); }
      const delay = Math.min(tries < DELAYS.length ? DELAYS[tries] : 5000, Math.max(0, giveUpAt - Date.now()));
      tries++;
      // While the player is not reading (its buffer is full), wait for it before reconnecting.
      timer = setTimeout(() => (res.writableNeedDrain ? res.once('drain', ask) : ask()), delay);
    }

    function ask() {
      if (closed) return;
      const at = from + sent;
      const headers = { 'User-Agent': userAgent(), Accept: '*/*' };
      if (m || sent) headers.Range = `bytes=${at}-${to === null ? '' : to}`;
      get(url, headers, (err, up, request) => {
        if (closed) { if (request) request.destroy(); return; }
        if (err) return retry(0, 'no answer');
        current = request;
        const status = up.statusCode;
        if (status !== 200 && status !== 206) {
          up.resume();
          if (BUSY.has(status)) { yieldOlder(); return retry(status, `it answered ${status}`); }
          drop();
          if (!started) { res.writeHead(status); res.end(); } else res.destroy();
          return;
        }
        if (started) {
          // Carrying on: the provider must send the bytes from where we stopped.
          const cr = /^bytes (\d+)-/.exec(up.headers['content-range'] || '');
          if (status !== 206 || !cr || +cr[1] !== at) { up.resume(); return retry(0, 'it would not carry on'); }
        } else {
          started = true;
          ranged = status === 206;
          const len = up.headers['content-length'] != null ? Number(up.headers['content-length']) : NaN;
          total = Number.isFinite(len) ? len : null;
          const out = { 'Content-Type': up.headers['content-type'] || 'application/octet-stream', 'Cache-Control': 'no-store' };
          if (total !== null) out['Content-Length'] = total;
          if (ranged && up.headers['content-range']) out['Content-Range'] = up.headers['content-range'];
          if (ranged || /bytes/i.test(up.headers['accept-ranges'] || '')) out['Accept-Ranges'] = 'bytes';
          res.writeHead(status, out);
        }
        giveUpAt = 0;
        tries = 0;
        stopWaiting();

        // Silence while the player wants more means the connection is stuck: drop it and carry on.
        let ended = false, stuck = null;
        const watch = () => { clearTimeout(stuck); stuck = setTimeout(() => request.destroy(), idle); };
        const lost = () => { clearTimeout(stuck); if (!ended && current === request) retry(0, 'the connection dropped'); };
        watch();
        up.on('data', chunk => {
          if (closed) return;
          sent += chunk.length;
          watch();
          if (!res.write(chunk)) {
            clearTimeout(stuck);
            up.pause();
            res.once('drain', () => { if (current === request) { watch(); up.resume(); } });
          }
        });
        up.on('end', () => {
          ended = true;
          clearTimeout(stuck);
          if (closed || current !== request) return;
          current = null;
          if (total !== null && sent < total) { ended = false; return retry(0, 'the connection dropped'); }
          res.end();
        });
        up.on('error', () => {});
        up.on('close', lost);
      });
    }
    ask();
  }

  const server = http.createServer(handle);
  return {
    start: () => new Promise((ok, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => { port = server.address().port; ok(); });
    }),
    // The address the player opens for an item. Keeps the link's file ending, which helps the player.
    url(id, link) {
      if (!port) return null;
      const ending = (/\.([a-z0-9]{2,4})$/i.exec(String(link).split('?')[0]) || [])[1];
      return `http://127.0.0.1:${port}/${secret}/${encodeURIComponent(id)}/video${ending ? '.' + ending.toLowerCase() : ''}`;
    },
    // The address of a file on this PC (a download, a saved poster). Only files handed in here are served.
    fileUrl(file) {
      if (!port || !file) return null;
      const key = crypto.createHash('sha1').update(secret + file).digest('hex').slice(0, 20);
      files.set(key, file);
      return `http://127.0.0.1:${port}/${secret}/f/${key}/file${path.extname(file).toLowerCase()}`;
    },
    close: () => server.close(),
  };
}

module.exports = { createRelay };
