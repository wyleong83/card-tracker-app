import { cleanDate } from './engine.js';
// Local working copy. IndexedDB in the browser, a memory backend for tests.
export const STORES = ['cards', 'rules', 'txns', 'adjusts'];

export function memoryBackend() {
  const data = { cards: new Map(), rules: new Map(), txns: new Map(), adjusts: new Map(), meta: new Map() };
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  return {
    async getAll(s) { return [...data[s].values()].map(clone); },
    async get(s, id) { return clone(data[s].get(id)); },
    async putMany(s, rows) { for (const r of rows) data[s].set(r.id, clone(r)); },
    async clear(s) { data[s].clear(); },
  };
}

export function idbBackend(name = 'card-tracker') {
  let dbp;
  const open = () => dbp || (dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      for (const s of [...STORES, 'meta']) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB blocked'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  }));
  const run = async (stores, mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let out;
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage write failed'));
      out = fn(tx);
    });
  };
  const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
  return {
    async getAll(s) { const db = await open(); return wrap(db.transaction(s).objectStore(s).getAll()); },
    async get(s, id) { const db = await open(); return wrap(db.transaction(s).objectStore(s).get(id)); },
    async putMany(s, rows) { await run([s], 'readwrite', (tx) => { for (const r of rows) tx.objectStore(s).put(r); }); },
    async clear(s) { await run([s], 'readwrite', (tx) => { tx.objectStore(s).clear(); }); },
  };
}

export function newId() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Hand-typed sheet dates are put right on arrival; one that cannot be read becomes empty and is listed as needing a date.
const fixRow = (store, r) => (store === 'txns' && 'date' in r ? { ...r, date: cleanDate(r.date), amount: Number(r.amount) || 0 } : r);

export function createDB(backend, { now = () => Date.now() } = {}) {
  let last = 0;
  const tick = () => (last = Math.max(now(), last + 1));
  let chain = Promise.resolve();
  // one operation at a time, so a sync cannot interleave with a save
  const lock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  // Always newer than the row it replaces, even when the phone's clock runs behind the sheet's.
  const stampFor = async (store, row) => {
    const cur = row.id ? await backend.get(store, row.id) : null;
    if (cur && cur.updatedAt > last) last = cur.updatedAt;
    return tick();
  };
  const strip = ({ dirty, syncedAt, ...rest }) => rest; // eslint-disable-line no-unused-vars

  const db = {
    tick,
    all: (store, { deleted = false } = {}) => lock(async () => {
      const rows = await backend.getAll(store);
      return deleted ? rows : rows.filter((r) => !r.deleted);
    }),
    get: (store, id) => lock(() => backend.get(store, id)),
    save: (store, row) => lock(async () => {
      const r = { deleted: false, ...row, id: row.id || newId(), updatedAt: await stampFor(store, row), dirty: true };
      await backend.putMany(store, [r]);
      return strip2(r);
    }),
    saveMany: (store, rows) => lock(async () => {
      const out = [];
      for (const row of rows) out.push({ deleted: false, ...row, id: row.id || newId(), updatedAt: await stampFor(store, row), dirty: true });
      await backend.putMany(store, out);
      return out.map(strip2);
    }),
    remove: (store, id) => lock(async () => {
      const cur = await backend.get(store, id);
      if (!cur) return null;
      const r = { ...cur, deleted: true, updatedAt: await stampFor(store, cur), dirty: true };
      await backend.putMany(store, [r]);
      return strip2(r);
    }),
    state: () => lock(async () => {
      const out = {};
      for (const s of STORES) out[s] = (await backend.getAll(s)).map((r) => fixRow(s, strip2(r)));
      return out;
    }),
    getMeta: (key, def = null) => lock(async () => {
      const r = await backend.get('meta', key);
      return r ? r.value : def;
    }),
    setMeta: (key, value) => lock(() => backend.putMany('meta', [{ id: key, value }])),
    pending: () => lock(async () => {
      let n = 0;
      for (const s of STORES) n += (await backend.getAll(s)).filter((r) => r.dirty).length;
      return n;
    }),
    // rows to send, plus a snapshot so only unchanged rows are marked clean afterwards
    collectDirty: () => lock(async () => {
      const rows = {}, sent = {};
      for (const s of STORES) {
        const d = (await backend.getAll(s)).filter((r) => r.dirty);
        rows[s] = d.map(strip);
        sent[s] = d.map((r) => ({ id: r.id, updatedAt: r.updatedAt }));
      }
      return { rows, sent };
    }),
    markSent: (sent) => lock(async () => {
      for (const s of STORES) {
        const clean = [];
        for (const { id, updatedAt } of sent[s] || []) {
          const cur = await backend.get(s, id);
          if (cur && cur.updatedAt === updatedAt && cur.dirty) clean.push({ ...cur, dirty: false });
        }
        if (clean.length) await backend.putMany(s, clean);
      }
    }),
    applyServer: (rows) => lock(async () => {
      for (const s of STORES) {
        const put = [];
        for (const r of (rows && rows[s]) || []) {
          if (!r || !r.id || !(r.updatedAt > 0)) continue;
          const cur = await backend.get(s, r.id);
          if (cur && cur.updatedAt >= r.updatedAt) continue;
          const { syncedAt, ...rest } = r; // eslint-disable-line no-unused-vars
          put.push(fixRow(s, { ...(cur || {}), ...rest, deleted: !!r.deleted, dirty: false })); // keep fields an older script does not know
          if (r.updatedAt > last) last = r.updatedAt;
        }
        if (put.length) await backend.putMany(s, put);
      }
    }),
    replaceAll: (rows) => lock(async () => {
      for (const s of STORES) {
        const old = new Map((await backend.getAll(s)).map((r) => [r.id, r]));
        await backend.clear(s);
        const put = ((rows && rows[s]) || []).filter((r) => r && r.id).map((r) => { const { syncedAt, ...rest } = r; return fixRow(s, { ...(old.get(r.id) || {}), ...rest, deleted: !!r.deleted, dirty: false }); }); // eslint-disable-line no-unused-vars
        if (put.length) await backend.putMany(s, put);
      }
      await backend.putMany('meta', [{ id: 'since', value: 0 }]);
    }),
    exportJSON: () => lock(async () => {
      const out = { app: 'card-tracker', version: 1, exportedAt: new Date(now()).toISOString() };
      for (const s of STORES) out[s] = (await backend.getAll(s)).map(strip);
      return JSON.stringify(out, null, 1);
    }),
    importJSON: (text) => lock(async () => {
      let j;
      try { j = JSON.parse(text); } catch (e) { throw new Error('That file is not a backup from this app.'); }
      if (!j || j.app !== 'card-tracker') throw new Error('That file is not a backup from this app.');
      let n = 0;
      for (const s of STORES) {
        const put = [];
        for (const r of Array.isArray(j[s]) ? j[s] : []) {
          if (!r || typeof r.id !== 'string' || !(r.updatedAt > 0)) continue;
          const cur = await backend.get(s, r.id);
          if (cur && cur.updatedAt >= r.updatedAt) continue;
          put.push(fixRow(s, { ...strip(r), deleted: !!r.deleted, dirty: true }));
          n++;
        }
        if (put.length) await backend.putMany(s, put);
      }
      return n;
    }),
  };
  function strip2({ dirty, ...rest }) { return rest; } // eslint-disable-line no-unused-vars
  return db;
}
