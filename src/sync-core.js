// Sync between Porchlight installs (PCs and TVs): the parts with no network or Electron in them.
//
// Each person has a sync code. It holds the GitHub repository that stores the sync files, a token
// that can only reach that repository, the person's id and the key their history is encrypted
// with. Every device writes one file, people/<person>/<device>, with everything it knows about
// that person: where each movie or episode was left off, what was removed from Continue watching,
// and favourites. Devices read each other's files and keep the newest change for each title, so
// no two devices ever write the same file. GitHub only ever sees encrypted bytes.
//
// The TV app (android/core/.../Sync.kt) reads and writes exactly the same code and file format.
const crypto = require('crypto');

const CODE_PREFIX = 'PL1-';
const KEEP_REMOVALS = 180 * 86400000;     // removed favourites and dismissed titles are forgotten after this

const b64url = buf => Buffer.from(buf).toString('base64url');
const randomId = () => crypto.randomBytes(6).toString('hex');
const newKey = () => b64url(crypto.randomBytes(32));

// A sync code: "PL1-" + base64url of six lines: version, repository (owner/name), token, person
// id, key (base64url, 32 bytes) and the person's name.
function makeCode({ repo, token, person, key, name }) {
  return CODE_PREFIX + b64url([1, repo, token, person, key, String(name || '').replace(/\s+/g, ' ').trim()].join('\n'));
}

function readCode(text) {
  const clean = String(text || '').replace(/\s+/g, '');
  if (!clean.startsWith(CODE_PREFIX)) throw new Error('That is not a Porchlight sync code. It starts with PL1-.');
  const lines = Buffer.from(clean.slice(CODE_PREFIX.length), 'base64url').toString('utf8').split('\n');
  const [version, repo, token, person, key, name = ''] = lines;
  if (version !== '1' || !/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !token || !/^[0-9a-f]{12}$/.test(person || '') ||
    Buffer.from(key || '', 'base64url').length !== 32) {
    throw new Error('That sync code is incomplete. Copy all of it and try again.');
  }
  return { repo, token, person, key, name };
}

// AES-256-GCM: 12-byte nonce, then the encrypted text, then the 16-byte tag (the same layout as
// Java's Cipher output, so the TV reads it as is).
function encrypt(keyText, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyText, 'base64url'), iv);
  return Buffer.concat([iv, c.update(plain, 'utf8'), c.final(), c.getAuthTag()]);
}
function decrypt(keyText, data) {
  const buf = Buffer.from(data);
  if (buf.length < 28) throw new Error('too short');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyText, 'base64url'), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8');
}

// ---------- state ----------
// { progress: { id: { pos, dur, done, at } }, gone: { id: at }, fav: { id: { on, at } } }
// Positions and lengths are seconds; at is when it changed (ms since 1970).
const emptyState = () => ({ progress: {}, gone: {}, fav: {} });
const num = x => (Number.isFinite(+x) ? +x : 0);

// The file format: short arrays instead of objects, to keep big histories small.
function toFile(state, device) {
  const progress = {}, fav = {};
  for (const [id, p] of Object.entries(state.progress)) progress[id] = [Math.round(p.pos * 10) / 10, Math.round(p.dur * 10) / 10, p.done ? 1 : 0, p.at];
  for (const [id, f] of Object.entries(state.fav)) fav[id] = [f.on ? 1 : 0, f.at];
  return JSON.stringify({ v: 1, device, at: Date.now(), progress, gone: state.gone, fav });
}

function fromFile(text) {
  const o = JSON.parse(text);
  const state = emptyState();
  for (const [id, p] of Object.entries(o.progress || {})) {
    if (Array.isArray(p) && p.length >= 4) state.progress[id] = { pos: num(p[0]), dur: num(p[1]), done: !!p[2], at: num(p[3]) };
  }
  for (const [id, at] of Object.entries(o.gone || {})) state.gone[id] = num(at);
  for (const [id, f] of Object.entries(o.fav || {})) if (Array.isArray(f) && f.length >= 2) state.fav[id] = { on: !!f[0], at: num(f[1]) };
  return state;
}

// Brings another device's changes into ours: for every title the newest change wins. Changes
// `local` in place and returns true if anything in it changed.
function merge(local, remote) {
  let changed = false;
  for (const [id, at] of Object.entries(remote.gone)) {
    if (at > (local.gone[id] || 0)) { local.gone[id] = at; changed = true; }
  }
  for (const [id, r] of Object.entries(remote.progress)) {
    const l = local.progress[id];
    if (r.at > (local.gone[id] || 0) && (!l || r.at > l.at)) { local.progress[id] = { ...r }; changed = true; }
  }
  for (const [id, at] of Object.entries(local.gone)) {
    const l = local.progress[id];
    if (l && l.at <= at) { delete local.progress[id]; changed = true; }
  }
  for (const [id, r] of Object.entries(remote.fav)) {
    const l = local.fav[id];
    if (!l || r.at > l.at) { local.fav[id] = { ...r }; changed = true; }
  }
  return changed;
}

// Old removals are dropped so the files don't grow for ever.
function prune(state, now = Date.now()) {
  for (const [id, at] of Object.entries(state.gone)) if (now - at > KEEP_REMOVALS) delete state.gone[id];
  for (const [id, f] of Object.entries(state.fav)) if (!f.on && now - f.at > KEEP_REMOVALS) delete state.fav[id];
  return state;
}

// A short fingerprint of a state, to tell whether it needs uploading again.
const fingerprint = state => crypto.createHash('sha1').update(JSON.stringify([
  Object.entries(state.progress).sort(([a], [b]) => (a < b ? -1 : 1)),
  Object.entries(state.gone).sort(([a], [b]) => (a < b ? -1 : 1)),
  Object.entries(state.fav).sort(([a], [b]) => (a < b ? -1 : 1)),
])).digest('hex');

module.exports = { makeCode, readCode, encrypt, decrypt, emptyState, toFile, fromFile, merge, prune, fingerprint, randomId, newKey, KEEP_REMOVALS };
