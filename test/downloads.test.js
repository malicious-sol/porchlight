const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createDownloads, parseHls, safeName, plannedPath, extOfUrl } = require('../src/downloads');
const { regValue, asExe } = require('../src/vlc');

describe('names and playlists', () => {
  test('file names Windows accepts', () => {
    assert.equal(safeName('What If...? : Part 2/3 '), 'What If... Part 2 3');
    assert.equal(safeName('CON'), 'CON_');
    assert.equal(safeName(''), 'Untitled');
    assert.equal(plannedPath({ kind: 'movie', name: 'Starfall', year: 2026 }), path.join('Movies', 'Starfall (2026)'));
    assert.equal(plannedPath({ kind: 'movie', name: 'Starfall (2026)', year: 2026 }), path.join('Movies', 'Starfall (2026)'));
    assert.equal(plannedPath({ kind: 'series', show: 'The Show', season: 1, episode: 4 }), path.join('Shows', 'The Show', 'Season 1', 'The Show S01E04'));
    assert.equal(extOfUrl('http://x.invalid/movie/u/p/1.mkv?token=1'), '.mkv');
    assert.equal(extOfUrl('http://x.invalid/movie/u/p/1'), '');
  });

  test('HLS: picks the best variant, reads keys and parts', () => {
    const master = parseHls('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhigh/index.m3u8\n', 'http://x.invalid/a/master.m3u8');
    assert.equal(master.variants[0].uri, 'http://x.invalid/a/high/index.m3u8');
    const media = parseHls('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4,\ns1.ts\n#EXTINF:4,\nhttp://cdn.invalid/s2.ts\n#EXT-X-ENDLIST\n', 'http://x.invalid/a/index.m3u8');
    assert.equal(media.ended, true);
    assert.deepEqual(media.segments.map(s => [s.uri, s.seq, s.key.uri]), [
      ['http://x.invalid/a/s1.ts', 5, 'http://x.invalid/a/k.key'], ['http://cdn.invalid/s2.ts', 6, 'http://x.invalid/a/k.key']]);
  });

  test('VLC location from the registry', () => {
    assert.equal(regValue('\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\VideoLAN\\VLC\r\n    InstallDir    REG_SZ    D:\\Program Files\\VLC\r\n'), 'D:\\Program Files\\VLC');
    assert.equal(regValue('    DisplayIcon    REG_SZ    "D:\\Program Files\\VLC\\vlc.exe",0'), 'D:\\Program Files\\VLC\\vlc.exe');
    assert.equal(regValue('ERROR: The system was unable to find the specified registry key or value.'), '');
    assert.equal(asExe('D:\\Program Files\\VLC'), 'D:\\Program Files\\VLC\\vlc.exe');
    assert.equal(asExe('%ProgramFiles%\\VideoLAN\\VLC\\vlc.exe', { ProgramFiles: 'C:\\Program Files' }), 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe');
  });
});

describe('downloading', () => {
  const movie = crypto.randomBytes(3 * 1024 * 1024);
  const parts = [crypto.randomBytes(200000), crypto.randomBytes(150000), crypto.randomBytes(90000)];
  const key = crypto.randomBytes(16);
  const enc = (buf, seq) => {
    const iv = Buffer.alloc(16); iv.writeUInt32BE(seq, 12);
    const c = crypto.createCipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([c.update(buf), c.final()]);
  };
  let server, base, dir, hits = [];
  let refuseFirst = true, dropOnce = true;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-dl-'));
    server = http.createServer((req, res) => {
      hits.push([req.url, req.headers.range || '']);
      if (req.url === '/movie/1') {
        // Busy the first time, then a connection that drops part way, then fine.
        if (refuseFirst) { refuseFirst = false; res.writeHead(403); return res.end(); }
        const m = /bytes=(\d+)-/.exec(req.headers.range || '');
        const from = m ? +m[1] : 0;
        const body = movie.subarray(from);
        res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/x-matroska', 'Content-Length': body.length, ...(m ? { 'Content-Range': `bytes ${from}-${movie.length - 1}/${movie.length}` } : {}) });
        if (dropOnce) { dropOnce = false; res.write(body.subarray(0, 1024 * 1024)); return setTimeout(() => res.destroy(), 50); }
        return res.end(body);
      }
      if (req.url === '/hls/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        return res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n' + parts.map((p, n) => `#EXTINF:4,\np${n}.ts\n`).join('') + '#EXT-X-ENDLIST\n');
      }
      if (req.url === '/hls/key') { res.writeHead(200); return res.end(key); }
      const p = /^\/hls\/p(\d)\.ts$/.exec(req.url);
      if (p) { res.writeHead(200); return res.end(enc(parts[+p[1]], +p[1])); }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  function queue(urls) {
    let changes = 0;
    const dl = createDownloads({
      stateFile: path.join(dir, 'downloads.json'), folder: () => path.join(dir, 'Videos'), userAgent: () => 'test',
      info: id => (urls[id] ? { url: urls[id] } : null), onChange: () => { changes++; },
    });
    const until = (pred, ms = 60000) => new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => { const l = dl.list(); if (pred(l)) return resolve(l); if (Date.now() - t0 > ms) return reject(new Error(JSON.stringify(l))); setTimeout(tick, 50); };
      tick();
    });
    return { dl, until, changes: () => changes };
  }

  test('a movie that is refused, then drops, still arrives whole', async () => {
    const { dl, until } = queue({ m1: `${base}/movie/1` });
    dl.add([{ id: 'm1', kind: 'movie', name: 'Starfall', year: 2026 }]);
    dl.start();
    // The 403 waits 2 seconds before the next try.
    const [done] = await until(l => l[0].state === 'done' || l[0].state === 'failed', 30000);
    assert.equal(done.state, 'done', done.error);
    assert.equal(done.file, path.join(dir, 'Videos', 'Movies', 'Starfall (2026).mkv'));
    assert.ok(fs.readFileSync(done.file).equals(movie));
    // The second try carried on from the bytes it had.
    const ranges = hits.filter(h => h[0] === '/movie/1').map(h => h[1]);
    assert.deepEqual(ranges, ['', '', 'bytes=1048576-']);
    assert.equal(dl.fileOf('m1'), done.file);
  });

  test('HLS parts are decrypted and joined; holding for the player pauses and resumes', async () => {
    const { dl, until } = queue({ e1: `${base}/hls/index.m3u8` });
    dl.add([{ id: 'e1', kind: 'series', name: 'Pilot', show: 'The Show', season: 1, episode: 1 }]);
    dl.hold(true);
    dl.start();
    await new Promise(r => setTimeout(r, 300));
    assert.equal(dl.list().find(x => x.id === 'e1').state, 'queued');
    assert.equal(dl.list().find(x => x.id === 'e1').held, true);
    dl.hold(false);
    const l = await until(x => x.find(j => j.id === 'e1').state === 'done');
    const e = l.find(j => j.id === 'e1');
    assert.equal(path.basename(e.file), 'The Show S01E01.ts');
    assert.ok(fs.readFileSync(e.file).equals(Buffer.concat(parts)));
    // Deleting removes the file.
    dl.remove('e1');
    await new Promise(r => setTimeout(r, 100));
    assert.equal(fs.existsSync(e.file), false);
  });

  test('a title that is gone from the playlist fails with a reason', async () => {
    const { dl, until } = queue({});
    dl.add([{ id: 'zz', kind: 'movie', name: 'Gone' }]);
    dl.start();
    const l = await until(x => x.find(j => j.id === 'zz').state === 'failed');
    assert.match(l.find(j => j.id === 'zz').error, /no longer in your playlist/);
  });
});
