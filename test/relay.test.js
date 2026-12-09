const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createRelay } = require('../src/relay');

const DATA = Buffer.from(Array.from({ length: 200000 }, (_, n) => n % 251));

// A fake provider. behave(req, n) can answer itself; otherwise it serves DATA with ranges.
async function provider(behave = () => false) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const n = seen.push({ url: req.url, range: req.headers.range || '', ua: req.headers['user-agent'] }) - 1;
    if (behave(req, res, n)) return;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : DATA.length - 1;
    res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes',
      ...(m ? { 'Content-Range': `bytes ${a}-${b}/${DATA.length}` } : {}) });
    res.end(DATA.subarray(a, b + 1));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}

async function setup(behave, options = {}) {
  const p = await provider(behave);
  const states = [];
  const relay = createRelay({ resolve: id => (id === 'film' ? p.base + '/movie/u/p/1.mkv' : null), userAgent: () => 'TestUA',
    onState: s => states.push(s), patience: 3000, idle: 1000, firstByte: 1000, ...options });
  await relay.start();
  return { p, relay, states, done: () => { relay.close(); p.close(); } };
}

function fetchAll(url, range) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: range ? { Range: range } : {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
}

test('passes byte ranges through and keeps the file ending', async () => {
  const t = await setup();
  try {
    const url = t.relay.url('film', 'http://x/movie/u/p/1.MKV?token=1');
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/film\/video\.mkv$/);
    const r = await fetchAll(url, 'bytes=1000-');
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers['content-range'], `bytes 1000-${DATA.length - 1}/${DATA.length}`);
    assert.ok(r.body.equals(DATA.subarray(1000)));
    assert.strictEqual(t.p.seen[0].ua, 'TestUA');
  } finally { t.done(); }
});

test('only serves library items at the secret address', async () => {
  const t = await setup();
  try {
    const url = t.relay.url('film', 'x.mp4');
    assert.strictEqual((await fetchAll(url.replace('/film/', '/other/'))).status, 404);
    assert.strictEqual((await fetchAll(url.replace(/[0-9a-f]{32}/, 'f'.repeat(32)))).status, 404);
    assert.strictEqual(t.p.seen.length, 0);
  } finally { t.done(); }
});

test('asks again while the provider turns the connection away', async () => {
  const t = await setup((req, res, n) => { if (n < 2) { res.writeHead(403); res.end(); return true; } });
  try {
    const r = await fetchAll(t.relay.url('film', 'a.mkv'), 'bytes=5000-');
    assert.strictEqual(r.status, 206);
    assert.ok(r.body.equals(DATA.subarray(5000)));
    assert.strictEqual(t.p.seen.length, 3);
    assert.deepStrictEqual(t.states.map(s => s.waiting), [true, false]);
    assert.strictEqual(t.states[0].why, 'it answered 403');
  } finally { t.done(); }
});

test('carries on from the byte it reached when a connection drops', async () => {
  const t = await setup((req, res, n) => {
    if (n !== 0) return false;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': DATA.length, 'Content-Range': `bytes 0-${DATA.length - 1}/${DATA.length}` });
    res.write(DATA.subarray(0, 70000), () => setTimeout(() => res.socket.destroy(), 50));
    return true;
  });
  try {
    const r = await fetchAll(t.relay.url('film', 'a.mkv'), 'bytes=0-');
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.body.length, DATA.length);
    assert.ok(r.body.equals(DATA));
    assert.strictEqual(t.p.seen[1].range, 'bytes=70000-');
  } finally { t.done(); }
});

test('carries on when a connection goes silent', async () => {
  const t = await setup((req, res, n) => {
    if (n !== 0) return false;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': DATA.length, 'Content-Range': `bytes 0-${DATA.length - 1}/${DATA.length}` });
    res.write(DATA.subarray(0, 50000));   // then nothing
    return true;
  });
  try {
    const r = await fetchAll(t.relay.url('film', 'a.mkv'), 'bytes=0-');
    assert.ok(r.body.equals(DATA));
    assert.strictEqual(t.p.seen[1].range, 'bytes=50000-');
  } finally { t.done(); }
});

test('follows redirects', async () => {
  const t = await setup((req, res) => {
    if (req.url !== '/movie/u/p/1.mkv') return false;
    res.writeHead(302, { Location: '/cdn/token.mkv' }); res.end(); return true;
  });
  try {
    const r = await fetchAll(t.relay.url('film', 'a.mkv'), 'bytes=10-');
    assert.ok(r.body.equals(DATA.subarray(10)));
    assert.deepStrictEqual(t.p.seen.map(s => s.url), ['/movie/u/p/1.mkv', '/cdn/token.mkv']);
  } finally { t.done(); }
});

test('gives up after a while, and at once on a missing film', async () => {
  const busy = await setup((req, res) => { res.writeHead(503); res.end(); return true; }, { patience: 1200 });
  try {
    const t0 = Date.now();
    const r = await fetchAll(busy.relay.url('film', 'a.mkv'), 'bytes=0-');
    assert.strictEqual(r.status, 503);
    assert.ok(Date.now() - t0 >= 1100, 'waited');
    assert.ok(busy.p.seen.length >= 3);
    assert.strictEqual(busy.states.at(-1).waiting, false);
  } finally { busy.done(); }
  const missing = await setup((req, res) => { res.writeHead(404); res.end(); return true; });
  try {
    assert.strictEqual((await fetchAll(missing.relay.url('film', 'a.mkv'), 'bytes=0-')).status, 404);
    assert.strictEqual(missing.p.seen.length, 1);
  } finally { missing.done(); }
});

test('closes the provider connection when the player lets go', async () => {
  let closedAt = 0;
  const t = await setup((req, res) => {
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': DATA.length, 'Content-Range': `bytes 0-${DATA.length - 1}/${DATA.length}` });
    res.write(DATA.subarray(0, 1000));
    res.on('close', () => { closedAt = Date.now(); });
    return true;
  });
  try {
    await new Promise(resolve => {
      const req = http.get(t.relay.url('film', 'a.mkv'), { headers: { Range: 'bytes=0-' } }, res => {
        res.once('data', () => { req.destroy(); resolve(); });
      });
      req.on('error', () => {});
    });
    await new Promise(r => setTimeout(r, 200));
    assert.ok(closedAt > 0, 'provider connection closed');
  } finally { t.done(); }
});

test('an older request gives way when the provider allows one connection (VLC jumping ahead)', async () => {
  // The provider turns a second connection away while the first one is open, as one-stream
  // accounts do. VLC opens the new spot before closing the old one.
  const open = new Set();
  const t = await setup((req, res) => {
    if (open.size) { res.writeHead(403); res.end(); return true; }
    open.add(res);
    res.on('close', () => open.delete(res));
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const a = m ? +m[1] : 0;
    res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': DATA.length - a, 'Accept-Ranges': 'bytes',
      ...(m ? { 'Content-Range': `bytes ${a}-${DATA.length - 1}/${DATA.length}` } : {}) });
    // Then a trickle that never ends, like a long film played in real time.
    let at = a;
    const tick = setInterval(() => { if (at < DATA.length) { res.write(DATA.subarray(at, at + 500)); at += 500; } }, 100);
    res.on('close', () => clearInterval(tick));
    return true;
  });
  try {
    const url = t.relay.url('film', 'a.mp4');
    let oldClosed = false;
    const old = await new Promise(resolve => http.get(url, res => { res.once('data', () => resolve(res)); res.on('close', () => { oldClosed = true; }); }));
    assert.strictEqual(old.statusCode, 200);
    const jump = await new Promise(resolve => http.get(url, { headers: { Range: 'bytes=150000-' } }, res => {
      if (res.statusCode !== 206) { res.resume(); old.destroy(); return resolve({ status: res.statusCode }); }
      res.once('data', chunk => { resolve({ status: res.statusCode, first: chunk }); res.destroy(); });
    }));
    old.destroy();
    assert.strictEqual(jump.status, 206);
    assert.ok(jump.first.equals(DATA.subarray(150000, 150000 + jump.first.length)));
    assert.ok(oldClosed, 'the older request was closed to free the connection');
  } finally { t.done(); }
});
