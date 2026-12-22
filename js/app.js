// Boot, router, shared context.
import { h, clear, icon, localToday } from './dom.js';
import { createDB, idbBackend, memoryBackend, STORES } from './db.js';
import { createSync } from './sync.js';
import { ledger, round2 } from './engine.js';
import { toastHost } from './toast.js';
import * as now from './views/now.js';
import * as scan from './views/scan.js';
import * as log from './views/log.js';
import * as cards from './views/cards.js';
import * as ask from './views/ask.js';
import * as settings from './views/settings.js';

const VIEWS = { now, log, scan, cards, ask, settings };
const TABS = [['now', 'Now'], ['log', 'Log'], ['scan', 'Scan'], ['cards', 'Cards'], ['ask', 'Ask']];

// Repaint after a background sync, but never under a finger, an open sheet or a field being typed in.
let pressed = false, waiting = 0;
for (const e of ['pointerdown', 'pointerup', 'pointercancel']) window.addEventListener(e, () => { pressed = e === 'pointerdown'; }, true);
function renderWhenIdle(ctx) {
  clearTimeout(waiting);
  if (VIEWS[ctx.route].volatile) return;
  const a = document.activeElement;
  const typing = a && a.closest && a.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
  if (typing || pressed || document.querySelector('dialog[open]')) { waiting = setTimeout(() => renderWhenIdle(ctx), 300); return; }
  ctx.render();
}

async function boot() {
  const root = document.getElementById('app');
  let backend, memoryOnly = false;
  try { backend = idbBackend(); await backend.getAll('meta'); } catch (e) { backend = memoryBackend(); memoryOnly = true; }
  const db = createDB(backend);
  const ctx = {
    db, root, memoryOnly,
    state: { cards: [], rules: [], txns: [], adjusts: [] },
    settings: { url: '', token: '' },
    meta: {},
    route: 'now', params: [], hooks: {},
    online: navigator.onLine,
    syncStatus: { kind: 'idle', text: '' },
    offline: { ready: false, version: '', updateReady: false },
    ledgerCache: null,
    today: () => localToday(),
    get live() {
      const f = (a) => a.filter((r) => !r.deleted);
      return { cards: f(this.state.cards), rules: f(this.state.rules), txns: f(this.state.txns), adjusts: f(this.state.adjusts) };
    },
    get ledger() {
      if (!this.ledgerCache) this.ledgerCache = ledger(this.state);
      return this.ledgerCache;
    },
    cardName(id) { const c = this.state.cards.find((x) => x.id === id && !x.deleted); return c ? c.name : 'Unknown card'; },
    async load() {
      const st = await db.state();
      this.state = st;
      this.ledgerCache = null;
      this.settings = (await db.getMeta('settings', null)) || { url: '', token: '' };
      this.meta = {
        lastSyncedAt: await db.getMeta('lastSyncedAt', 0),
        pending: await db.pending(),
        firstRunDone: await db.getMeta('firstRunDone', false),
      };
    },
    async refresh() { await this.load(); this.render(); },
    // background changes (sync finishing) must not wipe a form the user is typing in
    async refreshSoft() { await this.load(); paintStatus(this); renderWhenIdle(this); },
    async save(store, row) { const r = await db.save(store, row); await this.refresh(); this.requestSync(); return r; },
    async saveMany(store, rows) { const r = await db.saveMany(store, rows); await this.refresh(); this.requestSync(); return r; },
    async remove(store, id) { const r = await db.remove(store, id); await this.refresh(); this.requestSync(); return r; },
    go(route) { location.hash = '#/' + route; },
    toast: (...a) => toastHost.show(...a),
    configured() { return !!(this.settings.url && this.settings.token); },
    render() { render(ctx); },
    paintStatus() { paintStatus(ctx); },
  };
  ctx.sync = createSync({
    db,
    getConfig: async () => ({ ...(await db.getMeta('settings', null) || {}), origin: location.origin }),
    enrich: (st) => {
      const l = ledger(st);
      const names = new Map(st.cards.map((c) => [c.id, c.name]));
      return (t) => ({ cardName: names.get(t.cardId) || '', rewardRM: round2((l.byTxn.get(t.id) || { reward: 0 }).reward) });
    },
  });

  let timer = null;
  ctx.requestSync = (immediate = false) => {
    if (!ctx.configured()) return Promise.resolve(null);
    clearTimeout(timer);
    const run = async () => {
      if (!navigator.onLine) { ctx.syncStatus = { kind: 'offline', text: 'Offline' }; paintStatus(ctx); return null; }
      ctx.syncStatus = { kind: 'busy', text: 'Syncing' };
      paintStatus(ctx);
      try {
        const r = await ctx.sync.syncNow();
        ctx.syncStatus = { kind: 'ok', text: 'Synced' };
        await ctx.refreshSoft();
        return r;
      } catch (e) {
        ctx.syncStatus = { kind: 'err', text: e.message || 'Sync failed' };
        await ctx.refreshSoft();
        return null;
      }
    };
    if (immediate) return run();
    return new Promise((resolve) => { timer = setTimeout(() => resolve(run()), 1500); });
  };

  window.addEventListener('online', () => { ctx.online = true; ctx.requestSync(true); paintStatus(ctx); });
  window.addEventListener('offline', () => { ctx.online = false; ctx.syncStatus = { kind: 'offline', text: 'Offline' }; paintStatus(ctx); });
  window.addEventListener('hashchange', () => { parseRoute(ctx); render(ctx); });
  window.addEventListener('pageshow', () => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ctx.requestSync(true); });

  await ctx.load();
  parseRoute(ctx);
  render(ctx);
  registerSW(ctx);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (ctx.configured()) ctx.requestSync(true);
  window.__ctx = ctx; // read by the browser tests
}

function parseRoute(ctx) {
  const parts = (location.hash.replace(/^#\/?/, '') || 'now').split('/');
  ctx.route = VIEWS[parts[0]] ? parts[0] : 'now';
  ctx.params = parts.slice(1).map(decodeURIComponent);
}

let current = { route: null, handle: null };
function render(ctx) {
  const root = ctx.root;
  let shell = root.querySelector('.shell');
  if (!shell) {
    clear(root);
    shell = h('div', { class: 'shell' },
      h('header', { class: 'topbar' },
        h('h1', { class: 'title', id: 'page-title' }),
        h('span', { class: 'sync-pill', id: 'sync-pill', role: 'status', 'aria-live': 'polite' }),
        h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings', id: 'gear' }, icon('gear'))),
      h('div', { class: 'banner-slot', id: 'banner-slot' }),
      h('main', { class: 'view', id: 'view', tabindex: '-1' }),
      h('nav', { class: 'tabbar', 'aria-label': 'Main' }, TABS.map(([r, label]) => h('a', {
        href: '#/' + r, class: 'tab' + (r === 'scan' ? ' tab-scan' : ''), 'data-route': r,
      }, h('span', { class: 'tab-ico' }, icon(r, r === 'scan' ? 26 : 22)), h('span', { class: 'tab-label', text: label })))));
    root.append(shell, toastHost.el);
  }
  const mod = VIEWS[ctx.route];
  ctx.navigated = current.route !== ctx.route;
  const view = shell.querySelector('#view');
  const keepScroll = current.route === ctx.route ? view.scrollTop : 0;
  if (current.handle && current.handle.destroy) current.handle.destroy();
  const open = current.route === ctx.route ? [...view.querySelectorAll('details[open][id]')].map((d) => d.id) : [];
  let out;
  try { out = mod.render(ctx); } catch (e) { // one bad record must never lock you out of the other tabs
    console.error(e);
    out = { el: h('div', { class: 'stack page' }, h('section', { class: 'panel', role: 'alert' }, h('h2', {}, 'This page could not be shown'), h('p', { text: String((e && e.message) || e) }), h('p', { class: 'muted' }, 'Your data is safe. The other tabs still work.'))) };
  }
  clear(view);
  view.append(out.el);
  for (const id of open) { const d = document.getElementById(id); if (d) d.open = true; }
  current = { route: ctx.route, handle: out };
  view.scrollTop = keepScroll;
  shell.querySelector('#page-title').textContent = out.title || mod.title || '';
  shell.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.route === ctx.route) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  document.title = (out.title || 'Card Tracker') + ' · Card Tracker';
  paintStatus(ctx);
  paintBanner(ctx);
}

function paintStatus(ctx) {
  const el = document.getElementById('sync-pill');
  if (!el) return;
  const pend = ctx.meta.pending || 0;
  let text = '', kind = '';
  if (!ctx.configured()) { text = ''; }
  else if (!navigator.onLine) { text = pend ? `Offline · ${pend} waiting` : 'Offline'; kind = 'off'; }
  else if (ctx.syncStatus.kind === 'busy') { text = 'Syncing'; kind = 'busy'; }
  else if (ctx.syncStatus.kind === 'err') { text = 'Sync failed'; kind = 'err'; el.title = ctx.syncStatus.text; }
  else if (pend) { text = `${pend} to sync`; kind = 'off'; }
  else if (ctx.meta.lastSyncedAt) { text = 'Synced'; kind = 'ok'; }
  el.textContent = text;
  el.className = 'sync-pill ' + kind;
  el.hidden = !text;
}

function paintBanner(ctx) {
  const slot = document.getElementById('banner-slot');
  if (!slot) return;
  clear(slot);
  if (ctx.memoryOnly) slot.append(h('div', { class: 'banner', role: 'alert' }, h('span', { text: 'This browser blocks storage, so changes are lost when you close the app.' })));
  if (ctx.offline.updateReady) {
    slot.append(h('div', { class: 'banner', role: 'status' }, h('span', { text: 'Update ready' }),
      h('button', { type: 'button', class: 'btn small primary', onclick: () => applyUpdate(ctx) }, 'Reload')));
  }
}

function applyUpdate(ctx) {
  const w = ctx.offline.waiting;
  if (w) w.postMessage({ type: 'SKIP_WAITING' });
}

async function registerSW(ctx) {
  if (!('serviceWorker' in navigator)) { ctx.offline.supported = false; return; }
  ctx.offline.supported = true;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
    ctx.offline.reg = reg;
    let reloading = false;
    const hadController = !!navigator.serviceWorker.controller;
    // first install claims the page: no reload. A reload only follows an update the user accepted.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading || !hadController) return; reloading = true; location.reload(); });
    const watch = (worker) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) { ctx.offline.updateReady = true; ctx.offline.waiting = worker; paintBanner(ctx); if (ctx.hooks.offline) ctx.hooks.offline(); }
        if (worker.state === 'activated') checkStatus(ctx);
      });
    };
    if (reg.waiting && navigator.serviceWorker.controller) { ctx.offline.updateReady = true; ctx.offline.waiting = reg.waiting; paintBanner(ctx); }
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'STATUS') { ctx.offline.ready = !!e.data.ready; ctx.offline.version = e.data.version; ctx.offline.count = e.data.count; if (ctx.hooks.offline) ctx.hooks.offline(); }
    });
    await navigator.serviceWorker.ready;
    checkStatus(ctx);
    reg.update().catch(() => {});
  } catch (e) {
    ctx.offline.error = e.message;
  }
}
function checkStatus(ctx) {
  const w = navigator.serviceWorker.controller || (ctx.offline.reg && ctx.offline.reg.active);
  if (w) w.postMessage({ type: 'STATUS' });
  else navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage({ type: 'STATUS' }));
}

boot().catch((e) => {
  const root = document.getElementById('app');
  clear(root);
  root.append(h('div', { class: 'pad' }, h('h1', { text: 'Could not start' }), h('p', { text: String(e && e.message || e) })));
  console.error(e);
});
void STORES;
