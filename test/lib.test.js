const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const lib = require('../src/lib');

// Every link here is made up. Never put a real playlist or guide link in a test.
const playlist = (...lines) => ['#EXTM3U', ...lines].join('\n');
const webStream = data => new Blob([data]).stream();

describe('parseM3U', () => {
  test('reads names, groups, logos and guide ids', () => {
    const { entries } = lib.parseM3U(playlist(
      '#EXTINF:-1 tvg-id="news.one" tvg-name="News, One" tvg-logo="https://img.example.invalid/n.png" group-title="News",News One HD',
      'http://tv.example.invalid/live/u/p/1.ts',
    ));
    assert.deepEqual(entries, [{
      kind: 'live', name: 'News One HD', url: 'http://tv.example.invalid/live/u/p/1.ts',
      logo: 'https://img.example.invalid/n.png', group: 'News', tvgId: 'news.one',
    }]);
  });

  test('picks up the guide link from the header, first one only', () => {
    const r = lib.parseM3U('#EXTM3U x-tvg-url="http://epg.example.invalid/a.xml.gz, http://epg.example.invalid/b.xml"\n');
    assert.equal(r.epg, 'http://epg.example.invalid/a.xml.gz');
    assert.equal(lib.parseM3U('#EXTM3U url-tvg="http://epg.example.invalid/c.xml"').epg, 'http://epg.example.invalid/c.xml');
  });

  test('handles CRLF line endings, #EXTGRP and missing names', () => {
    const { entries } = lib.parseM3U(['#EXTM3U', '#EXTINF:-1 tvg-name="Fallback",', '#EXTGRP:Sports', 'http://tv.example.invalid/9', ''].join('\r\n'));
    assert.equal(entries[0].name, 'Fallback');
    assert.equal(entries[0].group, 'Sports');
  });

  test('defaults the group to Other and drops logos that are not web links', () => {
    const { entries } = lib.parseM3U(playlist('#EXTINF:-1 tvg-logo="file:///c/logo.png",Plain', 'http://tv.example.invalid/1'));
    assert.equal(entries[0].group, 'Other');
    assert.equal(entries[0].logo, '');
  });

  test('skips other directives between #EXTINF and the link', () => {
    const { entries } = lib.parseM3U(playlist('#EXTINF:-1,With options', '#EXTVLCOPT:http-user-agent=Something', 'http://tv.example.invalid/2'));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'With options');
  });

  test('ignores links that are not http(s) and links with no #EXTINF', () => {
    const { entries } = lib.parseM3U(playlist('#EXTINF:-1,Old', 'rtmp://tv.example.invalid/x', 'http://tv.example.invalid/orphan'));
    assert.equal(entries.length, 0);
  });

  test('classifies live channels, movies and episodes', () => {
    const { entries } = lib.parseM3U(playlist(
      '#EXTINF:-1,Channel', 'http://tv.example.invalid/live/u/p/1.ts',
      '#EXTINF:-1,Film', 'http://tv.example.invalid/movie/u/p/2.mp4',
      '#EXTINF:-1,Film without folder', 'http://tv.example.invalid/x/3.mkv?token=1',
      '#EXTINF:-1,Some Show S02E05 Title', 'http://tv.example.invalid/x/4',
      '#EXTINF:-1,Odd Name', 'http://tv.example.invalid/series/u/p/5.mkv',
    ));
    assert.deepEqual(entries.map(e => e.kind), ['live', 'movie', 'movie', 'series', 'series']);
    assert.deepEqual([entries[3].show, entries[3].season, entries[3].episode], ['Some Show', 2, 5]);
    // A /series/ link without an episode code still becomes a one-episode show.
    assert.deepEqual([entries[4].show, entries[4].season, entries[4].episode], ['Odd Name', 1, 0]);
  });

  test('a forced kind wins over the link and the name', () => {
    const { entries } = lib.parseM3U(playlist('#EXTINF:-1,Show S01E01', 'http://tv.example.invalid/live/1.ts'), 'movie');
    assert.equal(entries[0].kind, 'movie');
  });
});

describe('parseEpisode', () => {
  const cases = [
    ['Breaking Point S01E02', { show: 'Breaking Point', season: 1, episode: 2 }],
    ['Breaking Point - S1 E12 - Title', { show: 'Breaking Point', season: 1, episode: 12 }],
    ['the.show.s03e104.720p', { show: 'the.show', season: 3, episode: 104 }],
    ['The Office (US) 2x05', { show: 'The Office (US)', season: 2, episode: 5 }],
    ['Show | S04E01', { show: 'Show', season: 4, episode: 1 }],
  ];
  for (const [name, want] of cases) test(name, () => assert.deepEqual(lib.parseEpisode(name), want));

  test('leaves ordinary names alone', () => {
    for (const name of ['Se7en', 'News 24', 'Channel 1920x1080', 'BBC One HD', 'Movies 4x3']) {
      assert.equal(lib.parseEpisode(name), null, name);
    }
  });
});

describe('buildLibrary', () => {
  const entry = (over = {}) => ({ kind: 'live', name: 'One', url: 'http://tv.example.invalid/1', logo: '', group: 'G', tvgId: '', ...over });

  test('drops repeated links, keeping the first', () => {
    const items = lib.buildLibrary([entry({ kind: 'movie' }), entry()]);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'movie');
  });

  test('ids do not depend on the link, so favourites survive a password change', () => {
    const a = lib.buildLibrary([entry({ url: 'http://tv.example.invalid/user/old/1' })]);
    const b = lib.buildLibrary([entry({ url: 'http://tv.example.invalid/user/new/1' })]);
    assert.equal(a[0].id, b[0].id);
    assert.match(a[0].id, /^[0-9a-f]{16}$/);
  });

  test('same name in the same group still gets distinct ids', () => {
    const items = lib.buildLibrary([entry(), entry({ url: 'http://tv.example.invalid/2' })]);
    assert.notEqual(items[0].id, items[1].id);
  });

  test('episodes of one show share a show id however the name is written', () => {
    const ep = (show, n) => entry({ kind: 'series', show, season: 1, episode: n, name: `${show} E${n}`, url: `http://tv.example.invalid/s/${show}/${n}` });
    const items = lib.buildLibrary([ep('The Show', 1), ep('the show', 2), ep('The.Show', 3), ep('Other', 1)]);
    assert.equal(new Set(items.slice(0, 3).map(i => i.showId)).size, 1);
    assert.notEqual(items[3].showId, items[0].showId);
  });
});

describe('apiListBase', () => {
  test('recognises /api/list/USER/PASS links', () => {
    const base = 'https://tv.example.invalid/api/list/user/pass';
    for (const url of [base, base + '/', base + '/m3u8', base + '/m3u8/', base + '?output=ts']) {
      assert.equal(lib.apiListBase(url), base, url);
    }
  });
  test('returns null for other links', () => {
    assert.equal(lib.apiListBase('http://tv.example.invalid/get.php?username=u&password=p&type=m3u_plus'), null);
    assert.equal(lib.apiListBase('https://tv.example.invalid/api/list/user/pass/m3u8/movies'), null);
  });
});

describe('xmlTime', () => {
  test('applies the time zone offset', () => {
    assert.equal(new Date(lib.xmlTime('20261207200000 +0100')).toISOString(), '2026-12-07T19:00:00.000Z');
    assert.equal(new Date(lib.xmlTime('20261207200000 -0530')).toISOString(), '2026-12-08T01:30:00.000Z');
  });
  test('treats a missing offset as UTC and allows missing seconds', () => {
    assert.equal(new Date(lib.xmlTime('202612072000')).toISOString(), '2026-12-07T20:00:00.000Z');
  });
  test('returns 0 for junk', () => assert.equal(lib.xmlTime('tomorrow'), 0));
});

describe('parseXmltv', () => {
  const now = Date.UTC(2026, 11, 7, 19, 30);
  const channels = [
    { id: 'a', name: 'News One HD', tvgId: 'News.One' },
    { id: 'b', name: 'Film Four', tvgId: '' },
    { id: 'c', name: 'No Listings', tvgId: '' },
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="news.one"><display-name>Something else</display-name></channel>
  <channel id="f4"><display-name lang="en">Film  Four</display-name><display-name>F4</display-name></channel>
  <programme start="20261207170000 +0000" stop="20261207180000 +0000" channel="news.one"><title>Long gone</title></programme>
  <programme start="20261207190000 +0000" stop="20261207200000 +0000" channel="NEWS.ONE"><title>Now &amp; Then</title><desc>Tonight&#39;s news</desc></programme>
  <programme start="20261207200000 +0000" stop="20261207210000 +0000" channel="f4"><title><![CDATA[Late <Film>]]></title></programme>
  <programme start="20261207190000 +0000" stop="20261207200000 +0000" channel="f4"><title>Early</title></programme>
  <programme start="20261210200000 +0000" stop="20261210210000 +0000" channel="f4"><title>Too far ahead</title></programme>
  <programme start="20261207190000 +0000" stop="20261207200000 +0000" channel="unknown"><title>Not ours</title></programme>
</tv>`;
  const titles = guide => Object.fromEntries(Object.entries(guide).map(([id, list]) => [id, list.map(p => p.title)]));
  const want = { a: ['Now & Then'], b: ['Early', 'Late <Film>'] };

  test('matches by guide id or display name and keeps the next 36 hours, sorted', async () => {
    const guide = await lib.parseXmltv(webStream(xml), channels, now);
    assert.deepEqual(titles(guide), want);
    assert.equal(guide.a[0].desc, "Tonight's news");
    assert.equal(guide.a[0].start, Date.UTC(2026, 11, 7, 19));
  });

  test('reads gzipped guides', async () => {
    assert.deepEqual(titles(await lib.parseXmltv(webStream(zlib.gzipSync(xml)), channels, now)), want);
  });

  test('copes with tags split across network chunks', async () => {
    const bytes = Buffer.from(xml);
    const stream = new ReadableStream({
      start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.subarray(i, i + 7)); c.close(); },
    });
    assert.deepEqual(titles(await lib.parseXmltv(stream, channels, now)), want);
  });

  test('also reads a Node stream, as the public DNS download gives', async () => {
    const { Readable } = require('node:stream');
    assert.deepEqual(titles(await lib.parseXmltv(Readable.from([zlib.gzipSync(xml)]), channels, now)), want);
  });

  test('an empty body gives an empty guide', async () => {
    assert.deepEqual(await lib.parseXmltv(webStream(''), channels, now), {});
  });
});

describe('looseKeys', () => {
  const shared = (a, b) => lib.looseKeys(a).some(k => lib.looseKeys(b).includes(k));

  test('a provider name and a free guide id meet', () => {
    assert.ok(shared('US| A&E HD', 'A and E HD East us2'));
    assert.ok(shared('Animal Planet ᴴᴰ', 'Animal Planet HD us2'));
    assert.ok(shared('HBO', 'HBO East us2'));
  });

  test('keeps channels apart that only look alike', () => {
    assert.ok(!shared('AMC+', 'AMC HD us2'));
    assert.ok(!shared('AMC', 'AMC+ us2'));
    assert.ok(!shared('HBO West', 'HBO East us2'));
    assert.ok(!shared('HBO', 'HBO Pacific us2'));
    assert.ok(!shared('HBO 2', 'HBO East us2'));
    assert.deepEqual(lib.looseKeys('Animal Planet (Pacific)'), ['animalplanetwest']);
  });

  test('names with nothing left give no keys', () => {
    assert.deepEqual(lib.looseKeys('HD'), []);
    assert.deepEqual(lib.looseKeys(''), []);
  });
});

describe('abroad', () => {
  test('spots channels from other countries by name or category', () => {
    assert.equal(lib.abroad({ name: 'Discovery', group: 'UK| Documentary' }), true);
    assert.equal(lib.abroad({ name: 'IN: Star Plus', group: 'Asia' }), true);
    assert.equal(lib.abroad({ name: 'A&E', group: 'USA| Entertainment' }), false);
    assert.equal(lib.abroad({ name: 'TVA Montreal', group: 'Canada French' }), false);
  });
});

describe('parseXmltv with free guides', () => {
  const now = Date.UTC(2026, 11, 7, 19, 30);
  const show = (ch, title) => `<programme start="20261207190000 +0000" stop="20261207200000 +0000" channel="${ch}"><title>${title}</title></programme>`;
  const guideXml = (chans, progs) => `<?xml version="1.0"?><tv>${chans.map(([id, name]) =>
    `<channel id="${id}">${name ? `<display-name>${name}</display-name>` : ''}</channel>`).join('')}${progs.join('')}</tv>`;
  const us = guideXml(
    [['A.and.E.HD.East.us2', 'A&amp;E HD East'], ['AMC.HD.us2'], ['AMC+.us2'], ['HBO.East.us2'], ['HBO.Pacific.us2'], ['Discovery.HD.us2']],
    [show('A.and.E.HD.East.us2', 'Storage Wars'), show('AMC.HD.us2', 'Mad Men'), show('AMC+.us2', 'Plus Only'),
      show('HBO.East.us2', 'East Film'), show('HBO.Pacific.us2', 'West Film'), show('Discovery.HD.us2', 'US Discovery')]);
  const ca = guideXml([['CBC.Toronto.ca2'], ['A.and.E.ca2']], [show('CBC.Toronto.ca2', 'The National'), show('A.and.E.ca2', 'Canadian A&amp;E')]);
  const channels = [
    { id: 'ae', name: 'US| A&E HD', group: 'USA| Entertainment' },
    { id: 'amc', name: 'AMC', group: 'USA' },
    { id: 'amcp', name: 'AMC+', group: 'USA' },
    { id: 'hbo', name: 'HBO', group: 'USA' },
    { id: 'hbow', name: 'HBO West', group: 'USA' },
    { id: 'ukd', name: 'Discovery', group: 'UK| Documentary' },
    { id: 'cbc', name: 'CBC Toronto HD', group: 'Canada' },
  ];
  const titles = guide => Object.fromEntries(Object.entries(guide).map(([id, list]) => [id, list.map(p => p.title)]));

  test('matches by loose name, guide by guide, without overwriting', async () => {
    const claimed = new Set();
    const first = await lib.parseXmltv(webStream(zlib.gzipSync(us)), channels, now, { loose: true, claimed });
    assert.deepEqual(titles(first), { ae: ['Storage Wars'], amc: ['Mad Men'], amcp: ['Plus Only'], hbo: ['East Film'], hbow: ['West Film'] });
    const second = await lib.parseXmltv(webStream(ca), channels, now, { loose: true, claimed });
    assert.deepEqual(titles(second), { cbc: ['The National'] });
    assert.deepEqual([...claimed].sort(), ['ae', 'amc', 'amcp', 'cbc', 'hbo', 'hbow']);
  });

  test('without loose, only exact names match', async () => {
    assert.deepEqual(titles(await lib.parseXmltv(webStream(us), channels, now)), {});
  });

  test("a channel's own tvg-id beats a name match listed earlier", async () => {
    const xml = guideXml([['f4', 'Film Four'], ['ff.id', 'Something else']], [show('f4', 'By name'), show('ff.id', 'By id')]);
    const guide = await lib.parseXmltv(webStream(xml), [{ id: 'x', name: 'Film Four', tvgId: 'FF.id' }], now);
    assert.deepEqual(titles(guide), { x: ['By id'] });
  });
});

describe('yearOf', () => {
  test('takes the last year in the name', () => {
    assert.equal(lib.yearOf('Blade Runner 2049 (2017)'), 2017);
    assert.equal(lib.yearOf('2001: A Space Odyssey (1968)'), 1968);
    assert.equal(lib.yearOf('Movies 2025'), 2025);
  });
  test('returns 0 when there is no year', () => {
    assert.equal(lib.yearOf('Action'), 0);
    assert.equal(lib.yearOf('Room 237x'), 0);
  });
  test('ignores numbers too far in the future to be a year', () => {
    assert.equal(lib.yearOf('Blade Runner 2049'), 0);
    assert.equal(lib.yearOf('Movies 2099'), 0);
  });
});

describe('sortTitles', () => {
  const list = ['The Zebra (2020)', 'apple (1999)', 'Éclair (2024)', 'A Bridge (2024)', '"Quoted" (2010)', 'Movie 10', 'Movie 9', 'No year']
    .map(name => ({ name }));
  const names = l => l.map(i => i.name);

  test('A to Z ignores case, accents, leading articles and punctuation, and counts numbers', () => {
    assert.deepEqual(names(lib.sortTitles(list, 'az')),
      ['apple (1999)', 'A Bridge (2024)', 'Éclair (2024)', 'Movie 9', 'Movie 10', 'No year', '"Quoted" (2010)', 'The Zebra (2020)']);
  });
  test('newest first keeps the provider order within a year and puts undated titles last', () => {
    assert.deepEqual(names(lib.sortTitles(list, 'year')),
      ['Éclair (2024)', 'A Bridge (2024)', 'The Zebra (2020)', '"Quoted" (2010)', 'apple (1999)', 'Movie 10', 'Movie 9', 'No year']);
  });
  test('recently added keeps the provider order', () => {
    assert.equal(lib.sortTitles(list, 'added'), list);
  });
  test('newest first can take the year from elsewhere, such as the category', () => {
    const films = [{ name: 'Old', group: 'Movies 1990' }, { name: 'New', group: 'Movies 2025' }, { name: 'Mid (2005)', group: 'Movies 2025' }];
    const year = i => lib.yearOf(i.name) || lib.yearOf(i.group);
    assert.deepEqual(names(lib.sortTitles(films, 'year', year)), ['New', 'Mid (2005)', 'Old']);
  });
});

describe('sortGroups', () => {
  test('named categories A to Z, then years newest first, then Other', () => {
    const groups = ['Movies 2025', 'Other', 'Movies 1978', 'Comedy', 'Movies 2026', 'action', 'Movies 2021'].map(name => ({ name, count: 1 }));
    assert.deepEqual(lib.sortGroups(groups).map(g => g.name),
      ['action', 'Comedy', 'Movies 2026', 'Movies 2025', 'Movies 2021', 'Movies 1978', 'Other']);
  });
});

describe('apiGuideUrl', () => {
  test('points /api/list/USER/PASS links at their 48-hour guide', () => {
    for (const url of ['https://tv.example.invalid/api/list/user/pass', 'https://tv.example.invalid/api/list/user/pass/m3u8']) {
      assert.equal(lib.apiGuideUrl(url), 'https://tv.example.invalid/api/epg/user/pass/lite.xml.gz');
    }
  });
  test('gives nothing for other links', () => {
    assert.equal(lib.apiGuideUrl('http://tv.example.invalid/get.php?username=u&password=p'), '');
  });
});

describe('apiGuideUrls', () => {
  test('gives the 48-hour guide, then the 7-day guide', () => {
    assert.deepEqual(lib.apiGuideUrls('https://tv.example.invalid/api/list/someone/secret/m3u8'),
      ['https://tv.example.invalid/api/epg/someone/secret/lite.xml.gz', 'https://tv.example.invalid/api/epg/someone/secret/full.xml.gz']);
    assert.deepEqual(lib.apiGuideUrls('https://tv.example.invalid/get.php?username=a'), []);
  });
});

describe('describeSports', () => {
  const NOW = Date.UTC(2026, 11, 9, 14);           // 9 December 2026
  const day = (y, m, d) => Date.UTC(y, m - 1, d);
  const describe1 = (name, group = 'NBA', others = []) => lib.describeSports([{ name, group }, ...others], NOW)[0];

  test('finds the day in the usual shapes and takes it out of the title', () => {
    const cases = [
      ['NBA 2026-12-08 Toronto Raptors vs Boston Celtics', day(2026, 12, 8), 'Toronto Raptors vs Boston Celtics'],
      ['Raptors vs Celtics 2026.12.08', day(2026, 12, 8), 'Raptors vs Celtics'],
      ['Raptors vs Celtics 20261208', day(2026, 12, 8), 'Raptors vs Celtics'],
      ['Raptors vs Celtics (Dec 7, 2026)', day(2026, 12, 7), 'Raptors vs Celtics'],
      ['Raptors vs Celtics - 7th December 2026', day(2026, 12, 7), 'Raptors vs Celtics'],
      ['Raptors vs Celtics | 7 Dec', day(2026, 12, 7), 'Raptors vs Celtics'],
      ['Raptors vs Celtics 12/07/2026', day(2026, 12, 7), 'Raptors vs Celtics'],
    ];
    for (const [name, when, title] of cases) {
      const s = describe1(name);
      assert.equal(s.when, when, name);
      assert.equal(s.title, title, name);
    }
  });

  test('a day with no year is the most recent one, allowing two weeks ahead', () => {
    assert.equal(describe1('Lakers vs Suns Dec 15').when, day(2026, 12, 15));
    assert.equal(describe1('Lakers vs Suns Dec 25').when, day(2025, 12, 25));
  });

  test('day or month first is decided by the dates that tell', () => {
    const list = [{ name: 'A vs B 13.08.2026', group: 'X' }, { name: 'C vs D 07.12.2026', group: 'X' }];
    lib.describeSports(list, NOW);
    assert.equal(list[0].when, day(2026, 8, 13));
    assert.equal(list[1].when, day(2026, 12, 7));
    const us = [{ name: 'A vs B 08/13/2026', group: 'X' }, { name: 'C vs D 12/07/2026', group: 'X' }];
    lib.describeSports(us, NOW);
    assert.equal(us[1].when, day(2026, 12, 7));
    // Dots with nothing telling: day first.
    assert.equal(describe1('C vs D 06.12.26').when, day(2026, 12, 6));
  });

  test('leaves names without a date, and words that only look like months, alone', () => {
    for (const name of ['Mayweather vs Pacquiao', 'March Madness Final 2026', 'UFC 310: Pantoja vs Asakura', 'Super Bowl LX']) {
      const s = describe1(name, 'Fights');
      assert.equal(s.when, 0, name);
      assert.equal(s.title, name, name);
    }
    assert.equal(describe1('Game on 2026-02-30').when, 0);   // no such day
  });

  test('drops a league name the card shows anyway', () => {
    assert.equal(describe1('NBA: Raptors vs Celtics').title, 'Raptors vs Celtics');
    assert.equal(describe1('NBA Raptors vs Celtics').title, 'Raptors vs Celtics');
    assert.equal(describe1('UFC 310: Pantoja vs Asakura', 'UFC').title, 'UFC 310: Pantoja vs Asakura');
    assert.equal(describe1('NBA', 'NBA').title, 'NBA');
  });

  test('the provider category is the league, or the name prefix when everything shares one category', () => {
    const one = [
      { name: 'NBA | Raptors vs Celtics', group: 'Sports' },
      { name: 'NBA | Lakers vs Suns', group: 'Sports' },
      { name: 'NFL | Bills vs Chiefs', group: 'Sports' },
    ];
    lib.describeSports(one, NOW);
    assert.deepEqual(one.map(i => [i.league, i.title]), [['NBA', 'Raptors vs Celtics'], ['NBA', 'Lakers vs Suns'], ['Sports', 'NFL | Bills vs Chiefs']]);
    const filed = [{ name: 'NBA | Raptors vs Celtics', group: 'Basketball' }, { name: 'NBA | Lakers vs Suns', group: 'Hoops' }];
    lib.describeSports(filed, NOW);
    assert.deepEqual(filed.map(i => i.league), ['Basketball', 'Hoops']);
  });
});

describe('sortSports', () => {
  const NOW = Date.UTC(2026, 11, 9, 14);
  const list = [
    { name: 'old', title: 'Old game', when: Date.UTC(2026, 11, 1) },
    { name: 'undated', title: 'Classic fight', when: 0 },
    { name: 'next week', title: 'Big game', when: Date.UTC(2026, 11, 16) },
    { name: 'new', title: 'Another game', when: Date.UTC(2026, 11, 8) },
    { name: 'later', title: 'Final', when: Date.UTC(2026, 11, 20) },
  ];
  test('latest games first, then undated ones, then games to come, soonest first', () => {
    assert.deepEqual(lib.sortSports(list, 'date', NOW).map(i => i.name), ['new', 'old', 'undated', 'next week', 'later']);
  });
  test('A to Z by title, and the provider order otherwise', () => {
    assert.deepEqual(lib.sortSports(list, 'az', NOW).map(i => i.title), ['Another game', 'Big game', 'Classic fight', 'Final', 'Old game']);
    assert.equal(lib.sortSports(list, 'added', NOW), list);
  });
});

describe('isSportsCategory', () => {
  test('knows sports categories from others', () => {
    for (const name of ['USA | SPORTS', 'CA| TSN', 'NBA PASS', 'PPV EVENTS', 'US| ESPN+', 'UK| Sky Sports', 'NFL Sunday Ticket']) assert.ok(lib.isSportsCategory(name), name);
    for (const name of ['US| NEWS', 'Kids', 'ENTERTAINMENT', 'CA| Movies', 'Other']) assert.ok(!lib.isSportsCategory(name), name);
  });
});

describe('recently added', () => {
  const { noteAdded, newestAdded } = require('../src/lib');
  test('the first load counts nothing as new', () => {
    assert.deepEqual(noteAdded(null, ['a', 'b'], 1000), { a: 0, b: 0 });
  });
  test('titles not seen before count as added now; titles that left keep their date', () => {
    const known = { a: 0, b: 500 };
    assert.deepEqual(noteAdded(known, ['a', 'c'], 2000), { a: 0, b: 500, c: 2000 });
    assert.deepEqual(known, { a: 0, b: 500 }, 'the old record is not changed');
  });
  test('newest first, only titles still there, at most the limit', () => {
    const added = { old: 0, x: 300, y: 900, gone: 1200, z: 600 };
    const find = id => (id === 'gone' ? null : { id });
    assert.deepEqual(newestAdded(added, find).map(i => i.id), ['y', 'z', 'x']);
    assert.deepEqual(newestAdded(added, find, 2).map(i => i.id), ['y', 'z']);
    assert.deepEqual(newestAdded(null, find), []);
  });
});
