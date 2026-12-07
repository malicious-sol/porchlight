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

let toastTimer;
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5000);
}
window.addEventListener('unhandledrejection', e => toast(e.reason.message || String(e.reason)));

function art(item, className) {
  const initials = item.name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const box = el('div', { className }, el('span', { className: 'initials' }, initials));
  if (item.logo) box.append(el('img', { src: item.logo, loading: 'lazy', alt: '', onerror: e => e.target.remove() }));
  return box;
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

function card(item, { onRemove } = {}) {
  const poster = art(item, 'poster');
  if (item.progress) poster.append(el('div', { className: 'meter' }, bar(item.progress)));
  const title = item.kind === 'series' ? item.show : item.name;
  const sub = item.kind === 'series' ? episodeCode(item) : item.kind === 'show' ? `${item.count} episode${item.count === 1 ? '' : 's'}` : item.kind === 'live' ? 'Live' : '';
  return el('div', { className: 'card' },
    el('button', { className: 'open', title: item.name, onclick: () => item.kind === 'show' ? showPage(item.id) : play(item.id) },
      poster, el('div', { className: 'title' }, title), el('div', { className: 'sub' }, sub)),
    star(item),
    onRemove && el('button', { className: 'remove', title: 'Remove from continue watching', onclick: onRemove }, '✕'));
}

let page = 'home';
let openShow = null;
let current = () => {};

async function go(name) {
  page = name;
  openShow = null;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.page === name));
  const summary = await api.summary();
  if (!summary.configured && name !== 'settings') return go('settings');
  current = { home: homePage, live: livePage, movie: () => gridPage('movie', 'Movies'), show: () => gridPage('show', 'Shows'), search: searchPage, settings: settingsPage }[name];
  await current();
}

function screen(...nodes) {
  main.replaceChildren(...nodes);
}

async function homePage() {
  const { continueWatching, favourites } = await api.home();
  const body = el('div', { className: 'page' }, el('h1', {}, 'Home'));
  body.append(el('h2', {}, 'Continue watching'));
  body.append(continueWatching.length
    ? el('div', { className: 'grid' }, continueWatching.map(i => card(i, { onRemove: async () => { await api.dismiss(i.id); homePage(); } })))
    : el('p', { className: 'dim' }, 'Movies and episodes you start will show up here.'));
  body.append(el('h2', {}, 'Favourites'));
  body.append(favourites.length
    ? el('div', { className: 'grid' }, favourites.map(i => card(i)))
    : el('p', { className: 'dim' }, 'Press ☆ on any channel, movie or show to pin it here.'));
  screen(el('div', { className: 'scroll' }, body));
}

// Category column plus a lazily loaded list, shared by Live TV, Movies and Shows.
async function browser(kind, title, container, makeNode) {
  const groups = await api.groups(kind);
  const state = { group: '', query: '', favourites: false, offset: 0, total: 0, loading: false, run: 0 };
  const groupColumn = el('div', { className: 'groups' });
  const count = el('span', { className: 'dim' });

  async function load(reset) {
    if (reset) { state.run++; state.offset = 0; state.loading = false; container.replaceChildren(); container.scrollTop = 0; }
    if (state.loading) return;
    state.loading = true;
    const run = state.run;
    const r = await api.list({ kind, group: state.group, query: state.query, favourites: state.favourites, offset: state.offset });
    if (run !== state.run) return;
    state.total = r.total;
    state.offset += r.items.length;
    count.textContent = r.total.toLocaleString();
    container.append(...r.items.map(makeNode));
    if (!r.total) container.append(el('p', { className: 'dim' }, 'Nothing here yet.'));
    state.loading = false;
  }
  container.addEventListener('scroll', () => {
    if (state.offset < state.total && container.scrollTop + container.clientHeight > container.scrollHeight - 600) load(false);
  });

  const choose = (button, group, favourites) => {
    state.group = group; state.favourites = favourites;
    groupColumn.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === button));
    load(true);
  };
  const entry = (label, n, group, favourites = false) => {
    const b = el('button', { onclick: () => choose(b, group, favourites) }, el('span', {}, label), n !== null && el('span', { className: 'dim' }, String(n)));
    return b;
  };
  const all = entry('All', null, '');
  all.classList.add('on');
  groupColumn.append(all, entry('★ Favourites', null, '', true), ...groups.map(g => entry(g.name, g.count, g.name)));

  let timer;
  const search = el('input', { type: 'search', placeholder: `Filter ${title.toLowerCase()}`, oninput: e => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.query = e.target.value; load(true); }, 250);
  } });
  await load(true);
  return { header: el('div', { className: 'bar' }, el('h1', {}, title), count, search), groupColumn };
}

async function gridPage(kind, title) {
  const grid = el('div', { className: 'grid scroll' });
  const { header, groupColumn } = await browser(kind, title, grid, i => card(i));
  screen(header, el('div', { className: 'browse' }, groupColumn, grid));
}

let selectedChannel = null;
async function livePage() {
  const channels = el('div', { className: 'channels' });
  const guide = el('div', { className: 'guide' }, el('p', { className: 'dim' }, 'Choose a channel to see what is on. Double-click to watch.'));

  async function select(item, row) {
    selectedChannel = item.id;
    channels.querySelectorAll('.channel').forEach(r => r.classList.toggle('on', r === row));
    const listings = await api.guide(item.id);
    if (selectedChannel !== item.id) return;
    guide.replaceChildren(
      el('h2', {}, item.name),
      el('button', { className: 'primary', onclick: () => play(item.id) }, 'Watch'),
      ...(listings.length ? listings.map(p => el('div', { className: 'programme' },
        el('time', {}, `${clock(p.start)} – ${clock(p.stop)}`), el('div', {}, p.title), el('div', { className: 'dim' }, p.desc)))
        : [el('p', { className: 'dim' }, 'No listings for this channel.')]));
  }

  const row = item => {
    const info = el('div', { className: 'info' }, el('div', {}, item.name));
    if (item.now) info.append(el('div', { className: 'dim' }, item.now.title), bar((Date.now() - item.now.start) / (item.now.stop - item.now.start)));
    const node = el('div', { className: 'channel', tabIndex: 0,
      onclick: () => select(item, node), ondblclick: () => play(item.id),
      onkeydown: e => { if (e.key === 'Enter') { if (selectedChannel === item.id) play(item.id); else select(item, node); } } },
      art(item, 'logo'), info, star(item));
    return node;
  };
  const { header, groupColumn } = await browser('live', 'Live TV', channels, row);
  screen(header, el('div', { className: 'live' }, groupColumn, channels, guide));
}

async function showPage(id, season) {
  const show = await api.show(id);
  if (!show) return;
  openShow = { id, season };
  current = () => showPage(openShow.id, openShow.season);
  const seasons = [...new Set(show.episodes.map(e => e.season))];
  const started = [...show.episodes].reverse().find(e => e.progress);
  const active = seasons.includes(season) ? season : started ? started.season : seasons[0];
  openShow.season = active;
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page' },
    el('button', { onclick: () => go(page) }, '← Back'),
    el('h2', {}, show.name),
    el('div', { className: 'tabs' }, seasons.map(s => el('button', { className: s === active ? 'on' : '', onclick: () => showPage(id, s) }, `Season ${s}`))),
    show.episodes.filter(e => e.season === active).map(e => el('button', { className: 'episode', onclick: () => play(e.id) },
      el('b', {}, e.episode ? `E${e.episode}` : '▶'), el('span', {}, e.name),
      e.progress ? el('div', { className: 'meter' }, bar(e.progress)) : null)))));
}

let lastSearch = '';
async function searchPage() {
  const results = el('div', {});
  let timer, run = 0;
  async function search(q) {
    lastSearch = q;
    const mine = ++run;
    if (q.trim().length < 2) return results.replaceChildren(el('p', { className: 'dim' }, 'Type at least two letters.'));
    const kinds = [['live', 'Live TV'], ['movie', 'Movies'], ['show', 'Shows']];
    const found = await Promise.all(kinds.map(([kind]) => api.list({ kind, query: q, limit: 24 })));
    if (mine !== run) return;
    const blocks = kinds.flatMap(([, label], n) => found[n].total
      ? [el('h2', {}, `${label} (${found[n].total})`), el('div', { className: 'grid' }, found[n].items.map(i => card(i)))] : []);
    results.replaceChildren(...(blocks.length ? blocks : [el('p', { className: 'dim' }, 'No matches.')]));
  }
  const input = el('input', { type: 'search', placeholder: 'Search channels, movies and shows', value: lastSearch,
    oninput: e => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value), 250); } });
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page' }, el('h1', {}, 'Search'), input, results)));
  input.focus();
  await search(lastSearch);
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
  const reload = el('button', { type: 'button', onclick: () => busy(loading, async () => { await api.refresh(); await settingsPage(); }) }, 'Refresh library and guide');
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
    field('Guide (EPG) link', epg),
    field('Extra playlists', extra),
    field('User agent', agent),
    el('div', { className: 'actions' }, buttons));

  const c = summary.counts;
  screen(el('div', { className: 'scroll' }, el('div', { className: 'page' },
    el('h1', {}, s.hasUrl ? 'Settings' : 'Welcome to Porchlight'),
    form, status,
    summary.loadedAt ? el('div', {},
      el('h2', {}, 'Library'),
      el('p', {}, [[c.live, 'channel'], [c.movie, 'movie'], [c.show, 'show']].map(([n, w]) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`).join(', ')),
      summary.notes.map(n => el('p', { className: 'dim' }, n)),
      el('p', { className: 'dim' }, `Last updated ${new Date(summary.loadedAt).toLocaleString()}`),
      summary.guideAt ? el('p', { className: 'dim' }, `Guide updated ${new Date(summary.guideAt).toLocaleString()}. It refreshes by itself every 12 hours.`) : null) : null)));
}

// ---------- player ----------
const video = $('#video');
const START_TIMEOUT = 15000;   // nothing playing by then: the channel is probably offline
const STALL_TIMEOUT = 12000;   // stuck loading this long after it was playing: reconnect
const MAX_RECONNECTS = 4;
let playing = null, engine = null, attempt = 0, lastSaved = 0;
let session = null;            // { item, worked: the engine that played it, reconnects }
let watchdog = 0, healthy = 0;

function note(text, ...buttons) {
  const box = $('#playerNote');
  box.replaceChildren(...(text ? [el('p', {}, text)] : []), ...(text && buttons.length ? [el('div', { className: 'actions' }, buttons)] : []));
  box.hidden = !text;
}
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

function begin(item) {
  session = { item, worked: null, reconnects: 0 };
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
    note('Nothing is coming through. The channel may be offline, or your provider may be busy.', tryAgain(), vlcButton());
  }, START_TIMEOUT);
  video.onerror = fail;
  video.onended = () => { if (item.kind === 'live') fail(); };
  video.onloadedmetadata = () => { if (item.position > 5 && item.kind !== 'live') video.currentTime = item.position; };
  video.onplaying = () => {
    if (mine !== attempt) return;
    clearTimeout(watchdog);
    clearTimeout(healthy);
    s.worked = method;
    note('');
    healthy = setTimeout(() => { s.reconnects = 0; }, 60000);
  };
  video.onwaiting = () => {
    if (mine !== attempt || !s.worked) return;
    clearTimeout(watchdog);
    clearTimeout(healthy);
    watchdog = setTimeout(fail, STALL_TIMEOUT);
  };
  if (method === 'hls' && window.Hls && Hls.isSupported()) {
    let recovered = false;
    engine = new Hls(hlsConfig);
    engine.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; engine.recoverMediaError(); }
      else fail();
    });
    engine.loadSource(item.url);
    engine.attachMedia(video);
  } else if (method === 'mpegts' && window.mpegts && mpegts.isSupported()) {
    engine = mpegts.createPlayer({ type: 'mpegts', isLive: item.kind === 'live', url: item.url });
    engine.on(mpegts.Events.ERROR, fail);
    engine.attachMediaElement(video);
    engine.load();
  } else if (method === 'native') {
    video.src = item.url;
  } else return fail();
  video.play().catch(() => {});
}

function reconnect(item) {
  const s = session;
  if (item.kind !== 'live' && video.currentTime > 5) item.position = video.currentTime;
  stopEngine();
  if (s.reconnects >= MAX_RECONNECTS) {
    return note('The stream keeps dropping. Your connection or your provider may be having trouble.', tryAgain(), vlcButton());
  }
  s.reconnects++;
  note(`Lost the stream. Reconnecting (${s.reconnects} of ${MAX_RECONNECTS})…`);
  const mine = attempt;
  setTimeout(() => { if (mine === attempt) start(item, [s.worked]); }, 1000 * s.reconnects);
}

function saveProgress() {
  if (!playing || playing.kind === 'live' || !Number.isFinite(video.duration) || !video.currentTime) return Promise.resolve();
  return api.progress({ id: playing.id, position: video.currentTime, duration: video.duration });
}

async function play(id) {
  const item = await api.play(id);
  if (!item) return toast('That item is no longer in your playlist.');
  await saveProgress();
  playing = item;
  $('#player').hidden = false;
  $('#playing').textContent = item.kind === 'series' ? `${item.show} · ${episodeCode(item)}` : item.name;
  $('#next').hidden = !item.nextId;
  begin(item);
}

async function closePlayer() {
  await saveProgress();
  playing = null;
  session = null;
  stopEngine();
  note('');
  $('#player').hidden = true;
  if (document.fullscreenElement) await document.exitFullscreen();
  await api.fullscreen(false);
  if (page === 'home' || openShow) await current();
}

// Many accounts allow one stream at a time, so close ours before VLC connects.
async function openInVlc() {
  const item = playing;
  if (!item) return;
  await saveProgress();
  if (item.kind !== 'live' && video.currentTime > 5) item.position = video.currentTime;
  stopEngine();
  note('Opening in VLC…');
  await new Promise(resolve => setTimeout(resolve, 1000));   // give the provider a moment to notice
  if (playing !== item) return;
  if (await api.vlc(item.id)) {
    note('Playing in VLC.', el('button', { onclick: () => begin(item) }, 'Play here instead'));
  } else {
    toast('VLC was not found. Install it from videolan.org and try again.');
    begin(item);
  }
}

video.addEventListener('timeupdate', () => {
  if (Date.now() - lastSaved > 5000) { lastSaved = Date.now(); saveProgress(); }
});
video.addEventListener('pause', () => saveProgress());
video.addEventListener('ended', async () => {
  await saveProgress();
  if (playing && playing.nextId) play(playing.nextId);
});
window.addEventListener('beforeunload', () => { saveProgress(); });
$('#back').onclick = closePlayer;
$('#next').onclick = () => playing && play(playing.nextId);
$('#full').onclick = () => api.fullscreen();
$('#vlc').onclick = openInVlc;
document.addEventListener('keydown', e => {
  if ($('#player').hidden) return;
  if (e.key === 'Escape') closePlayer();
  else if (e.key === 'f') api.fullscreen();
  else if (e.key === ' ' && e.target !== video) { e.preventDefault(); if (video.paused) video.play(); else video.pause(); }
  else if (e.key === 'ArrowRight' && e.target !== video) video.currentTime += 10;
  else if (e.key === 'ArrowLeft' && e.target !== video) video.currentTime -= 10;
});
document.querySelectorAll('#nav button').forEach(b => { b.onclick = () => go(b.dataset.page); });
go('home');
