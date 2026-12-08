const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MetaStore, searchTerms, pickResult } = require('../src/meta');

describe('searchTerms', () => {
  const cases = [
    ['The Designer (2026)', { query: 'The Designer', year: 2026 }],
    ['Blade Runner 2049 (2017)', { query: 'Blade Runner 2049', year: 2017 }],
    ['1917', { query: '1917', year: 0 }],
    ['EN - Some Film [4K] (2020)', { query: 'Some Film', year: 2020 }],
    ['US: Some Show HD', { query: 'Some Show', year: 0 }],
  ];
  for (const [name, want] of cases) test(name, () => assert.deepEqual(searchTerms(name), want));
});

describe('pickResult', () => {
  const r = (id, title, date) => ({ id, title, release_date: date });
  test('prefers an exact title in the right year over TMDB order', () => {
    const results = [r(1, 'The Designer Returns', '2026-01-01'), r(2, 'The Designer', '2026-03-01')];
    assert.equal(pickResult(results, { query: 'The Designer', year: 2026 }).id, 2);
  });
  test('accepts the first result when the year is within one', () => {
    assert.equal(pickResult([r(3, 'Slightly Different', '2025-12-30')], { query: 'Slightly different!', year: 2026 }).id, 3);
  });
  test('rejects a first result from another era', () => {
    assert.equal(pickResult([r(4, 'Remake', '1978-01-01')], { query: 'Other', year: 2026 }), null);
  });
  test('without a year, takes the first result', () => {
    assert.equal(pickResult([r(5, 'Anything', '1999-01-01')], { query: 'x', year: 0 }).id, 5);
  });
  test('handles shows and empty lists', () => {
    assert.equal(pickResult([{ id: 6, name: 'A Show', first_air_date: '2011-01-01' }], { query: 'A Show', year: 2011 }).id, 6);
    assert.equal(pickResult([], { query: 'x', year: 0 }), null);
  });
});

describe('MetaStore', () => {
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meta-')), 'meta.json');
  // A stand-in for TMDB: knows two films, one show and the genre and trending lists.
  function fakeTmdb({ status = 200 } = {}) {
    const calls = [];
    const fetchJson = async url => {
      calls.push(url);
      if (status !== 200) return { status, body: null };
      const u = new URL(url);
      const p = u.pathname.replace('/3', '');
      if (p === '/genre/movie/list') return { status: 200, body: { genres: [{ id: 28, name: 'Action' }, { id: 35, name: 'Comedy' }] } };
      if (p === '/genre/tv/list') return { status: 200, body: { genres: [{ id: 18, name: 'Drama' }] } };
      if (p === '/trending/movie/week') return { status: 200, body: { results: [{ id: 2 }, { id: 1 }] } };
      if (p === '/trending/tv/week') return { status: 200, body: { results: [{ id: 9 }] } };
      const q = u.searchParams.get('query');
      const films = { 'Fast Film': { id: 1, title: 'Fast Film', release_date: '2026-01-01', poster_path: '/p1.jpg', backdrop_path: '/b1.jpg', genre_ids: [28], vote_average: 7.34, overview: 'Cars.' },
        'Funny Film': { id: 2, title: 'Funny Film', release_date: '2025-05-05', poster_path: '/p2.jpg', genre_ids: [35], vote_average: 6 } };
      if (p === '/tv/9/season/1/episode/2') return { status: 200, body: { name: 'The Second One', still_path: '/s2.jpg' } };
      if (p === '/search/movie') return { status: 200, body: { results: films[q] ? [films[q]] : [] } };
      if (p === '/search/tv') return { status: 200, body: { results: q === 'Big Show' ? [{ id: 9, name: 'Big Show', first_air_date: '2011-01-01', poster_path: '/p9.jpg', genre_ids: [18] }] : [] } };
      return { status: 404, body: null };
    };
    return { calls, fetchJson };
  }
  const settled = store => new Promise(resolve => {
    const check = () => (store.pending() ? setTimeout(check, 20) : setTimeout(resolve, 450));
    check();
  });

  test('looks titles up once, reports them and saves them', async () => {
    const file = tmp(), tmdb = fakeTmdb();
    const store = new MetaStore(file, tmdb.fetchJson);
    const changed = [];
    store.onChange(keys => changed.push(...keys));
    store.setKey('0123456789abcdef0123456789abcdef');
    store.want([['movie', 'Fast Film (2026)'], ['movie', 'Unknown Film (2026)'], ['tv', 'Big Show'], ['movie', 'Fast Film (2026)']]);
    await settled(store);

    const fast = store.get('movie', 'Fast Film (2026)');
    assert.equal(fast.t, 1);
    assert.equal(store.poster(fast), 'https://image.tmdb.org/t/p/w342/p1.jpg');
    assert.equal(store.backdrop(fast), 'https://image.tmdb.org/t/p/w1280/b1.jpg');
    assert.equal(fast.r, 7.3);
    assert.deepEqual(store.genreNames('movie', fast), ['Action']);
    assert.equal(store.get('tv', 'Big Show').t, 9);
    assert.equal(store.get('movie', 'Unknown Film (2026)'), null);
    assert.ok(store.known('movie', 'Unknown Film (2026)'), 'a miss is remembered');
    assert.deepEqual(store.data.trending, { movie: [2, 1], tv: [9] });
    assert.equal(changed.length, 3);
    assert.ok(tmdb.calls.every(u => u.includes('api_key=')), 'a short key is sent as api_key');

    // Asking again does nothing, and a new store reads the saved file.
    const before = tmdb.calls.length;
    store.want([['movie', 'Fast Film (2026)']]);
    await settled(store);
    assert.equal(tmdb.calls.length, before);
    store.save();
    assert.equal(new MetaStore(file, tmdb.fetchJson).get('movie', 'Fast Film (2026)').t, 1);
  });

  test('a long read-access token goes in the Authorization header', async () => {
    const seen = [];
    const store = new MetaStore(tmp(), async (url, headers) => { seen.push([url, headers]); return { status: 200, body: { genres: [] } }; });
    assert.equal(await store.test('eyJ' + 'x'.repeat(60)), true);
    assert.match(seen[0][1].Authorization, /^Bearer eyJ/);
    assert.doesNotMatch(seen[0][0], /api_key/);
  });

  test('a rejected key stops the lookups', async () => {
    const tmdb = fakeTmdb({ status: 401 });
    const store = new MetaStore(tmp(), tmdb.fetchJson);
    assert.equal(await store.test('bad'), false);
    store.setKey('bad');
    store.want([['movie', 'Fast Film (2026)'], ['movie', 'Funny Film (2025)'], ['movie', 'Other (2020)']]);
    await settled(store);
    assert.equal(store.state, 'bad-key');
    assert.equal(store.pending(), 0);
  });

  test('titles on screen are looked up before titles already waiting', async () => {
    const tmdb = fakeTmdb();
    const store = new MetaStore(tmp(), tmdb.fetchJson);
    const backlog = Array.from({ length: 40 }, (_, n) => ['movie', `Filler ${n} (2001)`]);
    store.want([...backlog, ['tv', 'Big Show']]);         // no key yet, so nothing starts
    store.want([['tv', 'Big Show'], ['movie', 'Fast Film (2026)']], true);
    store.setKey('k');
    await settled(store);
    const searches = tmdb.calls.filter(u => u.includes('/search/')).map(u => new URL(u).searchParams.get('query'));
    assert.deepEqual(searches.slice(0, 2), ['Big Show', 'Fast Film']);
    assert.equal(searches.filter(q => q === 'Big Show').length, 1, 'looked up once');
    assert.equal(new Set(searches).size, 42, 'every title was looked up');
    assert.equal(store.pending(), 0);
  });

  test('episode names and stills are fetched once and reported', async () => {
    const file = tmp(), tmdb = fakeTmdb();
    const store = new MetaStore(file, tmdb.fetchJson);
    const changed = [];
    store.onChange(keys => changed.push(...keys));
    store.setKey('k');
    store.wantEpisodes([[9, 1, 2], [9, 1, 3], [9, 1, 2]]);
    await new Promise(r => setTimeout(r, 700));
    const e = store.episode(9, 1, 2);
    assert.equal(e.n, 'The Second One');
    assert.equal(store.still(e), 'https://image.tmdb.org/t/p/w780/s2.jpg');
    assert.equal(store.episode(9, 1, 3), null, 'TMDB does not have it');
    assert.deepEqual(changed.sort(), ['episode:9:1:2', 'episode:9:1:3']);
    const calls = () => tmdb.calls.filter(u => u.includes('/episode/')).length;
    assert.equal(calls(), 2);
    store.wantEpisodes([[9, 1, 2], [9, 1, 3]]);            // known, and a miss is remembered
    await new Promise(r => setTimeout(r, 100));
    assert.equal(calls(), 2);
    store.save();
    assert.equal(new MetaStore(file, tmdb.fetchJson).episode(9, 1, 2).n, 'The Second One');
  });

  test('clear forgets everything', async () => {
    const file = tmp(), tmdb = fakeTmdb();
    const store = new MetaStore(file, tmdb.fetchJson);
    store.setKey('k');
    store.want([['movie', 'Fast Film (2026)']]);
    await settled(store);
    store.save();
    store.clear();
    assert.equal(store.get('movie', 'Fast Film (2026)'), null);
    assert.equal(fs.existsSync(file), false);
  });
});
