const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createRelay, rewritePlaylist } = require('../src/relay');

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

test('rewrites every link in an HLS playlist, resolving relative ones against its address', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin",IV=0x1',
    '#EXTINF:10,',
    'seg0.ts',
    '',
    '#EXTINF:10,',
    '/abs/seg1.ts?t=5',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="https://cdn.example/audio.m3u8"',
    'https://cdn.example/seg2.ts',
    '#EXT-X-ENDLIST',
  ].join('\r\n');
  const seen = [];
  const r = rewritePlaylist(text, 'http://host.example/hls/x/index.m3u8?token=1', link => { seen.push(link); return `L${seen.length - 1}`; });
  assert.deepStrictEqual(seen, [
    'http://host.example/hls/x/keys/k1.bin',
    'http://host.example/hls/x/seg0.ts',
    'http://host.example/abs/seg1.ts?t=5',
    'https://cdn.example/audio.m3u8',
    'https://cdn.example/seg2.ts',
  ]);
  assert.strictEqual(r.parts, 5);
  assert.strictEqual(r.relative, 3);
  const lines = r.text.split('\n');
  assert.ok(lines.includes('#EXT-X-KEY:METHOD=AES-128,URI="L0",IV=0x1'));
  assert.ok(lines.includes('L1') && lines.includes('L2') && lines.includes('L4'));
  assert.ok(lines.includes('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="L3"'));
  assert.ok(lines.includes('#EXTINF:10,') && lines.includes('#EXT-X-ENDLIST'));
});

test('an HLS link behind a redirect: the playlist and its parts all come through the relay', async () => {
  const SEG = n => Buffer.from(`segment ${n} `.repeat(500));
  const t = await setup((req, res) => {
    if (req.url === '/movie/u/p/1.mkv') { res.writeHead(302, { Location: '/hls/x/index.m3u8?token=1' }); res.end(); return true; }
    if (req.url === '/hls/x/index.m3u8?token=1') {
      // No mpegurl type on purpose: some providers send octet-stream.
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:10,\nseg0.ts\n#EXTINF:10,\nseg1.ts\n#EXT-X-ENDLIST\n');
      return true;
    }
    if (req.url === '/hls/x/key.bin') { res.writeHead(200); res.end(Buffer.alloc(16, 7)); return true; }
    const s = /^\/hls\/x\/seg(\d)\.ts$/.exec(req.url);
    if (s) { res.writeHead(200, { 'Content-Type': 'video/mp2t' }); res.end(SEG(+s[1])); return true; }
    res.writeHead(404); res.end(); return true;
  });
  try {
    const list = await fetchAll(t.relay.url('film', 'a', 'vlc'), 'bytes=0-');
    assert.strictEqual(list.status, 200);
    assert.match(list.headers['content-type'], /mpegurl/);
    const text = list.body.toString();
    const links = text.split('\n').filter(l => l && !l.startsWith('#'));
    const key = /URI="([^"]+)"/.exec(text)[1];
    assert.strictEqual(links.length, 2);
    for (const l of [...links, key]) assert.match(l, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/film\/v\/s\d+\//);
    assert.match(links[0], /\.ts$/);
    assert.ok((await fetchAll(links[0])).body.equals(SEG(0)));
    assert.ok((await fetchAll(links[1])).body.equals(SEG(1)));
    assert.ok((await fetchAll(key)).body.equals(Buffer.alloc(16, 7)));
    // Only parts the relay handed out are served.
    assert.strictEqual((await fetchAll(links[1].replace(/\/s\d+\//, '/s99/'))).status, 404);
    const report = t.relay.history().join('\n');
    assert.match(report, /HLS playlist: 3 links, 3 relative/);
    assert.match(report, /after 1 redirect/);
    assert.doesNotMatch(report, /127\.0\.0\.1|hls\/x|token/);
  } finally { t.done(); }
});

test('VLC gets longer to wait for a busy provider than the built-in player', async () => {
  const t0 = Date.now();
  // Busy for 3.5 s, as when the provider holds the slot of a connection that just closed.
  // Two separate relays: on one relay the newer request would close the older one for the same film.
  const busy = (req, res) => {
    if (Date.now() - t0 < 3500) { res.writeHead(403); res.end(); return true; }
    return false;
  };
  const p = await setup(busy, { patience: 2500, vlcPatience: 10000 });
  const t = await setup(busy, { patience: 2500, vlcPatience: 10000 });
  try {
    const [player, vlc] = await Promise.all([
      fetchAll(p.relay.url('film', 'a.mkv'), 'bytes=0-'),
      fetchAll(t.relay.url('film', 'a.mkv', 'vlc'), 'bytes=0-'),
    ]);
    assert.strictEqual(player.status, 403);
    assert.strictEqual(vlc.status, 206);
    assert.ok(vlc.body.equals(DATA));
    assert.ok(t.states.some(s => s.waiting && s.vlc), 'Porchlight was told VLC is waiting');
    assert.strictEqual(t.states.at(-1).waiting, false);
    assert.ok(!p.states.some(s => s.vlc));
    assert.match(t.relay.history().join('\n'), /vlc asks for the video from 0\.0 MB/);
  } finally { p.done(); t.done(); }
});
