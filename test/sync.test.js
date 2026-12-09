const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/sync-core');
const { syncOnce } = require('../src/sync');

// Made-up repository and token. Never put a real token in a test.
const KEY = Buffer.alloc(32, 7).toString('base64url');
const LINK = { repo: 'someone/porchlight-sync', token: 'github_pat_TEST', person: 'a1b2c3d4e5f6', key: KEY, name: 'Dad' };

describe('sync codes', () => {
  test('round trip', () => {
    const code = core.makeCode(LINK);
    assert.match(code, /^PL1-[A-Za-z0-9_-]+$/);
    assert.deepEqual(core.readCode(`  ${code.slice(0, 20)}\n${code.slice(20)} `), LINK);
  });
  test('rejects other text and cut-off codes', () => {
    assert.throws(() => core.readCode('hello'), /not a Porchlight sync code/);
    assert.throws(() => core.readCode(core.makeCode(LINK).slice(0, 40)), /incomplete/);
  });
  // The TV app's test (android/core CoreTest) reads this exact code.
  test('known code for the TV test', () => {
    assert.equal(core.makeCode(LINK),
      'PL1-MQpzb21lb25lL3BvcmNobGlnaHQtc3luYwpnaXRodWJfcGF0X1RFU1QKYTFiMmMzZDRlNWY2CkJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2MKRGFk');
  });
});

describe('encryption', () => {
  test('round trip, and a wrong key fails', () => {
    const box = core.encrypt(KEY, 'hello');
    assert.equal(box.length, 12 + 5 + 16);
    assert.equal(core.decrypt(KEY, box), 'hello');
    assert.throws(() => core.decrypt(Buffer.alloc(32, 8).toString('base64url'), box));
  });
});

describe('merge', () => {
  const st = (progress = {}, gone = {}, fav = {}) => ({ progress, gone, fav });
  test('newest progress wins', () => {
    const local = st({ a: { pos: 100, dur: 1000, done: false, at: 10 }, b: { pos: 5, dur: 50, done: false, at: 30 } });
    const remote = st({ a: { pos: 400, dur: 1000, done: false, at: 20 }, b: { pos: 9, dur: 50, done: false, at: 25 }, c: { pos: 60, dur: 90, done: true, at: 5 } });
    assert.equal(core.merge(local, remote), true);
    assert.equal(local.progress.a.pos, 400);
    assert.equal(local.progress.b.pos, 5);
    assert.equal(local.progress.c.done, true);
    assert.equal(core.merge(local, remote), false);
  });
  test('removing from Continue watching wins over older progress, not newer', () => {
    const local = st({ a: { pos: 100, dur: 1000, done: false, at: 10 }, b: { pos: 100, dur: 1000, done: false, at: 50 } });
    assert.equal(core.merge(local, st({}, { a: 20, b: 40 })), true);
    assert.equal(local.progress.a, undefined);
    assert.equal(local.progress.b.pos, 100);
    // Older progress from another device does not bring it back.
    core.merge(local, st({ a: { pos: 300, dur: 1000, done: false, at: 15 } }));
    assert.equal(local.progress.a, undefined);
    // Watching it again does.
    core.merge(local, st({ a: { pos: 300, dur: 1000, done: false, at: 25 } }));
    assert.equal(local.progress.a.pos, 300);
  });
  test('favourites: newest add or remove wins', () => {
    const local = st({}, {}, { x: { on: true, at: 10 }, y: { on: true, at: 30 } });
    core.merge(local, st({}, {}, { x: { on: false, at: 20 }, y: { on: false, at: 20 }, z: { on: true, at: 5 } }));
    assert.deepEqual(local.fav, { x: { on: false, at: 20 }, y: { on: true, at: 30 }, z: { on: true, at: 5 } });
  });
  test('file format round trip, old removals pruned', () => {
    const s = st({ a: { pos: 12.34, dur: 99.99, done: false, at: 1 } }, { b: 2 }, { c: { on: true, at: 3 } });
    assert.deepEqual(core.fromFile(core.toFile(s, 'dev')), st({ a: { pos: 12.3, dur: 100, done: false, at: 1 } }, { b: 2 }, { c: { on: true, at: 3 } }));
    const now = Date.now();
    const old = st({}, { b: now - core.KEEP_REMOVALS - 1, c: now }, { d: { on: false, at: now - core.KEEP_REMOVALS - 1 }, e: { on: true, at: 0 } });
    core.prune(old, now);
    assert.deepEqual(Object.keys(old.gone), ['c']);
    assert.deepEqual(Object.keys(old.fav), ['e']);
  });
});

// A stand-in for GitHub's contents and blobs APIs.
function fakeGitHub() {
  const files = new Map();      // name -> { sha, bytes }
  let n = 0;
  const calls = [];
  return {
    files, calls,
    async list(link, etag) { calls.push(['list', etag]); return { files: [...files].map(([name, f]) => ({ name, sha: f.sha })), etag: 'e' + n }; },
    async read(link, sha) { calls.push(['read', sha]); return [...files.values()].find(f => f.sha === sha).bytes; },
    async write(link, device, bytes, sha) {
      calls.push(['write', device]);
      const old = files.get(device);
      assert.equal(sha, old ? old.sha : undefined);
      const f = { sha: 's' + ++n, bytes };
      files.set(device, f);
      return f.sha;
    },
  };
}

describe('syncOnce', () => {
  test('two devices end up with the same history, and quiet syncs write nothing', async () => {
    const gh = fakeGitHub();
    const pc = core.emptyState(), tv = core.emptyState();
    const t = Date.now() - 1000;      // removals older than half a year are dropped, so use real times
    pc.progress.m1 = { pos: 600, dur: 6000, done: false, at: t + 100 };
    pc.fav.show1 = { on: true, at: t + 100 };
    let pcMemo = (await syncOnce(gh, LINK, 'pc', pc)).memo;
    tv.progress.e1 = { pos: 1200, dur: 1300, done: true, at: t + 200 };
    let r = await syncOnce(gh, LINK, 'tv', tv);
    assert.equal(r.changed, true);
    let tvMemo = r.memo;
    assert.equal(tv.progress.m1.pos, 600);
    r = await syncOnce(gh, LINK, 'pc', pc, pcMemo);
    pcMemo = r.memo;
    assert.equal(r.changed, true);
    assert.equal(pc.progress.e1.done, true);
    assert.deepEqual(pc, tv);
    // Nothing new: no reads, no writes.
    gh.calls.length = 0;
    r = await syncOnce(gh, LINK, 'pc', pc, pcMemo);
    assert.equal(r.changed, false);
    assert.deepEqual(gh.calls.map(c => c[0]), ['list']);
    // The TV removes a title from Continue watching; the PC follows.
    delete tv.progress.m1;
    tv.gone.m1 = t + 300;
    tvMemo = (await syncOnce(gh, LINK, 'tv', tv, tvMemo)).memo;
    await syncOnce(gh, LINK, 'pc', pc, r.memo);
    assert.equal(pc.progress.m1, undefined);
    // Files are unreadable without the key. Look for words of five letters or more:
    // two-letter ids like "e1" turn up in random encrypted bytes now and then.
    for (const f of gh.files.values()) assert.doesNotMatch(f.bytes.toString('latin1'), /progress|show1|"pos"/);
  });
  test('a file made with another key is skipped, not fatal', async () => {
    const gh = fakeGitHub();
    gh.files.set('old', { sha: 'x1', bytes: core.encrypt(Buffer.alloc(32, 9).toString('base64url'), '{}') });
    const s = core.emptyState();
    const r = await syncOnce(gh, LINK, 'pc', s);
    assert.equal(r.unreadable, 1);
    assert.ok(gh.files.has('pc'));
  });
});
