// Keeps one copy of the training log in a private GitHub repository. Used only by the Home Screen version.
const API = 'https://api.github.com', FILE = 'training.json';
const b64 = text => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s); };
export class SyncError extends Error { constructor(kind) { super(kind); this.kind = kind; } }

export function github({ token, owner, repo }) {
  const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let sha = null;
  async function call(path, init = {}, accept = 'application/vnd.github+json') {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 20000);
    try {
      const r = await fetch(base + path, { ...init, signal: stop.signal, cache: 'no-store', headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' } });
      if (r.status === 401) throw new SyncError('key');
      if (r.status === 403 || r.status === 429) throw new SyncError(r.headers.get('x-ratelimit-remaining') === '0' || r.status === 429 ? 'busy' : 'access');
      return r;
    } catch (e) { throw e instanceof SyncError ? e : new SyncError('offline'); } finally { clearTimeout(t); }
  }
  return {
    /** The stored copy, `null` if there is none yet, or `undefined` if it hasn't changed since the last read or write. */
    async read() {
      const r = await call('/contents/');
      if (r.status === 404) { // A repository with no files yet also answers 404, so tell that apart from no access.
        if ((await call('')).status !== 200) throw new SyncError('access');
        sha = null; return null;
      }
      if (!r.ok) throw new SyncError('offline');
      const list = await r.json(), f = Array.isArray(list) ? list.find(x => x.name === FILE) : null;
      if (!f) { sha = null; return null; }
      if (f.sha === sha) return undefined;
      const b = await call(`/git/blobs/${f.sha}`, {}, 'application/vnd.github.raw+json');
      if (!b.ok) throw new SyncError('offline');
      let doc; try { doc = JSON.parse(await b.text()); } catch { throw new SyncError('damaged'); }
      sha = f.sha; return doc;
    },
    /** Save, unless another device saved first: then answers false, and the caller reads and merges again. */
    async write(doc, message) {
      const r = await call(`/contents/${FILE}`, { method: 'PUT', body: JSON.stringify({ message, content: b64(JSON.stringify(doc)), ...(sha ? { sha } : {}) }) });
      if (r.status === 409 || r.status === 422) { sha = null; return false; }
      if (r.status === 404) throw new SyncError('access');
      if (!r.ok) throw new SyncError('offline');
      sha = (await r.json()).content.sha; return true;
    },
  };
}
