// Sync through a private GitHub repository (see sync-core.js for the format). This file only
// talks to GitHub: list a person's files, read the other devices' files, write ours.
const core = require('./sync-core');

const API = process.env.PORCHLIGHT_GITHUB_API || 'https://api.github.com';

class SyncError extends Error {}

// Plain words for what GitHub answered.
function explain(status, what) {
  if (status === 401) return 'GitHub turned the token down. It may have expired or been deleted: make a new one and set up sync again.';
  if (status === 403 || status === 429) return what === 'write'
    ? 'The token can read the sync repository but not write to it. Give it "Contents: Read and write".'
    : 'GitHub refused for now (too many requests, or the token lacks access). Porchlight will try again later.';
  if (status === 404) return 'The sync repository was not found, or the token cannot reach it.';
  return `GitHub answered ${status}.`;
}

function createGitHub(fetch) {
  async function call(token, method, path, body, extra = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new SyncError('Could not reach GitHub. Check the internet connection.');
    }
    const json = res.status === 204 || res.status === 304 ? null : await res.json().catch(() => null);
    return { status: res.status, json, etag: res.headers.get('etag') };
  }

  return {
    // "name" or "owner/name" -> "owner/name", checked to be private and reachable.
    async checkRepo(token, repo) {
      repo = String(repo || '').trim().replace(/^https:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
      token = String(token || '').trim();
      if (!token) throw new SyncError('Paste the GitHub token first.');
      if (!repo) throw new SyncError('Type the name of the private repository for sync.');
      if (!repo.includes('/')) {
        const me = await call(token, 'GET', '/user');
        if (me.status !== 200 || !me.json || !me.json.login) throw new SyncError(explain(me.status));
        repo = `${me.json.login}/${repo}`;
      }
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new SyncError('That repository name does not look right. Use owner/name.');
      const r = await call(token, 'GET', `/repos/${repo}`);
      if (r.status === 404) throw new SyncError(`GitHub could not find ${repo}. Create it as a private repository, and give the token access to it.`);
      if (r.status !== 200) throw new SyncError(explain(r.status));
      if (!r.json.private) throw new SyncError(`${repo} is public. Sync needs a private repository, so nobody else can see the files.`);
      return repo;
    },

    // The person's files: [{ name, sha }]. Unchanged since last time (same etag): null.
    async list(link, etag) {
      const r = await call(link.token, 'GET', `/repos/${link.repo}/contents/people/${link.person}`, null, etag ? { 'If-None-Match': etag } : {});
      if (r.status === 304) return null;
      if (r.status === 404) {
        // No files yet is fine, as long as the repository itself is there.
        const repo = await call(link.token, 'GET', `/repos/${link.repo}`);
        if (repo.status !== 200) throw new SyncError(explain(repo.status));
        return { files: [], etag: '' };
      }
      if (r.status !== 200 || !Array.isArray(r.json)) throw new SyncError(explain(r.status));
      return { files: r.json.filter(f => f.type === 'file').map(f => ({ name: f.name, sha: f.sha })), etag: r.etag || '' };
    },

    async read(link, sha) {
      const r = await call(link.token, 'GET', `/repos/${link.repo}/git/blobs/${sha}`);
      if (r.status !== 200 || !r.json || typeof r.json.content !== 'string') throw new SyncError(explain(r.status));
      return Buffer.from(r.json.content, 'base64');
    },

    // Writes our file. sha: the file's current version, if it exists. Returns the new sha.
    async write(link, device, bytes, sha) {
      const path = `/repos/${link.repo}/contents/people/${link.person}/${device}`;
      const put = s => call(link.token, 'PUT', path, { message: 'Porchlight sync', content: Buffer.from(bytes).toString('base64'), ...(s ? { sha: s } : {}) });
      let r = await put(sha);
      if (r.status === 409 || r.status === 422) {
        // Our idea of the file's version was out of date: look it up and try once more.
        const now = await call(link.token, 'GET', path);
        r = await put(now.status === 200 && now.json ? now.json.sha : undefined);
      }
      if (r.status !== 200 && r.status !== 201) throw new SyncError(explain(r.status, 'write'));
      return r.json && r.json.content ? r.json.content.sha : '';
    },
  };
}

// One sync of one person: read what the other devices wrote, merge it into `state`, and write
// ours if it changed. `memo` keeps what we saw last time ({ etag, seen: { device: sha }, mine, fp }).
// Returns { changed, memo, unreadable }.
async function syncOnce(github, link, device, state, memo = {}) {
  memo = { seen: {}, ...memo };
  let changed = false, unreadable = 0;
  const listing = await github.list(link, memo.mine ? memo.etag : '');
  if (listing) {
    memo.etag = listing.etag;
    for (const f of listing.files) {
      if (f.name === device) { memo.mine = f.sha; continue; }
      if (memo.seen[f.name] === f.sha) continue;
      try {
        const remote = core.fromFile(core.decrypt(link.key, await github.read(link, f.sha)));
        if (core.merge(state, remote)) changed = true;
        memo.seen[f.name] = f.sha;
      } catch (e) {
        if (e instanceof SyncError) throw e;
        unreadable++;          // written with another key (an old code?): skipped
      }
    }
  }
  core.prune(state);
  const fp = core.fingerprint(state);
  if (fp !== memo.fp || !memo.mine) {
    memo.mine = await github.write(link, device, core.encrypt(link.key, core.toFile(state, device)), memo.mine);
    memo.fp = fp;
    memo.etag = '';            // our own write changed the listing
  }
  return { changed, memo, unreadable };
}

module.exports = { createGitHub, syncOnce, SyncError };
