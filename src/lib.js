// Pure parsing helpers: M3U playlists, series detection and XMLTV guides.
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable } = require('stream');

const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function parseEpisode(name) {
  const m = name.match(/^(.*?)[\s._-]*(?<![a-z0-9])S(\d{1,2})[\s._-]*E(\d{1,4})\b(.*)$/i)
    || name.match(/^(.*?)[\s._-]+(\d{1,2})x(\d{2,3})\b(.*)$/i);
  if (!m) return null;
  return { show: m[1].replace(/[\s._:|-]+$/, '').trim(), season: +m[2], episode: +m[3] };
}

function classify(name, url, forced) {
  if (forced) return forced;
  const path = url.split('?')[0].toLowerCase();
  if (path.includes('/series/')) return 'series';
  if (path.includes('/movie/') || path.includes('/movies/')) return 'movie';
  if (parseEpisode(name)) return 'series';
  if (/\.(mp4|mkv|avi|m4v|mov)$/.test(path)) return 'movie';
  return 'live';
}

function parseM3U(text, forced) {
  const entries = [];
  let epg = '', info = null, extGroup = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      const m = line.match(/(?:x-tvg-url|url-tvg)="([^"]*)"/i);
      if (m) epg = m[1].split(',')[0].trim();
    } else if (line.startsWith('#EXTINF')) {
      const attrs = {};
      const rest = line.replace(/([\w-]+)="([^"]*)"/g, (_, k, v) => { attrs[k.toLowerCase()] = v; return ''; });
      const comma = rest.indexOf(',');
      info = { attrs, name: (comma >= 0 ? rest.slice(comma + 1) : '').trim() || attrs['tvg-name'] || 'Untitled' };
    } else if (line.startsWith('#EXTGRP:')) {
      extGroup = line.slice(8).trim();
    } else if (!line.startsWith('#')) {
      if (info && /^https?:\/\//i.test(line)) {
        const { name, attrs } = info;
        const kind = classify(name, line, forced);
        const e = {
          kind, name, url: line,
          logo: /^https?:\/\//i.test(attrs['tvg-logo'] || '') ? attrs['tvg-logo'] : '',
          group: attrs['group-title'] || extGroup || 'Other',
          tvgId: attrs['tvg-id'] || '',
        };
        if (kind === 'series') {
          const ep = parseEpisode(name);
          e.show = (ep && ep.show) || name;
          e.season = ep ? ep.season : 1;
          e.episode = ep ? ep.episode : 0;
        }
        entries.push(e);
      }
      info = null; extGroup = '';
    }
  }
  return { entries, epg };
}

// Stable ids that do not depend on the URL, so favourites survive a password change.
function buildLibrary(entries) {
  const seenUrl = new Set(), seenId = new Map(), items = [];
  for (const e of entries) {
    if (seenUrl.has(e.url)) continue;
    seenUrl.add(e.url);
    const key = e.kind === 'series' ? `series|${norm(e.show)}|${e.season}|${e.episode}|${e.name}` : `${e.kind}|${e.name}|${e.group}`;
    const n = seenId.get(key) || 0;
    seenId.set(key, n + 1);
    const item = { ...e, id: hash(n ? `${key}|${n}` : key) };
    if (item.kind === 'series') item.showId = hash('show|' + (item.show.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || item.show));
    items.push(item);
  }
  return items;
}

const decodeXml = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (all, c) => {
    if (c[0] === '#') {
      const n = c[1] === 'x' || c[1] === 'X' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[c.toLowerCase()];
  }).trim();

function xmlTime(s) {
  const m = String(s).match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*([+-]\d{4})?/);
  if (!m) return 0;
  let t = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (m[7]) t -= (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3)) * 60000;
  return t;
}

// Streams an XMLTV (optionally gzipped) body and keeps only the next 36 hours for known channels.
// Looser names, for guides that are not the provider's own: "A&E (East) US" and the guide id
// "A.and.E.HD.East.us2" both give "aande". East is the usual feed, so a name without West also
// gets a key without East; Pacific counts as West.
const NAME_NOISE = new Set(['hd', 'fhd', 'uhd', 'sd', '4k', 'us', 'usa', 'ca', 'can', 'us2', 'ca2', 'feed', 'national']);
function looseKeys(name) {
  const words = String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/\+/g, ' plus ')
    .split(/[^a-z0-9]+/).filter(Boolean)
    .map(w => (w === 'pacific' ? 'west' : w))
    .filter(w => !NAME_NOISE.has(w));
  if (!words.length) return [];
  const key = words.join('');
  if (words.includes('west')) return [key];
  const usual = words.filter(w => w !== 'east').join('');
  return usual && usual !== key ? [key, usual] : [key];
}

// Channels whose name or category points at another country, so a US or Canadian guide that
// only matches by name would show the wrong listings: "UK| Discovery" is not the US Discovery.
const ABROAD = new Set(['uk', 'gb', 'ie', 'au', 'nz', 'mx', 'br', 'pt', 'nl', 'de', 'es', 'it', 'in', 'pk', 'ph', 'ar',
  'british', 'irish', 'australia', 'australian', 'mexico', 'brazil', 'brasil', 'india', 'indian', 'pakistan',
  'philippines', 'arab', 'arabic', 'africa', 'african', 'caribbean', 'latino', 'latin', 'spanish', 'espanol',
  'portuguese', 'german', 'italian']);
const abroad = c => `${c.name} ${c.group || ''}`.toLowerCase().split(/[^a-z0-9]+/).some(w => ABROAD.has(w));

// options.loose: also match channels by looseKeys (only for guides that are not the provider's).
// options.claimed: ids that already have listings from an earlier guide; they are skipped here, and
// the ids this guide gives listings to are added. A channel takes its listings from one guide
// channel: one with its own tvg-id first, then an exact name, then a loose name.
async function parseXmltv(webStream, channels, now = Date.now(), { loose = false, claimed = new Set() } = {}) {
  const byTvg = new Map(), byName = new Map(), byLoose = new Map();
  const add = (map, k, id) => { const l = map.get(k); if (l) l.push(id); else map.set(k, [id]); };
  for (const c of channels) {
    if (claimed.has(c.id)) continue;
    if (c.tvgId) add(byTvg, c.tvgId.toLowerCase(), c.id);
    add(byName, norm(c.name), c.id);
    if (loose && !abroad(c)) for (const k of looseKeys(c.name)) add(byLoose, k, c.id);
  }
  const targets = new Map(), owner = new Map();   // guide channel -> items; item -> [guide channel, rank]
  const claim = (id, item, rank) => {
    const was = owner.get(item);
    if (was && was[1] >= rank) return;
    if (was) targets.get(was[0]).delete(item);
    owner.set(item, [id, rank]);
    if (!targets.has(id)) targets.set(id, new Set());
    targets.get(id).add(item);
  };
  const guide = {};

  // A fetch() body (web stream) or a Node stream.
  let source = typeof webStream.getReader === 'function' ? Readable.fromWeb(webStream) : webStream;
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) return guide;
  async function* all() {
    yield first.value;
    for (let r = await iterator.next(); !r.done; r = await iterator.next()) yield r.value;
  }
  let stream = Readable.from(all());
  if (first.value[0] === 0x1f && first.value[1] === 0x8b) {
    const gz = zlib.createGunzip();
    stream.on('error', e => gz.destroy(e));
    stream = stream.pipe(gz);
  }

  const decoder = new TextDecoder('utf-8');
  const block = /<(channel|programme)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let buf = '';
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let last = 0, m;
    block.lastIndex = 0;
    while ((m = block.exec(buf))) {
      last = block.lastIndex;
      const [, tag, attrText, body = ''] = m;
      const attr = k => { const a = attrText.match(new RegExp(`\\b${k}=(?:"([^"]*)"|'([^']*)')`)); return a ? decodeXml(a[1] ?? a[2]) : ''; };
      if (tag === 'channel') {
        const rawId = attr('id'), id = rawId.toLowerCase();
        const names = [...body.matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)].map(d => decodeXml(d[1]));
        for (const item of byTvg.get(id) || []) claim(id, item, 3);
        for (const name of names) {
          for (const item of byName.get(norm(name)) || []) claim(id, item, 2);
        }
        if (loose) {
          // Guide ids like "A.and.E.HD.East.us2" read as names too.
          for (const name of [...names, rawId.replace(/\./g, ' ')]) {
            for (const k of looseKeys(name)) for (const item of byLoose.get(k) || []) claim(id, item, 1);
          }
        }
      } else {
        const ch = attr('channel').toLowerCase();
        const named = targets.get(ch), direct = byTvg.get(ch);
        if (!named && !direct) continue;
        const start = xmlTime(attr('start')), stop = xmlTime(attr('stop'));
        if (!start || stop < now - 3600000 || start > now + 36 * 3600000) continue;
        const text = t => { const x = body.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return x ? decodeXml(x[1]) : ''; };
        const programme = { start, stop, title: text('title') || 'Untitled', desc: text('desc').slice(0, 400) };
        const give = item => (guide[item] ||= []).push(programme);
        if (named) named.forEach(give);
        // Listings for a channel's own tvg-id count even without a <channel> entry, unless that
        // channel was matched by name to another one.
        if (direct) for (const item of direct) if (!owner.has(item)) give(item);
      }
    }
    buf = buf.slice(last);
    if (buf.length > 5e6) buf = buf.slice(-1e6);
  }
  for (const [item, list] of Object.entries(guide)) { list.sort((a, b) => a.start - b.start); claimed.add(item); }
  return guide;
}

// Links shaped like https://host/api/list/USER/PASS publish movies and shows as separate playlists.
function apiListBase(url) {
  const m = url.match(/^(https?:\/\/[^/]+\/api\/list\/[^/?#]+\/[^/?#]+)(?:\/m3u8)?\/?(?:\?.*)?$/i);
  return m ? m[1] : null;
}

// The last plausible year in a name: "Blade Runner 2049" has none.
function yearOf(name) {
  const latest = new Date().getFullYear() + 1;
  const years = (String(name || '').match(/\b(19\d\d|20\d\d)\b/g) || []).map(Number).filter(y => y <= latest);
  return years.length ? years[years.length - 1] : 0;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
// Sort key for A to Z: ignores a leading "The", "A" or "An" and leading punctuation.
const titleKey = name => String(name || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/^(the|a|an)\s+/i, '');

// Sorts movies or shows. 'added' keeps the provider's order, which is usually newest additions first.
function sortTitles(list, sort, year = i => yearOf(i.name)) {
  if (sort === 'az') {
    const keyed = list.map(i => [titleKey(i.name), i]);
    keyed.sort((a, b) => collator.compare(a[0], b[0]));
    return keyed.map(k => k[1]);
  }
  if (sort === 'year') {
    const keyed = list.map((i, n) => [year(i) || 0, n, i]);
    keyed.sort((a, b) => (b[0] - a[0]) || (a[1] - b[1]));
    return keyed.map(k => k[2]);
  }
  return list;
}

// Categories for movies and shows: named ones A to Z, then year ones newest first, then "Other".
function sortGroups(groups) {
  const rank = g => g.name === 'Other' ? 2 : yearOf(g.name) ? 1 : 0;
  return [...groups].sort((a, b) => (rank(a) - rank(b)) || (yearOf(b.name) - yearOf(a.name)) || collator.compare(a.name, b.name));
}

// ---------- sports replays ----------
// Apollo-style providers publish sports replays as a list of their own (/m3u8/events). Names often
// carry the day the game was played, in one of several shapes. The date sorts the list and labels
// the cards, and is taken out of the title shown.
const MONTH_NUM = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\.?';
const ORD = '(?:st|nd|rd|th)?';
const month = word => MONTH_NUM[word.slice(0, 3).toLowerCase()];
const DATE_SHAPES = [
  // 2026-12-08, 2026.12.08, 2026/12/08
  { re: /(?<!\d)(20\d\d)[-./](\d{1,2})[-./](\d{1,2})(?!\d)/, get: m => [+m[1], +m[2], +m[3]] },
  // 20261208
  { re: /(?<!\d)(20\d\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/, get: m => [+m[1], +m[2], +m[3]] },
  // 8 Dec 2026, 8th December, 2026, 08 Dec
  { re: new RegExp(`(?<![\\p{L}\\d])(\\d{1,2})${ORD}[\\s.-]+${MONTH}(?!\\p{L})(?:[\\s.,-]+(20\\d\\d)(?!\\d))?`, 'iu'), get: m => [+m[3] || 0, month(m[2]), +m[1]] },
  // Dec 8 2026, December 8th, 2026, Dec 8
  { re: new RegExp(`(?<!\\p{L})${MONTH}[\\s.-]+(\\d{1,2})${ORD}(?![\\p{L}\\d])(?:[\\s.,-]+(20\\d\\d)(?!\\d))?`, 'iu'), get: m => [+m[3] || 0, month(m[1]), +m[2]] },
  // 12/08/2026, 08.12.2026, 08-12-26: whether the day or the month comes first is decided for the whole list
  { re: /(?<![\d./-])(\d{1,2})([-./])(\d{1,2})\2(20\d\d|\d\d)(?![\d./-])/, pair: true },
];

// A calendar day as a UTC timestamp, or 0 if there is no such day.
function calendarDay(y, m, d) {
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  return y >= 2000 && back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? t : 0;
}

const SEP = '|:•·–—-';
const tidyTitle = s => s.replace(/[[(]\s*[\])]/g, ' ')
  .replace(new RegExp(`\\s*[${SEP}](?:\\s*[${SEP}])+\\s*`, 'g'), ' - ')
  .replace(new RegExp(`^[\\s,.${SEP}]+|[\\s,${SEP}]+$`, 'g'), '')
  .replace(/\s+/g, ' ').trim();

// Adds to each sports replay: when (the day it was played, as a UTC timestamp, or 0), title (the
// name without the date) and league (the provider's category, or when the provider files them all
// under one category, the name's own prefix, as in "NBA | Raptors vs Celtics").
function describeSports(list, now = Date.now()) {
  const found = list.map(i => {
    for (const shape of DATE_SHAPES) { const m = shape.re.exec(i.name); if (m) return { shape, m }; }
    return null;
  });
  let dayFirst = 0, monthFirst = 0, dots = 0, pairs = 0;
  for (const f of found) {
    if (!f || !f.shape.pair) continue;
    const a = +f.m[1], b = +f.m[3];
    if (a > 12 && b <= 12) dayFirst++;
    else if (b > 12 && a <= 12) monthFirst++;
    pairs++;
    if (f.m[2] === '.') dots++;
  }
  // Without a telling date, dots mean day first (08.12.2026) and slashes month first (12/08/2026).
  const dmy = dayFirst > monthFirst || (dayFirst === monthFirst && dots * 2 > pairs);

  const groups = new Set(list.map(i => i.group));
  const oneGroup = groups.size <= 1 || (groups.size > 20 && groups.size > list.length / 2);
  const prefixOf = name => {
    const m = name.match(/^\s*([^|:–—]{2,24}?)\s*(?:\||:|–|—|\s-\s)/);
    return m && /\p{L}/u.test(m[1]) ? m[1].trim() : '';
  };
  const prefixCount = new Map();
  if (oneGroup) for (const i of list) { const p = prefixOf(i.name); if (p) prefixCount.set(p, (prefixCount.get(p) || 0) + 1); }

  list.forEach((i, n) => {
    const f = found[n];
    let when = 0, title = i.name;
    if (f) {
      let y, m, d;
      if (f.shape.pair) {
        const a = +f.m[1], b = +f.m[3];
        y = f.m[4].length === 2 ? 2000 + +f.m[4] : +f.m[4];
        [m, d] = dmy ? [b, a] : [a, b];
      } else [y, m, d] = f.shape.get(f.m);
      // No year in the name: the most recent such day, allowing two weeks ahead for upcoming games.
      if (!y) {
        y = new Date(now).getUTCFullYear();
        if (Date.UTC(y, m - 1, d) > now + 14 * 86400000) y--;
      }
      when = y <= new Date(now).getUTCFullYear() + 1 ? calendarDay(y, m, d) : 0;
      if (when) title = `${i.name.slice(0, f.m.index)} ${i.name.slice(f.m.index + f.m[0].length)}`;
    }
    const prefix = oneGroup && prefixOf(i.name);
    const league = prefix && prefixCount.get(prefix) > 1 ? prefix : i.group;
    title = tidyTitle(title);
    // "NBA: Raptors vs Celtics" in the NBA reads "Raptors vs Celtics"; "UFC 310: ..." stays whole.
    const lead = title.match(new RegExp(`^(.{2,24}?)\\s*[${SEP}]\\s*(.+)$`));
    if (lead && lead[1].toLowerCase() === league.toLowerCase()) title = lead[2];
    // "NBA Raptors vs Celtics" also loses a league written in capitals, unless a number follows.
    else if (/^[A-Z0-9]{2,8}$/.test(league) && title.startsWith(league + ' ') && /^\p{L}/u.test(title.slice(league.length + 1))) title = title.slice(league.length + 1);
    Object.assign(i, { when, title: title || i.name, league });
  });
  return list;
}

// Sports replays: 'date' puts the latest games first, then those without a date (in the provider's
// order), then games still to come, soonest first. 'az' goes by title; 'added' keeps the provider's order.
function sortSports(list, sort, now = Date.now()) {
  if (sort === 'az') return sortTitles(list.map(i => ({ name: i.title || i.name, i })), 'az').map(x => x.i);
  if (sort !== 'date') return list;
  const rank = i => (!i.when ? 1 : i.when > now + 86400000 ? 2 : 0);
  const keyed = list.map((i, n) => [rank(i), i.when || 0, n, i]);
  keyed.sort((a, b) => (a[0] - b[0]) || (a[0] === 2 ? a[1] - b[1] : b[1] - a[1]) || (a[2] - b[2]));
  return keyed.map(k => k[3]);
}

// Live TV categories that are about sport, for the Sports page's "Live" list.
const SPORT_WORDS = /\b(sports?|nba|nfl|nhl|mlb|mls|ncaa[fb]?|ufc|ppv|wwe|aew|espn\d?|tsn\d?|sportsnet|dazn|bein|golf|tennis|cricket|rugby|soccer|football|f1|formula ?1|nascar|motogp|boxing|fight|epl|premier league|la ?liga|serie a|bundesliga|ligue 1|uefa|fifa|olympics?|racing|events?)\b/i;
const isSportsCategory = name => SPORT_WORDS.test(String(name || '').replace(/[_|]+/g, ' '));

// The same providers publish a 48-hour guide beside the lists; their playlists do not name it.
function apiGuideUrl(url) {
  return apiGuideUrls(url)[0] || '';
}
// Both of the guides such providers publish: 48 hours, then 7 days.
function apiGuideUrls(url) {
  const base = apiListBase(url);
  if (!base) return [];
  const epg = base.replace(/\/api\/list\//i, '/api/epg/');
  return [epg + '/lite.xml.gz', epg + '/full.xml.gz'];
}

// When titles first turned up, for Recently added: { id: ms }. With nothing known yet, every id
// counts as already there (0). Otherwise ids not seen before count as added now. Ids that left
// the lists keep their entry, so one load that missed a list does not make them all new again.
function noteAdded(known, ids, now) {
  const out = known ? { ...known } : {};
  for (const id of ids) if (!(id in out)) out[id] = known ? now : 0;
  return out;
}
// The most recently added titles still in the library, newest first. find(id) returns the title
// or null.
function newestAdded(added, find, limit = 24) {
  const out = [];
  for (const [id] of Object.entries(added || {}).filter(([, at]) => at > 0).sort((a, b) => b[1] - a[1])) {
    const i = find(id);
    if (i && out.push(i) === limit) break;
  }
  return out;
}

module.exports = { describeSports, sortSports, isSportsCategory, looseKeys, abroad, apiGuideUrl, apiGuideUrls, parseM3U, buildLibrary, parseXmltv, parseEpisode, apiListBase, xmlTime, norm, yearOf, sortTitles, sortGroups, noteAdded, newestAdded };
