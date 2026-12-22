// Talks to the user's Apps Script web app. One POST shape, text/plain so no preflight.
import { scrubOut, scrubDeep, hideEndings } from './safe.js';

export class SyncError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export const SINCE_OVERLAP_MS = 120000; // re-read the last two minutes, so a racing hand edit is never missed

export function validateScriptUrl(url, extraOrigin = '') {
  let u;
  try { u = new URL(String(url || '').trim()); } catch (e) { return 'That does not look like a web address.'; }
  const ok = (u.origin === 'https://script.google.com' && /\/exec$/.test(u.pathname)) || (extraOrigin && u.origin === extraOrigin);
  if (!ok) return 'Use the web app URL from Apps Script. It starts with https://script.google.com and ends with /exec.';
  return '';
}

export function createSync({ db, getConfig, fetchImpl, enrich = () => ({}), timeoutMs = 20000, now = () => Date.now() }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  let running = null;
  let again = false;

  async function post(action, payload = {}) {
    const cfg = await getConfig();
    if (!cfg || !cfg.url || !cfg.token) throw new SyncError('config', 'Not connected to a sheet yet. Add the script URL and token in Settings.');
    const bad = validateScriptUrl(cfg.url, cfg.origin);
    if (bad) throw new SyncError('config', bad);
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctl && ctl.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(cfg.url, {
        method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: cfg.token, action, ...payload }),
        signal: ctl ? ctl.signal : undefined,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new SyncError('timeout', 'The sheet did not answer in 20 seconds. Try again.');
      throw new SyncError('network', 'Could not reach the sheet. Check the connection.');
    } finally { clearTimeout(timer); }
    let data;
    try { data = await res.json(); } catch (e) {
      throw new SyncError('script', 'The sheet script sent an unreadable reply. Check the deployment is set to Anyone.');
    }
    if (!data || data.ok !== true) {
      const msg = (data && data.error) || 'The sheet script refused the request.';
      throw new SyncError(/token/i.test(msg) ? 'auth' : 'server', msg);
    }
    return data;
  }

  async function runSync() {
    const { rows, sent } = await db.collectDirty();
    if (rows.txns.length) {
      const st = await db.state();
      const extra = enrich(st);
      rows.txns = rows.txns.map((t) => ({ ...t, ...(extra(t) || {}) }));
    }
    const since = await db.getMeta('since', 0);
    const reply = await post('sync', { since, rows });
    await db.applyServer(reply.rows);
    await db.markSent(sent);
    await db.setMeta('since', Math.max(0, (Number(reply.now) || 0) - SINCE_OVERLAP_MS));
    await db.setMeta('lastSyncedAt', now());
    return { pulled: Object.values(reply.rows || {}).reduce((n, a) => n + a.length, 0), pushed: Object.values(rows).reduce((n, a) => n + a.length, 0) };
  }

  return {
    post,
    ping: () => post('ping'),
    // never two syncs at once; a request during a run triggers one more run after it
    syncNow() {
      if (running) { again = true; return running; }
      running = (async () => {
        try {
          let out = await runSync();
          while (again) { again = false; out = await runSync(); }
          return out;
        } finally { running = null; again = false; }
      })();
      return running;
    },
    async restore() {
      const reply = await post('sync', { since: 0, rows: { cards: [], rules: [], txns: [], adjusts: [] } });
      await db.replaceAll(reply.rows);
      await db.setMeta('since', Math.max(0, (Number(reply.now) || 0) - SINCE_OVERLAP_MS));
      await db.setMeta('lastSyncedAt', now());
      return Object.values(reply.rows).reduce((n, a) => n + a.length, 0);
    },
    async ask(step, question, context) {
      const cards = await db.all('cards', { deleted: true });
      const ends = cards.flatMap((c) => c.last4 || []), names = cards.flatMap((c) => [c.name, c.bank]);
      return post('ask', { step, question: hideEndings(scrubOut(question), ends, names), context: hideEndings(scrubDeep(context, scrubOut), ends, names) });
    },
  };
}
