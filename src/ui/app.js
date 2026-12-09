const $ = s => document.querySelector(s);
const main = $('#main');

// All playlist text goes in through textContent, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

// replaceChildren that takes lists and skips empty parts, like el().
const fill = (node, ...children) => node.replaceChildren(...children.flat(3).filter(c => c !== null && c !== undefined && c !== false));

let toastTimer;
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5000);
}
window.addEventListener('unhandledrejection', e => toast(e.reason.message || String(e.reason)));

const picture = (src, extra = {}) => el('img', { src, loading: 'lazy', alt: '', onerror: e => e.target.remove(), ...extra });

// Line icons, drawn in the text colour. [path, filled]
const ICONS = {
  home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  live: ['M3 8h18v12H3zM8 3l4 5 4-5'],
  movie: ['M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4'],
  show: ['M3 5h18v11H3zM8 20h8M12 16v4'],
  sport: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3v18M5.6 5.6c3.2 3.2 3.2 9.6 0 12.8M18.4 5.6c-3.2 3.2-3.2 9.6 0 12.8'],
  search: ['M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM20 20l-4.8-4.8'],
  settings: ['M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4'],
  collapse: ['M11 17l-5-5 5-5M18 17l-5-5 5-5'],
  expand: ['M13 17l5-5-5-5M6 17l5-5-5-5'],
  left: ['M15 6l-6 6 6 6'],
  right: ['M9 6l6 6-6 6'],
  play: ['M7 4v16l13-8z', true],
  star: ['M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z'],
  starOn: ['M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z', true],
  downloads: ['M12 4v11M7 10l5 5 5-5M5 20h14'],
  download: ['M12 4v11M7 10l5 5 5-5M5 20h14'],
  check: ['M5 12.5l4.5 4.5L19 7'],
};
function icon(name) {
  const SVG = 'http://www.w3.org/2000/svg';
  const [d, filled] = ICONS[name];
  const svg = document.createElementNS(SVG, 'svg');
  const attrs = filled ? { fill: 'currentColor' }
    : { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true', ...attrs })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function art(item, className) {
  const initials = cleanName(item.name).split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const box = el('div', { className, 'data-id': item.id }, el('span', { className: 'initials' }, initials));
  if (item.logo) box.append(picture(item.logo));
  return box;
}

// Sports replays rarely come with pictures: a panel in the league's own colour with the league and
// the two sides. A wide picture from the provider covers it; a logo sits faintly behind the text.
function splitSides(title) {
  const m = String(title).replace(/^.*:\s+/, '').match(/^(.{1,40}?)\s+(vs\.?|v\.?|@)\s+(.{1,40})$/i);
  return m ? [m[1], m[2].replace('.', '').toLowerCase() === 'v' ? 'vs' : m[2].replace('.', ''), m[3]] : null;
}
function sportArt(item, className) {
  const league = item.league || item.group || 'Sports';
  const hue = [...league.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 3600, 7) % 360;
  const sides = splitSides(item.title || item.name);
  const box = el('div', { className: `${className} sportArt`, 'data-id': item.id, style: `--hue:${hue}` },
    el('span', { className: 'league' }, league),
    el('div', { className: 'match' }, sides ? [el('span', {}, sides[0]), el('small', {}, sides[1]), el('span', {}, sides[2])] : el('span', {}, item.title || item.name)));
  if (item.logo) box.append(picture(item.logo, { onload: e => e.target.classList.toggle('fit', e.target.naturalWidth < e.target.naturalHeight * 1.4) }));
  return box;
}

// The day a game was played. Days are kept as UTC midnight, so they are read in UTC.
function dayLabel(when, long = false) {
  const now = new Date();
  const days = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - when) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days === -1) return 'Tomorrow';
  const opts = { timeZone: 'UTC', month: long ? 'long' : 'short', day: 'numeric' };
  if (long || (days > 1 && days < 7)) opts.weekday = long ? 'long' : 'short';
  if (new Date(when).getUTCFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return new Date(when).toLocaleDateString([], opts);
}
const isUpcoming = item => item.when > Date.now() + 86400000;
const sportLine = item => [item.league, item.when ? (isUpcoming(item) ? `Coming ${dayLabel(item.when)}` : dayLabel(item.when)) : null].filter(Boolean).join(' · ');

// A sports replay on the Sports page: a wide tile that plays when clicked.
function sportCard(item) {
  const pic = sportArt(item, 'still');
  pic.append(el('span', { className: 'playIcon' }, icon('play')));
  if (item.progress) pic.append(el('div', { className: 'meter' }, bar(item.progress)));
  return el('div', { className: 'card wide sport' },
    el('button', { className: 'open', title: item.name, onclick: () => play(item.id) }, pic,
      el('div', { className: 'title' }, item.title || item.name), el('div', { className: 'sub' }, sportLine(item))),
    star(item));
}

// Posters found on TMDB in the background fill in cards that are already on screen.
api.onPosters(posters => {
  for (const [id, url] of Object.entries(posters)) {
    for (const box of document.querySelectorAll(`.poster[data-id="${CSS.escape(id)}"]`)) {
      if (!box.querySelector('img')) box.append(picture(url));
    }
  }
});
// Asks for the titles on screen to be looked up first.
function wantDetails(list) {
  const ids = list.filter(i => i && !i.logo && i.kind !== 'live' && i.kind !== 'sport').map(i => i.id);
  if (ids.length) api.want(ids);
}

function star(item) {
  const b = el('button', { className: 'star' + (item.fav ? ' on' : ''), title: 'Favourite', onclick: async e => {
    e.stopPropagation();
    item.fav = await api.favourite(item.id);
    b.textContent = item.fav ? '★' : '☆';
    b.classList.toggle('on', item.fav);
  } }, item.fav ? '★' : '☆');
  return b;
}

const bar = fraction => el('progress', { max: 1, value: fraction });
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const episodeCode = i => `S${i.season} E${i.episode}`;
// The year is shown on its own, so "Starfall (2026)" reads "Starfall".
const cleanName = name => name.replace(/\s*\((19|20)\d\d\)\s*$/, '') || name;

function open(item) {
  if (item.kind === 'show') return showPage(item.id);
  if (item.kind === 'movie') return detailsPage(item.id);
  return play(item.id);                 // channels, episodes and sports replays play straight away
}

// Starts a show where you left off, else at its first episode (as its page does).
async function playShow(id) {
  const show = await api.show(id);
  if (!show || !show.episodes.length) return;
  const started = [...show.episodes].reverse().find(e => e.progress);
  play((started || show.episodes[0]).id);
}

function card(item) {
  const sport = item.kind === 'sport';
  const poster = sport ? sportArt(item, 'poster') : art(item, 'poster');
  if (item.progress) poster.append(el('div', { className: 'meter' }, bar(item.progress)));
  const title = item.kind === 'series' ? item.show : sport ? item.title || item.name : cleanName(item.name);
  const sub = item.kind === 'series' ? episodeCode(item) : item.kind === 'show' ? `${item.count} episode${item.count === 1 ? '' : 's'}`
    : item.kind === 'live' ? 'Live' : sport ? sportLine(item) : item.year || '';
  // With the pointer on a movie or show: year, genre, rating and a Play button over the poster.
  const peekFacts = [item.year, ...(item.genres || []).slice(0, 1), item.rating ? `★ ${item.rating}` : null].filter(Boolean).join(' · ');
  const peek = (item.kind === 'movie' || item.kind === 'show') && el('div', { className: 'peek' },
    el('button', { className: 'peekPlay', title: `Play ${title}`, 'aria-label': `Play ${title}`,
      onclick: e => { e.stopPropagation(); if (item.kind === 'show') playShow(item.id); else play(item.id); } }, icon('play')),
    peekFacts && el('div', { className: 'peekFacts' }, peekFacts));
  return el('div', { className: 'card' },
    el('button', { className: 'open', title: item.name, onclick: () => open(item) },
      poster, el('div', { className: 'title' }, title), el('div', { className: 'sub' }, sub)),
    peek, star(item));
}

const timeLeft = s => s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m left` : `${Math.max(1, Math.round(s / 60))} min left`;

// A Continue watching card: a wide picture with a progress bar, the episode and the time left.
// Clicking it plays straight away.
function wideCard(item) {
  const sport = item.kind === 'sport';
  const title = sport ? item.title || item.name : cleanName(item.kind === 'series' ? item.show : item.name);
  const code = item.kind === 'series' ? (item.season || item.episode ? episodeCode(item) : 'Episode') : sport ? sportLine(item) : 'Movie';
  const pic = sport ? sportArt(item, 'still') : el('div', { className: 'still' });
  if (sport) { /* the league panel, or the provider's picture */ }
  else if (item.still) pic.append(picture(item.still));
  else pic.append(art(item, 'stillArt'));
  pic.append(el('span', { className: 'playIcon' }, icon('play')));
  if (item.progress) pic.append(el('div', { className: 'meter' }, bar(item.progress)));
  return el('div', { className: 'card wide', 'data-episode': item.episodeKey || '', 'data-code': code },
    el('button', { className: 'open', title: `Play ${item.name}`, onclick: () => play(item.id) }, pic,
      el('div', { className: 'line' }, el('span', { className: 'title' }, title), item.left ? el('span', { className: 'left' }, timeLeft(item.left)) : null),
      el('div', { className: 'sub ep' }, [code, item.episodeName].filter(Boolean).join(' · '))),
    el('button', { className: 'remove', title: 'Remove from continue watching', onclick: async e => {
      e.stopPropagation();
      await api.dismiss(item.id);
      homePage();
    } }, '✕'));
}

// Episode names and stills arrive from TMDB after Home is drawn.
api.onEpisodes(episodes => {
  for (const [key, e] of Object.entries(episodes)) {
    for (const c of document.querySelectorAll(`.card.wide[data-episode="${CSS.escape(key)}"]`)) {
      if (e.still) {
        const pic = c.querySelector('.still');
        pic.querySelectorAll(':scope > img, .stillArt').forEach(n => n.remove());
        pic.prepend(picture(e.still));
      }
      if (e.name) c.querySelector('.ep').textContent = `${c.dataset.code} · ${e.name}`;
    }
  }
});

let page = 'home';
let current = () => {};
let detail = null;             // { back: what was on screen before } while a show or movie page is open
let pendingGroup = null;       // { kind, group }: the category a page should open on (Sports links to live categories)

async function go(name, { group } = {}) {
  page = name;
  pendingGroup = group ? { kind: name, group } : null;
  detail = null;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.page === name));
  const summary = await api.summary();
  // With nothing set up, only Settings and anything already downloaded can open.
  if (!summary.configured && name !== 'settings' && name !== 'downloads') return go('settings');
  current = { home: homePage, live: livePage, movie: () => gridPage('movie', 'Movies'), show: () => gridPage('show', 'Shows'), sport: sportsPage,
    search: searchPage, downloads: downloadsPage, settings: settingsPage }[name];
  await current();
}

function screen(...nodes) {
  main.replaceChildren(...nodes);
}

// Opening a movie or show keeps the list behind it, so Back returns to the same place.
function openDetail(render) {
  if (!detail) {
    const scrolled = [...main.querySelectorAll('*')].filter(n => n.scrollTop || n.scrollLeft).map(n => [n, n.scrollTop, n.scrollLeft]);
    detail = { back: { nodes: [...main.childNodes], scrolled, current } };
  }
  current = render;
}
function closeDetail() {
  if (!detail) return go(page);
  const { nodes, scrolled, current: before } = detail.back;
  detail = null;
  current = before;
  screen(...nodes);
  for (const [n, top, left] of scrolled) { n.scrollTop = top; n.scrollLeft = left; }
}

function facts(d) {
  return [d.year, d.genres && d.genres.join(' / '), d.rating ? `★ ${d.rating}` : null,
    d.kind === 'show' ? `${d.count} episode${d.count === 1 ? '' : 's'}` : null].filter(Boolean).join('  ·  ');
}

// The big picture with title, facts and plot used by Home, movie and show pages.
function hero(d, actions, { poster = false } = {}) {
  return el('div', { className: 'hero' + (d.backdrop ? '' : ' plain') },
    d.backdrop ? picture(d.backdrop, { className: 'backdrop', loading: 'eager' }) : null,
    poster && d.poster ? el('div', { className: 'heroPoster' }, picture(d.poster, { loading: 'eager' })) : null,
    el('div', { className: 'heroText' },
      el('h1', {}, cleanName(d.name)),
      el('div', { className: 'facts' }, facts(d)),
      d.overview ? el('p', { className: 'overview' }, d.overview) : null,
      el('div', { className: 'actions' }, actions)));
}

// A titled row that runs to the window's edge and scrolls sideways, with arrow buttons.
function row(title, list, { wide = false } = {}) {
  const strip = el('div', { className: 'strip' + (wide ? ' wide' : '') }, list.map(i => (wide ? wideCard(i) : card(i))));
  const step = dir => strip.scrollBy({ left: dir * strip.clientWidth * 0.85, behavior: 'smooth' });
  const back = el('button', { className: 'arrow', title: 'Back', 'aria-label': `${title}: back`, onclick: () => step(-1) }, icon('left'));
  const more = el('button', { className: 'arrow', title: 'More', 'aria-label': `${title}: more`, onclick: () => step(1) }, icon('right'));
  const arrows = el('div', { className: 'arrows' }, back, more);
  const update = () => {
    back.disabled = strip.scrollLeft < 4;
    more.disabled = strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 4;
    arrows.hidden = back.disabled && more.disabled;
  };
  strip.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(strip);
  return el('section', { className: 'row' }, el('div', { className: 'rowHead' }, el('h2', {}, title), arrows), strip);
}

function favButton(d) {
  const b = el('button', { className: 'iconButton', onclick: async () => { d.fav = await api.favourite(d.id); paint(); } });
  const paint = () => {
    b.replaceChildren(icon(d.fav ? 'starOn' : 'star'));
    b.title = d.fav ? 'In favourites (click to remove)' : 'Add to favourites';
    b.classList.toggle('on', !!d.fav);
  };
  paint();
  return b;
}

// The banner at the top of Home: up to five titles with wide pictures that cross-fade every
// 8 seconds (not while the pointer is on it), with dots to pick one.
let heroTimer = null;
function homeHero(list) {
  clearInterval(heroTimer);
  if (!list.length) return null;
  const pics = list.map(d => {
    const img = picture(d.backdrop, { className: 'backdrop', loading: 'eager' });
    // Sharper picture on big or high-resolution screens.
    if (d.backdropLarge) Object.assign(img, { srcset: `${d.backdrop} 1280w, ${d.backdropLarge} 1920w`, sizes: '100vw' });
    return img;
  });
  const text = el('div', { className: 'heroText' });
  const dots = el('div', { className: 'dots' });
  const box = el('div', { className: 'hero banner' }, pics, text, dots);
  let at = 0;
  function show(n) {
    at = (n + list.length) % list.length;
    const d = list[at], p = d.play;
    pics.forEach((img, k) => img.classList.toggle('on', k === at));
    [...dots.children].forEach((b, k) => b.classList.toggle('on', k === at));
    const code = p.season || p.episode ? ` ${episodeCode(p)}` : '';
    text.replaceChildren(
      el('div', { className: 'reason' }, d.reason),
      el('h1', {}, cleanName(d.name)),
      el('div', { className: 'facts' }, facts(d)),
      d.overview ? el('p', { className: 'overview' }, d.overview) : null,
      el('div', { className: 'actions' },
        el('button', { className: 'primary', onclick: () => play(p.id) }, icon('play'), `${p.resume ? 'Resume' : 'Play'}${code}`),
        el('button', { onclick: () => open(d) }, d.kind === 'show' ? 'Open show' : 'Details'),
        favButton(d)));
  }
  const restart = () => {
    clearInterval(heroTimer);
    if (list.length < 2) return;
    heroTimer = setInterval(() => {
      if (document.contains(box) && !box.matches(':hover') && $('#player').hidden) show(at + 1);
    }, 8000);
  };
  if (list.length > 1) {
    dots.append(...list.map((d, n) => el('button', { title: cleanName(d.name), 'aria-label': `Show ${cleanName(d.name)}`, onclick: () => { show(n); restart(); } })));
  }
  show(0);
  restart();
  return box;
}

async function homePage() {
  const h = await api.home();
  const rows = h.rows.map(r => row(r.title, r.items, { wide: r.wide }));
  const body = el('div', { className: 'page home' }, homeHero(h.featured) || el('h1', {}, 'Home'), rows);
  if (!rows.length) body.append(el('p', { className: 'dim' }, 'Movies and episodes you start, and anything you mark with ☆, will show up here.'));
  screen(el('div', { className: 'scroll' }, body));
  wantDetails(h.rows.flatMap(r => r.items));
}

// Category column plus a lazily loaded list, shared by Live TV, Movies, Shows and Sports.
// makeNode(item, position, state) makes what goes in the list for one item.
// Options: extra (more entries for the column), empty(state) (what an empty list says).
async function browser(kind, title, container, makeNode, { extra = [], empty } = {}) {
  const [groups, prefs, genres] = await Promise.all([api.groups(kind), api.prefs(), api.genres(kind)]);
  const state = { group: '', genre: '', query: '', favourites: false, sort: prefs[`sort.${kind}`] || 'added', offset: 0, total: 0, loading: false, run: 0 };
  const wanted = pendingGroup && pendingGroup.kind === kind && groups.some(g => g.name === pendingGroup.group) ? pendingGroup.group : '';
  pendingGroup = null;
  state.group = wanted;
  const groupColumn = el('div', { className: 'groups' });
  const count = el('span', { className: 'dim' });

  async function load(reset) {
    if (reset) { state.run++; state.offset = 0; state.loading = false; container.replaceChildren(); container.scrollTop = 0; }
    if (state.loading) return;
    state.loading = true;
    const run = state.run;
    const r = await api.list({ kind, group: state.group, genre: state.genre, query: state.query, favourites: state.favourites, sort: state.sort, offset: state.offset });
    if (run !== state.run) return;
    state.total = r.total;
    const from = state.offset;
    state.offset += r.items.length;
    count.textContent = r.total.toLocaleString();
    container.append(...r.items.map((item, n) => makeNode(item, from + n, state)));
    if (!r.total) container.append(el('p', { className: 'dim empty' }, (empty && empty(state)) || 'Nothing here yet.'));
    state.loading = false;
    wantDetails(r.items);
  }
  container.addEventListener('scroll', () => {
    if (state.offset < state.total && container.scrollTop + container.clientHeight > container.scrollHeight - 600) load(false);
  });

  // One choice at a time: everything, favourites, a genre or a category.
  const choose = (button, pick) => {
    Object.assign(state, { group: '', genre: '', favourites: false }, pick);
    groupColumn.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === button));
    load(true);
  };
  const entry = (label, n, pick) => {
    const b = el('button', { onclick: () => choose(b, pick) }, el('span', {}, label), n !== null && el('span', { className: 'dim' }, n.toLocaleString()));
    return b;
  };
  const heading = text => el('div', { className: 'heading' }, text);
  const all = entry('All', null, {});
  const groupButtons = groups.map(g => {
    const b = entry(g.name, g.count, { group: g.name });
    if (g.name === wanted) b.classList.add('on');
    return b;
  });
  if (!wanted) all.classList.add('on');
  const byYear = groups.length && groups.every(g => /\b(19|20)\d\d\b/.test(g.name) || g.name === 'Other');
  groupColumn.append(...[all, entry('★ Favourites', null, { favourites: true }),
    genres.length ? heading('Genres') : null, genres.map(g => entry(g.name, g.count, { genre: String(g.id) })),
    groups.length && kind !== 'live' ? heading(kind === 'sport' ? 'Leagues' : byYear ? 'Years' : 'Categories') : null,
    groupButtons, extra.map(x => (typeof x === 'string' ? heading(x) : x))].flat().filter(Boolean));
  // Opened on a category further down: bring it into view.
  if (wanted) requestAnimationFrame(() => groupColumn.querySelector('button.on')?.scrollIntoView({ block: 'nearest' }));

  let timer;
  const search = el('input', { type: 'search', placeholder: `Filter ${title.toLowerCase()}`, oninput: e => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.query = e.target.value; load(true); }, 250);
  } });
  const menus = [];
  if (kind !== 'live') {
    const options = kind === 'sport'
      ? [el('option', { value: 'date' }, 'Latest games first'), el('option', { value: 'added' }, "Provider's order"), el('option', { value: 'az' }, 'A to Z')]
      : [el('option', { value: 'added' }, 'Recently added'), el('option', { value: 'year' }, 'Newest first'), el('option', { value: 'az' }, 'A to Z')];
    const sort = el('select', { title: 'Sort', onchange: e => { state.sort = e.target.value; api.setPref({ key: `sort.${kind}`, value: state.sort }); load(true); } }, options);
    sort.value = state.sort;
    menus.push(sort);
  }
  await load(true);
  return { header: el('div', { className: 'bar' }, el('h1', {}, title), count, menus, search), groupColumn, reload: () => load(true) };
}

async function gridPage(kind, title) {
  const grid = el('div', { className: 'grid scroll' });
  const { header, groupColumn } = await browser(kind, title, grid, i => card(i));
  screen(header, el('div', { className: 'browse' }, groupColumn, grid));
}

// Sports: the provider's replays as wide tiles under the day each game was played, filed by league,
// plus links to the Live TV categories that are about sport. Opening it fetches the latest replays
// when the list is more than an hour old.
let sportsView = null;
async function sportsPage() {
  const grid = el('div', { className: 'grid wides scroll' });
  const [live, checking, summary] = await Promise.all([api.liveSports(), api.wantSports(), api.summary()]);
  let lastDay = null;
  const tile = (item, n, state) => {
    if (n === 0) lastDay = null;
    const node = sportCard(item);
    if (state.sort !== 'date') return node;
    const day = !item.when ? 'none' : isUpcoming(item) ? 'upcoming' : item.when;
    // A list with no dates at all gets no headings.
    if (day === lastDay || (day === 'none' && lastDay === null)) { lastDay = day; return node; }
    lastDay = day;
    const label = day === 'none' ? 'More replays' : day === 'upcoming' ? 'Coming up' : dayLabel(day, true);
    const both = document.createDocumentFragment();
    both.append(el('h2', { className: 'day' }, label), node);
    return both;
  };
  const empty = state => {
    if (state.query || state.group || state.favourites) return 'Nothing here yet.';
    if (checking) return 'Looking for the latest sports replays…';
    return 'No sports replays yet. Your provider may not publish a list of them, or it could not be loaded (Settings, under Library, says which).'
      + (live.length ? ' Live sports channels are on the left.' : '');
  };
  const liveEntries = live.length ? ['Live channels', ...live.map(g => el('button', { title: `Open ${g.name} in Live TV`, onclick: () => go('live', { group: g.name }) },
    el('span', {}, g.name), el('span', { className: 'dim' }, g.count.toLocaleString())))] : [];
  const { header, groupColumn, reload } = await browser('sport', 'Sports', grid, tile, { extra: liveEntries, empty });
  const note = checking && summary.counts.sport ? el('span', { className: 'dim small checking' }, 'Checking for new replays…') : null;
  if (note) header.querySelector('h1').after(note);
  screen(header, el('div', { className: 'browse' }, groupColumn, grid));
  sportsView = { grid, reload };
}

// The latest replays arrived (or could not be fetched): draw Sports again if it is still open.
api.onSports(() => {
  if (page !== 'sport' || detail || !sportsView || !document.contains(sportsView.grid)) return;
  sportsPage();
});

let selectedChannel = null, liveView = null;

// What is on now, under a channel's name.
function onAirLine(info, now) {
  info.querySelectorAll('.now, .when, progress').forEach(n => n.remove());
  if (now) {
    info.append(el('div', { className: 'now' }, now.title),
      el('div', { className: 'when' }, `${clock(now.start)} – ${clock(now.stop)}`),
      bar((Date.now() - now.start) / (now.stop - now.start)));
  }
}

async function livePage() {
  const channels = el('div', { className: 'channels' });
  const guide = el('div', { className: 'guide' }, el('p', { className: 'dim' }, 'Choose a channel to see what is on. Double-click to watch.'));
  const loadingNote = el('p', { className: 'dim small' }, 'Loading the TV guide…');

  async function select(item, tile) {
    selectedChannel = item.id;
    channels.querySelectorAll('.channel').forEach(r => r.classList.toggle('on', r === tile));
    const listings = await api.guide(item.id);
    if (selectedChannel !== item.id) return;
    guide.replaceChildren(
      el('h2', {}, item.name),
      el('button', { className: 'primary', onclick: () => play(item.id) }, 'Watch'),
      ...(listings.length ? listings.map(p => el('div', { className: 'programme' },
        el('time', {}, `${clock(p.start)} – ${clock(p.stop)}`), el('div', {}, p.title), el('div', { className: 'dim' }, p.desc)))
        : []));
  }

  const tile = item => {
    const info = el('div', { className: 'info' }, el('div', { className: 'name' }, item.name));
    onAirLine(info, item.now);
    const node = el('div', { className: 'channel', tabIndex: 0, 'data-id': item.id,
      onclick: () => select(item, node), ondblclick: () => play(item.id),
      onkeydown: e => { if (e.key === 'Enter') { if (selectedChannel === item.id) play(item.id); else select(item, node); } } },
      art(item, 'logo'), info, star(item));
    return node;
  };
  const { header, groupColumn } = await browser('live', 'Live TV', channels, tile);
  screen(header, el('div', { className: 'live' }, groupColumn, channels, guide));
  liveView = { channels, select, loadingNote };
  // The guide is only downloaded while Live TV is open.
  if (await api.wantGuide()) guide.append(loadingNote);
}

// The guide arrived (or failed): fill in the channels on screen and the open channel's listings.
api.onGuide(async () => {
  if (page !== 'live' || !liveView || !document.contains(liveView.channels)) return;
  liveView.loadingNote.remove();
  const nodes = [...liveView.channels.querySelectorAll('.channel[data-id]')];
  const onAir = await api.onAir(nodes.map(n => n.dataset.id));
  for (const node of nodes) onAirLine(node.querySelector('.info'), onAir[node.dataset.id]);
  const open = nodes.find(n => n.dataset.id === selectedChannel);
  if (open) liveView.select({ id: selectedChannel, name: open.querySelector('.name').textContent }, open);
});
// Live TV left open: keep its guide fresh (main only downloads it when it is 12 hours old).
setInterval(() => { if (page === 'live') api.wantGuide(); }, 30 * 60000);

async function detailsPage(id) {
  const d = await api.details(id);
  if (!d) return toast('That movie is no longer in your playlist.');
  openDetail(() => detailsPage(id));
  const fav = el('button', { onclick: async () => { d.fav = await api.favourite(d.id); fav.textContent = d.fav ? '★ In favourites' : '☆ Add to favourites'; } },
    d.fav ? '★ In favourites' : '☆ Add to favourites');
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page detail' },
    el('button', { className: 'back', onclick: closeDetail }, '← Back'),
    hero(d, [el('button', { className: 'primary', onclick: () => play(d.id) }, d.resumeAt ? 'Resume' : 'Play'),
      d.resumeAt ? el('button', { onclick: () => play(d.id, { fromStart: true }) }, 'Start from beginning') : null, fav, downloadButton(d)], { poster: true }),
    d.progress ? el('div', { className: 'resume' }, bar(d.progress)) : null)));
  if (!d.backdrop) wantDetails([d]);
}

async function showPage(id, season) {
  const show = await api.show(id);
  if (!show) return;
  openDetail(() => showPage(id, season));
  const seasons = [...new Set(show.episodes.map(e => e.season))];
  const started = [...show.episodes].reverse().find(e => e.progress);
  const active = seasons.includes(season) ? season : started ? started.season : seasons[0];
  current = () => showPage(id, active);
  const fav = el('button', { onclick: async () => { show.fav = await api.favourite(show.id); fav.textContent = show.fav ? '★ In favourites' : '☆ Add to favourites'; } },
    show.fav ? '★ In favourites' : '☆ Add to favourites');
  const next = started || show.episodes[0];
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page detail' },
    el('button', { className: 'back', onclick: closeDetail }, '← Back'),
    hero(show, [next ? el('button', { className: 'primary', onclick: () => play(next.id) }, started ? `Resume ${episodeCode(next)}` : 'Play') : null,
      next && next.resumeAt ? el('button', { title: `Play ${episodeCode(next)} from the beginning`, onclick: () => play(next.id, { fromStart: true }) }, `Restart ${episodeCode(next)}`) : null,
      fav], { poster: true }),
    el('div', { className: 'tabs' }, seasons.map(s => el('button', { className: s === active ? 'on' : '', onclick: () => showPage(id, s) }, `Season ${s}`)),
      el('button', { className: 'seasonDl', title: `Download every episode of season ${active}`, onclick: async () => {
        const n = await api.downloadSeason({ showId: id, season: active });
        toast(n ? `Added ${n} episode${n === 1 ? '' : 's'} to Downloads.` : 'Those episodes are already in Downloads.');
      } }, icon('download'), `Download season ${active}`)),
    show.episodes.filter(e => e.season === active).map(e => el('div', { className: 'epRow' },
      el('button', { className: 'episode', onclick: () => play(e.id) },
        el('b', {}, e.episode ? `E${e.episode}` : '▶'), el('span', {}, e.name),
        e.progress ? el('div', { className: 'meter' }, bar(e.progress)) : null),
      downloadButton(e, true))))));
  if (!show.backdrop) wantDetails([show]);
}

let lastSearch = '';
async function searchPage() {
  const results = el('div', {});
  let timer, run = 0;
  async function search(q) {
    lastSearch = q;
    const mine = ++run;
    if (q.trim().length < 2) return results.replaceChildren(el('p', { className: 'dim' }, 'Type at least two letters.'));
    const kinds = [['live', 'Live TV'], ['movie', 'Movies'], ['show', 'Shows'], ['sport', 'Sports']];
    const found = await Promise.all(kinds.map(([kind]) => api.list({ kind, query: q, limit: 24, sort: kind === 'sport' ? 'date' : undefined })));
    if (mine !== run) return;
    const blocks = kinds.flatMap(([kind, label], n) => found[n].total
      ? [el('h2', {}, `${label} (${found[n].total})`), kind === 'sport'
        ? el('div', { className: 'grid wides' }, found[n].items.map(sportCard))
        : el('div', { className: 'grid' }, found[n].items.map(i => card(i)))] : []);
    results.replaceChildren(...(blocks.length ? blocks : [el('p', { className: 'dim' }, 'No matches.')]));
    wantDetails(found.flatMap(f => f.items));
  }
  const input = el('input', { type: 'search', placeholder: 'Search channels, movies, shows and sports', value: lastSearch,
    oninput: e => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value), 250); } });
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page' }, el('h1', {}, 'Search'), input, results)));
  input.focus();
  await search(lastSearch);
}

// ---------- updates ----------
function updateLine(u) {
  const when = u.checkedAt ? ` (checked ${clock(u.checkedAt)})` : '';
  return {
    'not-installed': 'Updates arrive by themselves once Porchlight is installed with the installer.',
    off: '', idle: 'Checking for updates shortly.', checking: 'Checking for updates…',
    current: `You have the latest version${when}.`,
    downloading: `Downloading version ${u.next}… ${u.percent || 0}%`,
    ready: `Version ${u.next} is ready. It installs when you close Porchlight, or restart now.`,
    error: `Could not check for updates: ${u.error}`,
  }[u.state] || '';
}
const restartButton = () => el('button', { className: 'primary', title: 'Restart and update', onclick: () => api.installUpdate() }, 'Restart and update');
function showUpdate(u) {
  const bar = $('#updateBar');
  bar.hidden = u.state !== 'ready';
  if (u.state === 'ready') bar.replaceChildren(el('div', {}, `Version ${u.next} is ready.`), restartButton());
  const box = $('#updateBox');
  if (box) fill(box, 
    el('p', {}, `Porchlight ${u.version}`), el('p', { className: 'dim' }, updateLine(u)),
    el('div', { className: 'actions' },
      u.state === 'ready' ? restartButton() : ['idle', 'current', 'error'].includes(u.state)
        ? el('button', { onclick: async () => showUpdate(await api.checkForUpdates()) }, 'Check now') : null,
      el('button', { onclick: () => api.openLink('releases') }, "What's new")));
}
api.onUpdate(showUpdate);

function tmdbLine(t) {
  if (!t.hasKey) return 'No key yet. Posters, genres and plots need a free TMDB key.';
  if (t.state === 'bad-key') return 'TMDB stopped accepting the key. Paste it again, or make a new one.';
  const found = `Details found for ${t.found.movie.toLocaleString()} of ${t.total.movie.toLocaleString()} movies and ${t.found.show.toLocaleString()} of ${t.total.show.toLocaleString()} shows.`;
  return t.pending ? `${found} Looking up ${t.pending.toLocaleString()} more…` : found;
}

async function settingsPage() {
  const [s, summary] = await Promise.all([api.settings(), api.summary()]);
  const field = (label, node, help) => [el('label', {}, label), node, help && el('small', {}, help)];
  const url = el('input', { type: 'password', placeholder: s.hasUrl ? 'Saved. Paste a new link to replace it.' : 'https://…' });
  const epg = el('input', { type: 'password', value: s.epgUrl, placeholder: 'Optional' });
  const extra = el('textarea', { rows: 3, value: s.extra, placeholder: 'Optional, one link per line' });
  const agent = el('input', { value: s.userAgent, placeholder: 'Leave blank unless your provider asks for one' });
  const status = el('p', { className: 'dim' });
  const buttons = [];

  async function busy(message, work) {
    buttons.forEach(b => { b.disabled = true; });
    status.textContent = message;
    try { await work(); }
    catch (e) { status.textContent = e.message; }
    finally { buttons.forEach(b => { b.disabled = false; }); }
  }
  const loading = 'Loading. A large library can take a few minutes.';
  const save = el('button', { className: 'primary', type: 'submit' }, s.hasUrl ? 'Save and reload' : 'Load my playlist');
  const reload = el('button', { type: 'button', onclick: () => busy(loading, async () => { await api.refresh(); await settingsPage(); }) }, 'Refresh library');
  const forget = el('button', { type: 'button', onclick: () => {
    if (forget.dataset.armed) return busy('Removing…', async () => { await api.forget(); await settingsPage(); });
    forget.dataset.armed = '1';
    forget.textContent = 'Click again to remove login, favourites and history';
  } }, 'Forget my login');
  buttons.push(save, ...(s.hasUrl ? [reload, forget] : []));

  const form = el('form', { className: 'form', onsubmit: e => {
    e.preventDefault();
    busy(loading, async () => {
      await api.connect({ url: url.value, epgUrl: epg.value, extra: extra.value, userAgent: agent.value });
      await go('home');
    });
  } },
    field('M3U link', url, summary.canRemember ? 'Stored encrypted on this PC, and only used to reach your provider.' : 'This PC cannot encrypt it, so it will not be saved.'),
    field('Guide (EPG) link', epg, 'Optional. Apollo-style links get their guide automatically.'),
    field('Extra playlists', extra),
    field('User agent', agent),
    el('div', { className: 'actions' }, buttons));

  // TMDB: posters, genres, plots and trending.
  const tmdbStatus = el('p', { className: 'dim' }, tmdbLine(s.tmdb));
  const key = el('input', { type: 'password', placeholder: s.tmdb.hasKey ? 'Saved. Paste a new key to replace it.' : 'Paste your TMDB API key or read access token' });
  const keyButton = el('button', { type: 'submit' }, 'Save key');
  const tmdbForm = el('form', { className: 'form', onsubmit: async e => {
    e.preventDefault();
    keyButton.disabled = true;
    tmdbStatus.textContent = 'Checking the key…';
    try { tmdbStatus.textContent = tmdbLine(await api.setTmdbKey(key.value)); key.value = ''; key.placeholder = 'Saved. Paste a new key to replace it.'; }
    catch (err) { tmdbStatus.textContent = err.message; }
    finally { keyButton.disabled = false; }
  } },
    field('TMDB key', key),
    el('div', { className: 'actions' }, keyButton,
      el('button', { type: 'button', onclick: () => api.openLink('tmdb-api') }, 'Get a free key')));
  const tick = setInterval(async () => {
    if (!tmdbStatus.isConnected) return clearInterval(tick);
    const t = (await api.settings()).tmdb;
    if (t.hasKey) tmdbStatus.textContent = tmdbLine(t);
  }, 3000);

  const c = summary.counts;
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page' },
    el('h1', {}, s.hasUrl ? 'Settings' : 'Welcome to Porchlight'),
    form, status,
    s.hasUrl ? el('div', {}, el('h2', {}, 'Posters and details'), tmdbForm, tmdbStatus,
      el('p', { className: 'small dim' }, 'This product uses the TMDB API but is not endorsed or certified by TMDB.')) : null,
    el('h2', {}, 'Profiles'), profilesBox(),
    el('h2', {}, 'Sync with your other devices'), syncBox(),
    el('h2', {}, 'VLC'), vlcBox(),
    el('h2', {}, 'Updates'), el('div', { id: 'updateBox', className: 'form' }),
    summary.loadedAt ? el('div', {},
      el('h2', {}, 'Library'),
      el('p', {}, [[c.live, 'channel'], [c.movie, 'movie'], [c.show, 'show'], [c.sport, 'sports replay']].filter(([n, w]) => n || w !== 'sports replay')
        .map(([n, w]) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`).join(', ')),
      summary.notes.map(n => el('p', { className: 'dim' }, n)),
      el('p', { className: 'dim' }, `Last updated ${new Date(summary.loadedAt).toLocaleString()}. Porchlight checks for new movies and shows once a day, while nothing is playing.`),
      summary.guideAt ? el('p', { className: 'dim' }, `Guide updated ${new Date(summary.guideAt).toLocaleString()}. It refreshes when you open Live TV, at most every 12 hours.`)
        : null) : null)));
  showUpdate(await api.updateStatus());
}

// ---------- downloads ----------
const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(0, Math.round(n / 1e3))} KB`);
const waitFor = s => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`);

// The Download button on a movie page (small: the one beside an episode). It turns into the
// download's progress, and opens Downloads once there is one.
function downloadButton(item, small = false) {
  const b = el('button', { className: small ? 'dlButton' : 'dlAction', 'data-dl': item.id, onclick: async e => {
    e.stopPropagation();
    const d = item.download;
    if (d && d.state !== 'failed') return go('downloads');
    await api.download(item.id);
    item.download = { state: 'queued', percent: 0 };
    paintDownload(b, item.download);
    toast(item.kind === 'series' ? `${episodeCode(item)} was added to Downloads.` : `${cleanName(item.name)} was added to Downloads.`);
  } });
  paintDownload(b, item.download);
  return b;
}

function paintDownload(b, d) {
  const small = b.classList.contains('dlButton');
  const words = !d ? 'Download' : { queued: 'Waiting to download', running: `Downloading ${d.percent}%`, paused: 'Download paused',
    done: 'Downloaded', failed: 'Download failed (try again)' }[d.state] || 'Download';
  b.title = small ? `${words}${d && d.state !== 'failed' ? ' (open Downloads)' : ''}` : '';
  b.classList.toggle('done', !!d && d.state === 'done');
  if (small && d && d.state === 'running') b.replaceChildren(el('span', { className: 'pct' }, `${d.percent}%`));
  else b.replaceChildren(icon(d && d.state === 'done' ? 'check' : 'download'), small ? '' : words);
}

function paintBadge(d) {
  const n = d.list.filter(x => x.state === 'queued' || x.state === 'running').length;
  $('#dlBadge').hidden = !n;
  $('#dlBadge').textContent = n > 9 ? '9+' : String(n);
}

let downloadsBox = null, downloadsShape = '';
const armed = new Set();          // downloads whose Cancel or Delete was clicked once

api.onDownloads(d => {
  paintBadge(d);
  const byId = new Map(d.list.map(x => [x.id, x]));
  for (const b of document.querySelectorAll('[data-dl]')) {
    const x = byId.get(b.dataset.dl);
    paintDownload(b, x ? { state: x.state, percent: x.total ? Math.min(99, Math.floor(x.bytes * 100 / x.total)) : 0 } : null);
  }
  if (page === 'downloads' && downloadsBox && document.contains(downloadsBox)) drawDownloads(d);
});

async function downloadsPage() {
  downloadsBox = el('div', { className: 'page' });
  downloadsShape = '';
  screen(el('div', { className: 'scroll' }, downloadsBox));
  drawDownloads(await api.downloads());
}

function downloadLine(x) {
  if (x.state === 'running') {
    return [x.total ? `${size(x.bytes)} of ${size(x.total)}` : size(x.bytes), x.speed ? `${size(x.speed)}/s` : '', x.left != null ? `about ${waitFor(x.left)} left` : '']
      .filter(Boolean).join('  ·  ');
  }
  if (x.state === 'queued') return x.held ? 'Paused while something plays from your provider. It carries on when you close the player.' : x.waiting || 'Waiting its turn';
  if (x.state === 'paused') return `Paused${x.bytes ? ` at ${size(x.bytes)}${x.total ? ` of ${size(x.total)}` : ''}` : ''}`;
  if (x.state === 'failed') return x.error || 'Could not download this.';
  return [size(x.total || x.bytes), x.progress ? (x.resumeAt ? `${Math.round(x.progress * 100)}% watched` : 'Watched') : ''].filter(Boolean).join('  ·  ');
}

// The whole list is drawn again when something starts, stops or fails; in between only the numbers change.
function drawDownloads(d) {
  const box = downloadsBox;
  const shape = JSON.stringify([d.folder, d.list.map(x => [x.id, x.state, x.held, x.error, x.waiting, x.progress]), [...armed]]);
  if (shape === downloadsShape) {
    for (const x of d.list) {
      const row = box.querySelector(`.dl[data-id="${CSS.escape(x.id)}"]`);
      if (!row) continue;
      row.querySelector('.sub').textContent = downloadLine(x);
      const p = row.querySelector('progress');
      if (p && x.total) p.value = x.bytes / x.total;
    }
    const free = box.querySelector('.free');
    if (free && d.free != null) free.textContent = `${size(d.free)} free`;
    return;
  }
  downloadsShape = shape;
  const twice = (x, label, again, act) => el('button', { onclick: () => {
    if (!armed.has(x.id)) { armed.add(x.id); return drawDownloads(d); }
    armed.delete(x.id);
    act();
  } }, armed.has(x.id) ? again : label);
  const row = x => {
    const title = x.kind === 'series' ? `${cleanName(x.show)}  ·  ${episodeCode(x)}` : `${cleanName(x.name)}${x.year ? ` (${x.year})` : ''}`;
    const thumb = el('div', { className: 'thumb', title: x.state === 'done' ? `Play ${title}` : '', onclick: () => { if (x.state === 'done') play(x.id); } },
      el('span', { className: 'initials' }, cleanName(x.kind === 'series' ? x.show : x.name).split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()), x.poster ? picture(x.poster) : null);
    const actions = {
      running: [el('button', { onclick: () => api.downloadPause(x.id) }, 'Pause'), twice(x, 'Cancel', 'Click again to cancel', () => api.downloadRemove(x.id))],
      queued: [el('button', { onclick: () => api.downloadPause(x.id) }, 'Pause'), twice(x, 'Cancel', 'Click again to cancel', () => api.downloadRemove(x.id))],
      paused: [el('button', { onclick: () => api.downloadResume(x.id) }, 'Resume'), twice(x, 'Cancel', 'Click again to cancel', () => api.downloadRemove(x.id))],
      failed: [el('button', { onclick: () => api.downloadResume(x.id) }, 'Try again'), el('button', { onclick: () => api.downloadRemove(x.id) }, 'Remove')],
      done: [el('button', { className: 'primary', onclick: () => play(x.id) }, x.resumeAt ? 'Resume' : 'Play'),
        el('button', { onclick: () => api.showDownload(x.id) }, 'Show file'),
        twice(x, 'Delete', 'Click again to delete the file', () => api.downloadRemove(x.id))],
    }[x.state] || [];
    return el('div', { className: 'dl' + (x.state === 'done' ? ' done' : ''), 'data-id': x.id }, thumb,
      el('div', { className: 'info' }, el('div', { className: 'name' }, title),
        x.state !== 'done' && x.state !== 'failed' ? bar(x.total ? x.bytes / x.total : 0) : x.progress ? bar(x.progress) : null,
        el('div', { className: 'sub' + (x.state === 'failed' ? ' err' : '') }, downloadLine(x))),
      el('div', { className: 'actions' }, actions));
  };
  const busy = d.list.filter(x => x.state !== 'done'), done = d.list.filter(x => x.state === 'done').sort((a, b) => b.doneAt - a.doneAt);
  fill(box, 
    el('h1', {}, 'Downloads'),
    el('div', { className: 'dlBar' },
      el('span', { className: 'dim' }, `Saved in ${d.folder}`, d.free != null ? el('span', {}, '  ·  ', el('span', { className: 'free' }, `${size(d.free)} free`)) : ''),
      el('button', { onclick: () => api.openDownloads() }, 'Open folder'),
      el('button', { onclick: async () => drawDownloads(await api.downloadFolder()) }, 'Change folder')),
    el('p', { className: 'small dim' }, 'One download runs at a time, and it waits while you watch something from your provider (most allow one connection at a time).'),
    busy.length ? [el('h2', {}, 'Downloading'), el('div', { className: 'dlList' }, busy.map(row))] : null,
    el('h2', {}, 'Ready to watch, even offline'),
    done.length ? el('div', { className: 'dlList' }, done.map(row))
      : el('p', { className: 'dim' }, 'Nothing yet. Use Download on a movie\'s page, or the download button beside an episode.'));
}

// ---------- profiles ----------
const FACES = ['#f2a93b', '#7cc4a4', '#e98a7a', '#8fb3f0', '#c9a2e6', '#e6cf74', '#7fcfd9', '#f0a3c4'];
const faceColour = name => FACES[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % FACES.length];
const avatar = (name, className = 'avatar') => el('span', { className, style: `background:${faceColour(name)}` }, (name.trim()[0] || '?').toUpperCase());

function paintProfile(p) {
  const b = $('#profileButton');
  const me = p.list.find(x => x.id === p.current);
  b.hidden = p.list.length < 2 || !me;
  if (me) b.replaceChildren(avatar(me.name), el('span', { className: 'label' }, me.name));
  b.title = me ? `${me.name} (switch profile)` : 'Switch profile';
}

async function whoIsWatching() {
  const p = await api.profiles();
  const box = $('#picker');
  const pick = async id => {
    paintProfile(await api.switchProfile(id));
    box.hidden = true;
    go(page === 'settings' ? 'settings' : page === 'downloads' ? 'downloads' : 'home');
  };
  fill(box, 
    el('h1', {}, "Who's watching?"),
    el('div', { className: 'people' }, p.list.map(x => el('button', { className: 'person', onclick: () => pick(x.id) }, avatar(x.name, 'face'), el('span', {}, x.name)))),
    el('button', { onclick: () => { box.hidden = true; go('settings'); } }, 'Manage profiles'));
  box.hidden = false;
  box.querySelector('.person').focus();
}
$('#profileButton').onclick = whoIsWatching;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#picker').hidden) $('#picker').hidden = true; });

function profilesBox() {
  const box = el('div', { className: 'form' });
  let editing = null;
  async function draw(p) {
    p = p || await api.profiles();
    paintProfile(p);
    const name = el('input', { placeholder: 'Name', maxLength: 30 });
    fill(box, 
      el('p', { className: 'dim' }, 'Each person gets their own Continue watching and favourites. With two or more profiles, Porchlight asks who is watching when it starts.'),
      p.list.map(x => {
        if (editing === x.id) {
          const input = el('input', { value: x.name, maxLength: 30 });
          const save = async () => { editing = null; draw(await api.renameProfile({ id: x.id, name: input.value })); };
          input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
          setTimeout(() => input.focus());
          return el('div', { className: 'profileRow' }, avatar(x.name), input, el('button', { className: 'primary', onclick: save }, 'Save'),
            el('button', { onclick: () => { editing = null; draw(p); } }, 'Cancel'));
        }
        const remove = el('button', { onclick: async () => {
          if (!remove.dataset.armed) { remove.dataset.armed = '1'; remove.textContent = `Click again to remove ${x.name} and their history`; return; }
          draw(await api.removeProfile(x.id));
        } }, 'Remove');
        return el('div', { className: 'profileRow' }, avatar(x.name),
          el('div', { className: 'who' }, el('div', {}, x.name, x.id === p.current ? el('span', { className: 'dim' }, '  (watching now)') : ''),
            el('div', { className: 'small dim' }, x.synced ? `Synced as ${x.synced}` : 'Not synced')),
          x.id !== p.current ? el('button', { onclick: async () => { paintProfile(await api.switchProfile(x.id)); go('settings'); } }, 'Switch to') : null,
          el('button', { onclick: () => { editing = x.id; draw(p); } }, 'Rename'),
          p.list.length > 1 ? remove : null);
      }),
      el('form', { className: 'actions', onsubmit: async e => {
        e.preventDefault();
        try { draw(await api.addProfile(name.value)); } catch (err) { toast(err.message); }
      } }, name, el('button', { type: 'submit' }, 'Add a profile')));
  }
  draw();
  return box;
}

// ---------- sync ----------
const syncWhen = s => (s.busy ? 'Syncing now…' : s.at ? `Last synced ${clock(s.at)}.` : 'Not synced yet.');

function syncBox() {
  const box = el('div', { className: 'form', id: 'syncBox' });
  let shown = null;          // a code to show: { title, code }
  async function draw(s) {
    s = s || await api.syncStatus();
    if (!box.isConnected && box.dataset.drawn) return;
    box.dataset.drawn = '1';
    const status = el('p', { className: 'small' });
    const busy = async work => {
      try { status.className = 'small dim'; status.textContent = 'Working…'; await work(); }
      catch (e) { status.className = 'small err'; status.textContent = e.message; }
    };
    const codeBox = () => shown && [el('p', { className: 'small' }, shown.title), el('div', { className: 'code' }, shown.code),
      el('div', { className: 'actions' }, el('button', { className: 'primary', onclick: () => { api.copy(shown.code); toast('Copied.'); } }, 'Copy code'),
        el('button', { onclick: () => { shown = null; draw(s); } }, 'Hide'))];
    if (!s.canSave) {
      return fill(box, el('p', { className: 'dim' }, 'This PC cannot keep a sync code encrypted, so sync is not available here.'));
    }
    if (s.linked) {
      const people = s.owner ? s.people.filter(x => x.person !== s.person) : [];
      const name = el('input', { placeholder: 'Their name, like Dad', maxLength: 30 });
      return fill(box, 
        el('p', {}, el('span', { className: 'ok' }, '● '), `This profile is synced as ${s.name}. `, el('span', { className: 'dim' }, syncWhen(s))),
        s.error ? el('p', { className: 'small err' }, s.error) : null,
        el('div', { className: 'actions' },
          el('button', { onclick: () => busy(async () => draw(await api.syncNow())) }, 'Sync now'),
          el('button', { onclick: async () => { shown = { title: `${s.name}'s code. Paste it into Porchlight on your other PCs or TVs (on the TV, use the phone page in Settings).`, code: await api.syncCode() }; draw(s); } }, 'Show my code'),
          el('button', { onclick: async e => {
            if (!e.target.dataset.armed) { e.target.dataset.armed = '1'; e.target.textContent = 'Click again to stop syncing this profile'; return; }
            draw(await api.syncUnlink());
          } }, 'Stop syncing')),
        codeBox(),
        s.owner ? [
          el('h2', {}, 'Codes for your household'),
          el('p', { className: 'small dim' }, `Everyone gets their own code, and nobody can read anyone else's history. Sync files are kept in ${s.owner.repo}.`),
          people.map(x => el('div', { className: 'profileRow' }, avatar(x.name), el('div', { className: 'who' }, x.name),
            el('button', { onclick: async () => { shown = { title: `${x.name}'s code. Send it to them: they paste it in Porchlight's Settings, under Sync.`, code: await api.syncCode(x.person) }; draw(s); } }, 'Show code'))),
          el('form', { className: 'actions', onsubmit: e => {
            e.preventDefault();
            busy(async () => {
              const code = await api.syncMakeCode(name.value);
              shown = { title: `${name.value.trim()}'s code. Send it to them: they paste it in Porchlight's Settings, under Sync. Keep it private, like a password.`, code };
              draw(await api.syncStatus());
            });
          } }, name, el('button', { type: 'submit' }, 'Make a code for someone')),
        ] : null,
        status);
    }
    // Not synced yet: paste a code, or set sync up for everyone.
    const code = el('textarea', { placeholder: 'PL1-…', spellcheck: false });
    const token = el('input', { type: 'password', placeholder: 'github_pat_…' });
    const repo = el('input', { value: 'porchlight-sync' });
    const me = el('input', { placeholder: 'Like Mason', maxLength: 30 });
    api.profiles().then(p => { const x = p.list.find(y => y.id === p.current); if (x && x.name !== 'Me') me.value = x.name; });
    fill(box, 
      el('p', { className: 'dim' }, 'Keep Continue watching and favourites the same on your PCs and TVs. Each person syncs with their own code.'),
      el('form', { onsubmit: e => {
        e.preventDefault();
        busy(async () => { const r = await api.syncLink(code.value); paintProfile(r.profiles); draw(r); toast(`Synced as ${r.name}.`); });
      } }, el('label', {}, 'Got a sync code? Paste it here'), code, el('div', { className: 'actions' }, el('button', { className: 'primary', type: 'submit' }, 'Start syncing'))),
      s.error ? el('p', { className: 'small err' }, s.error) : null,
      status,
      el('details', { className: 'setup' }, el('summary', {}, 'Set up sync for your household (one person does this once)'),
        el('ol', { className: 'steps' },
          el('li', {}, 'On GitHub, create a ', el('b', {}, 'private'), ' repository called porchlight-sync. ',
            el('button', { type: 'button', onclick: () => api.openLink('new-repo') }, 'Open GitHub')),
          el('li', {}, 'Make a fine-grained token: Repository access ', el('b', {}, 'Only select repositories'), ' (pick porchlight-sync), Permissions ',
            el('b', {}, 'Contents: Read and write'), ', Expiration ', el('b', {}, 'No expiration'), '. ',
            el('button', { type: 'button', onclick: () => api.openLink('new-token') }, 'Make a token')),
          el('li', {}, 'Paste the token here. It only reaches that one repository, and it is stored encrypted.')),
        el('form', { onsubmit: e => {
          e.preventDefault();
          busy(async () => { const r = await api.syncSetup({ token: token.value, repo: repo.value, name: me.value }); token.value = ''; draw(r); paintProfile(await api.profiles()); });
        } }, el('label', {}, 'Your name'), me, el('label', {}, 'GitHub token'), token, el('label', {}, 'Repository'), repo,
          el('div', { className: 'actions' }, el('button', { className: 'primary', type: 'submit' }, 'Set up sync')))));
  }
  draw();
  box.redraw = draw;
  return box;
}

api.onSync(s => { const box = $('#syncBox'); if (box && box.redraw && !box.querySelector('input:focus, textarea:focus')) box.redraw(s); });
// Another device's changes arrived: Home redraws (not while you are watching or reading a page).
api.onSynced(() => { if ($('#player').hidden && page === 'home' && !detail && $('#picker').hidden) current(); });

// ---------- VLC ----------
let vlcAlways = false;        // Settings > VLC: movies and episodes open in VLC straight away
function vlcBox() {
  const box = el('div', { className: 'form' });
  const draw = s => {
    vlcAlways = !!(s.path && s.always);
    const always = el('input', { type: 'checkbox', checked: vlcAlways, disabled: !s.path,
      onchange: async () => { vlcAlways = await api.vlcAlways(always.checked); } });
    fill(box,
      el('p', { className: 'dim' }, s.path ? `Open in VLC uses ${s.path}` : 'VLC was not found on this PC. Install it, or show Porchlight where vlc.exe is.'),
      el('label', { className: 'check' }, always, ' Always open movies and episodes in VLC (Play opens VLC instead of playing here)'),
      el('div', { className: 'actions' },
        el('button', { onclick: async () => { try { draw(await api.vlcChoose()); } catch (e) { toast(e.message); } } }, s.path ? 'Use a different vlc.exe' : 'Find vlc.exe…'),
        s.path ? null : el('button', { onclick: () => api.openLink('vlc') }, 'Get VLC'),
        reportButton()));
  };
  api.vlcStatus().then(draw);
  return box;
}

// ---------- player ----------
const video = $('#video');
// Live channels and movies fail differently. A channel that sends nothing for a while is usually
// gone. Movies and episodes play through the relay in main (relay.js), which keeps asking a busy
// provider for up to 30 seconds after a seek, so they get more time before the player reconnects.
const START_TIMEOUT = { live: 15000, vod: 40000 };   // nothing playing by then: offline or refused
const STALL_TIMEOUT = { live: 12000, vod: 45000 };   // stuck loading this long after it was playing: reconnect
const RECONNECT_WAIT = { live: [1, 2, 3, 4], vod: [5, 15] };   // seconds before each try
const pace = item => (item.kind === 'live' ? 'live' : 'vod');
let playing = null, engine = null, attempt = 0, lastSaved = 0;
let session = null;            // { item, worked: the engine that played it, reconnects, resumed }
let watchdog = 0, healthy = 0;
let reconnecting = '';         // the spinner's caption while reconnecting
let providerBusy = '';         // the relay is waiting on the provider: why (e.g. "it answered 403")
let lastBusy = '';             // the last reason the provider gave, for the message if we give up

function note(text, ...buttons) {
  const box = $('#playerNote');
  fill(box, ...(text ? [el('p', {}, text)] : []), ...(text && buttons.length ? [el('div', { className: 'actions' }, buttons)] : []));
  box.hidden = !text;
  updateSpinner();
}

// The loading wheel: while starting, after a seek, while the stream catches up, and while
// reconnecting. It fades in after a moment, so quick seeks do not flash it.
function updateSpinner() {
  const loading = !!session && $('#playerNote').hidden &&
    (!!reconnecting || !session.worked || video.seeking || (!video.paused && video.readyState < 3));
  $('#spinner').classList.toggle('on', loading);
  const caption = reconnecting || (providerBusy ? 'Waiting for your provider…' : '');
  $('#spinnerText').textContent = loading ? caption : '';
}
for (const e of ['loadstart', 'waiting', 'seeking', 'seeked', 'playing', 'pause', 'play', 'canplay', 'emptied', 'error']) {
  video.addEventListener(e, updateSpinner);
}
let vlcWait = null;            // the line under "Playing in VLC" that says when the provider is busy
api.onStream(state => {
  providerBusy = state.waiting ? state.why : '';
  if (state.waiting) lastBusy = state.why;
  if (vlcWait && vlcWait.isConnected) {
    vlcWait.textContent = state.waiting && state.vlc
      ? `Waiting for your provider to let VLC connect (${state.why}). Porchlight keeps asking for up to 2 minutes.` : '';
  }
  updateSpinner();
});
// Copies status codes and timings of the last connections (no links), to paste when asking for help.
const reportButton = () => el('button', { onclick: async () => { await api.copy(await api.playbackReport()); toast('Playback report copied. Paste it in your message.'); } }, 'Copy playback report');
const tryAgain = () => el('button', { onclick: () => playing && begin(playing) }, 'Try again');
const vlcButton = () => el('button', { onclick: openInVlc }, 'Open in VLC');

function stopEngine() {
  attempt++;
  clearTimeout(watchdog);
  clearTimeout(healthy);
  if (engine) { try { engine.destroy(); } catch { /* already gone */ } engine = null; }
  video.removeAttribute('src');
  video.load();
}

function methods(item) {
  const path = item.url.split('?')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return ['hls', 'native'];
  if (path.endsWith('.ts')) return ['mpegts', 'native'];
  if (/\.(mp4|mkv|m4v|mov|avi|webm)$/.test(path)) return ['native'];
  return item.kind === 'live' ? ['hls', 'mpegts', 'native'] : ['native', 'hls', 'mpegts'];
}

// A link with no file ending can be an HLS playlist or a never-ending MPEG-TS stream. hls.js would
// wait 20 seconds, three times, for such a stream to finish loading before giving up, so look at the
// first bytes and stop at once if they are not a playlist. hls.js does not retry a status of 0.
const hlsConfig = {
  xhrSetup(xhr, url, context) {
    if (!context || context.type !== 'manifest') return;
    const sniff = () => {
      let head;
      // trimStart also drops a byte-order mark.
      try { head = xhr.responseText.slice(0, 32).trimStart(); } catch { return; }
      if (head.length < 7) return;
      xhr.removeEventListener('progress', sniff);
      if (!head.startsWith('#EXTM3U')) xhr.abort();
    };
    xhr.addEventListener('progress', sniff);
  },
};
// HLS movies: also ask again when a part is turned away (hls.js gives up on 4xx answers by default),
// since a busy provider often answers 403 for a moment after a seek.
const vodRetry = { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000, shouldRetry: (cfg, n) => n < cfg.maxNumRetry };
const vodFragments = { default: { maxTimeToFirstByteMs: 15000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: vodRetry } };

function begin(item) {
  session = { item, worked: null, reconnects: 0, resumed: false };
  reconnecting = '';
  lastBusy = '';
  $('#startOver').hidden = true;
  note('');
  start(item, methods(item));
}

// Tries each engine in turn until one plays. Once one has played, problems reconnect with that engine.
function start(item, queue) {
  stopEngine();
  const mine = attempt, s = session;
  const method = queue.shift();
  if (!method) {
    return note('This stream will not play in the app. The channel may be offline, or it uses a video or audio format the built-in player lacks.', tryAgain(), vlcButton());
  }
  let failed = false;
  const fail = () => {
    if (failed || mine !== attempt) return;
    failed = true;
    if (s.worked) reconnect(item); else start(item, queue);
  };
  watchdog = setTimeout(() => {
    if (mine !== attempt) return;
    if (s.worked) return fail();
    stopEngine();
    note(item.kind === 'live' ? 'Nothing is coming through. The channel may be offline, or your provider may be busy.'
      : `Nothing is coming through. ${busyLine()}`, tryAgain(), vlcButton());
  }, START_TIMEOUT[pace(item)]);
  video.onerror = fail;
  video.onended = () => { if (item.kind === 'live') fail(); };
  video.onloadedmetadata = () => { if (item.position > 5 && item.kind !== 'live') video.currentTime = item.position; };
  video.onplaying = () => {
    if (mine !== attempt) return;
    clearTimeout(watchdog);
    clearTimeout(healthy);
    s.worked = method;
    reconnecting = '';
    note('');
    healthy = setTimeout(() => { s.reconnects = 0; }, 60000);
    if (!s.resumed) { s.resumed = true; if (item.kind !== 'live' && item.position > 5) offerStartOver(item.position); }
  };
  video.onwaiting = () => {
    if (mine !== attempt || !s.worked) return;
    clearTimeout(watchdog);
    clearTimeout(healthy);
    watchdog = setTimeout(fail, STALL_TIMEOUT[pace(item)]);
  };
  // Movies and episodes go through the relay, except HLS, whose parts are separate links.
  const src = item.local && method !== 'hls' ? item.local : item.url;
  if (method === 'hls' && window.Hls && Hls.isSupported()) {
    let recovered = false;
    engine = new Hls(item.kind === 'live' ? hlsConfig : { ...hlsConfig, fragLoadPolicy: vodFragments });
    engine.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; engine.recoverMediaError(); }
      else fail();
    });
    engine.loadSource(item.url);
    engine.attachMedia(video);
  } else if (method === 'mpegts' && window.mpegts && mpegts.isSupported()) {
    engine = mpegts.createPlayer({ type: 'mpegts', isLive: item.kind === 'live', url: src });
    engine.on(mpegts.Events.ERROR, fail);
    engine.attachMediaElement(video);
    engine.load();
  } else if (method === 'native') {
    video.src = src;
  } else return fail();
  video.play().catch(() => {});
}

function busyLine() {
  return lastBusy && /answered/.test(lastBusy)
    ? `Your provider keeps turning the connection away (${lastBusy}). Many allow one stream at a time, so check nothing else is playing on your account, or wait a minute.`
    : 'Your connection or your provider may be having trouble.';
}

// Picks up where it stopped (movies) with the engine that worked, waiting longer each time so a
// busy provider is not asked over and over.
function reconnect(item) {
  const s = session;
  if (item.kind !== 'live' && video.currentTime > 5) item.position = video.currentTime;
  stopEngine();
  const waits = RECONNECT_WAIT[pace(item)];
  if (s.reconnects >= waits.length) {
    reconnecting = '';
    return note(`The stream keeps dropping. ${busyLine()}`, tryAgain(), vlcButton());
  }
  const wait = waits[s.reconnects] * 1000;
  s.reconnects++;
  reconnecting = `Lost the connection. Reconnecting (${s.reconnects} of ${waits.length})…`;
  updateSpinner();
  const mine = attempt;
  setTimeout(() => { if (mine === attempt) start(item, [s.worked]); }, wait);
}

// After resuming, offer to start over for a few seconds.
let startOverTimer = 0;
function offerStartOver(position) {
  const chip = $('#startOver');
  chip.replaceChildren(el('span', {}, `Resumed at ${duration(position)}`),
    el('button', { onclick: () => { if (session) session.item.position = 0; video.currentTime = 0; video.play(); chip.hidden = true; } }, 'Start from beginning'));
  chip.hidden = false;
  clearTimeout(startOverTimer);
  startOverTimer = setTimeout(() => { chip.hidden = true; }, 12000);
}
const duration = sec => {
  const t = Math.floor(sec), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};

function saveProgress() {
  if (!playing || playing.kind === 'live' || !Number.isFinite(video.duration) || !video.currentTime) return Promise.resolve();
  return api.progress({ id: playing.id, position: video.currentTime, duration: video.duration });
}

// fromStart: ignore where it was left off.
async function play(id, { fromStart = false } = {}) {
  const item = await api.play(id);
  if (!item) return toast('That item is no longer in your playlist.');
  if (fromStart) item.position = 0;
  await saveProgress();
  playing = item;
  $('#player').hidden = false;
  $('#playing').replaceChildren(item.kind === 'live' ? el('button', { id: 'liveBadge', className: 'liveBadge', title: 'Jump to live', onclick: goLive }, 'LIVE') : '',
    item.kind === 'series' ? `${item.show} · ${episodeCode(item)}` : item.kind === 'sport' ? [item.league, item.title || item.name].filter(Boolean).join(' · ') : item.name);
  // Live streams have no fixed length: hide the seek bar and the time, which only count the buffer.
  $('#player').classList.toggle('live', item.kind === 'live');
  behind = false;
  $('#next').hidden = !item.nextId;
  if (vlcAlways && item.kind !== 'live') return openInVlc(true);
  begin(item);
}

async function closePlayer() {
  await saveProgress();
  playing = null;
  session = null;
  stopEngine();
  api.stopped();
  reconnecting = '';
  note('');
  $('#startOver').hidden = true;
  $('#player').hidden = true;
  if (document.fullscreenElement) await document.exitFullscreen();
  await api.fullscreen(false);
  if (page === 'home' || detail) await current();
}

// Many accounts allow one stream at a time, so close ours before VLC connects.
// straight: nothing was playing here yet (Settings > VLC: always open in VLC), so no need to wait.
async function openInVlc(straight = false) {
  const item = playing;
  if (!item) return;
  if (straight === true) stopEngine();     // whatever played before (the previous episode, say)
  else {
    await saveProgress();
    if (item.kind !== 'live' && video.currentTime > 5) item.position = video.currentTime;
    stopEngine();
    note('Opening in VLC…');
    await new Promise(resolve => setTimeout(resolve, 1000));   // give the provider a moment to notice
    if (playing !== item) return;
  }
  const opened = await api.vlc(item.id);
  if (opened) {
    // Movies reach VLC through Porchlight, so closing Porchlight would stop them.
    vlcWait = el('p', { className: 'small dim' });
    note(opened === 'relay' ? 'Playing in VLC. Keep Porchlight open while you watch (you can minimise it).' : 'Playing in VLC.',
      el('button', { onclick: () => { vlcWait = null; begin(item); } }, 'Play here instead'),
      reportButton());
    $('#playerNote').append(vlcWait);
  } else {
    note('Porchlight could not find VLC on this PC. If it is installed, show Porchlight where vlc.exe is.',
      el('button', { className: 'primary', onclick: async () => { if ((await api.vlcChoose()).path) openInVlc(); } }, 'Find vlc.exe…'),
      el('button', { onclick: () => api.openLink('vlc') }, 'Get VLC'),
      el('button', { onclick: () => begin(item) }, 'Play here instead'));
  }
}

video.addEventListener('timeupdate', () => {
  if (Date.now() - lastSaved > 5000) { lastSaved = Date.now(); saveProgress(); }
});
video.addEventListener('pause', () => saveProgress());

// Live: after a pause the stream carries on from where it stopped. The LIVE badge turns grey while
// behind, and clicking it jumps back to the live edge.
const liveEdge = () => (video.seekable.length ? video.seekable.end(video.seekable.length - 1) : NaN);
// (How far a stream's buffer reaches differs a lot between providers, so "behind" means the
// viewer paused since joining or last jumping to live.)
let behind = false;
function goLive() {
  const edge = liveEdge();
  if (Number.isFinite(edge)) video.currentTime = Math.max(0, edge - 3);
  behind = false;
  video.play();
  markBehind();
}
function markBehind() {
  const badge = $('#liveBadge');
  if (!badge) return;
  if (video.paused) behind = true;
  badge.classList.toggle('behind', behind);
  badge.textContent = behind ? 'GO LIVE' : 'LIVE';
}
for (const e of ['pause', 'play']) video.addEventListener(e, markBehind);
video.addEventListener('ended', async () => {
  await saveProgress();
  if (playing && playing.nextId) play(playing.nextId);
});
window.addEventListener('beforeunload', () => { saveProgress(); });
$('#back').onclick = closePlayer;
$('#next').onclick = () => playing && play(playing.nextId);
$('#full').onclick = () => api.fullscreen();

// In full screen the bar hides after a few seconds without mouse movement, even with the pointer
// resting on it (it is usually still on the Full screen button), and comes back when it moves.
let awakeTimer;
function wake() {
  $('#player').classList.add('awake');
  clearTimeout(awakeTimer);
  awakeTimer = setTimeout(() => $('#player').classList.remove('awake'), 2500);
}
function setFull(on) {
  document.body.classList.toggle('fullscreen', on);
  $('#player').classList.toggle('full', on);
  $('#full').textContent = on ? 'Exit full screen' : 'Full screen';
  if (on) wake();
  // After the video's own full screen button, Esc or Exit full screen shrinks the window but left
  // the picture covering it, title bar and all: take the picture out of full screen too.
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
api.onFullscreen(setFull);
api.isFullscreen().then(setFull);
$('#player').addEventListener('mousemove', wake);
$('#player').addEventListener('mousedown', wake);
$('#vlc').onclick = openInVlc;
document.addEventListener('keydown', e => {
  if ($('#player').hidden) return;
  if (e.key === 'Escape') { if ($('#player').classList.contains('full')) api.fullscreen(false); else closePlayer(); }
  else if (e.key === 'f') api.fullscreen();
  else if (e.key === ' ' && e.target !== video) { e.preventDefault(); if (video.paused) video.play(); else video.pause(); }
  else if (playing && playing.kind === 'live') return;
  else if (e.key === 'ArrowRight' && e.target !== video) video.currentTime += 10;
  else if (e.key === 'ArrowLeft' && e.target !== video) video.currentTime -= 10;
});
document.querySelectorAll('#nav button[data-page]').forEach(b => {
  b.onclick = () => go(b.dataset.page);
  b.prepend(icon(b.dataset.page));
});

// The title bar greys out, like other windows', while another window is in front.
window.addEventListener('focus', () => document.body.classList.remove('away'));
window.addEventListener('blur', () => document.body.classList.add('away'));
document.body.classList.toggle('away', !document.hasFocus());

// The sidebar can shrink to icons only (it does by itself in narrow windows).
function setSidebar(icons) {
  document.body.classList.toggle('icons', icons);
  const t = $('#sidebarToggle');
  t.replaceChildren(icon(icons ? 'expand' : 'collapse'), el('span', { className: 'label' }, 'Collapse'));
  t.title = icons ? 'Show labels' : 'Icons only';
}
$('#sidebarToggle').onclick = () => {
  const icons = !document.body.classList.contains('icons');
  setSidebar(icons);
  api.setPref({ key: 'sidebar', value: icons ? 'icons' : 'full' });
};
api.prefs().then(p => setSidebar(p.sidebar === 'icons'));
go('home');
api.updateStatus().then(showUpdate);
api.downloads().then(paintBadge);
api.vlcStatus().then(s => { vlcAlways = !!(s.path && s.always); });
// More than one person uses this PC: ask who is watching.
api.profiles().then(p => { paintProfile(p); if (p.list.length > 1) whoIsWatching(); });
