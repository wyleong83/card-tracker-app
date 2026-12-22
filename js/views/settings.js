import { APP_VERSION, EXPECTED_SCRIPT_VERSION, UPDATE_STEPS, compareScript } from '../version.js';
import { h, clear, fmtDate } from '../dom.js';
import { field, input, button, confirmSheet, pill } from '../ui.js';
import { validateScriptUrl } from '../sync.js';
import { isStandalone } from './now.js';

export const title = 'Settings';
export const volatile = true;

const when = (ms) => {
  if (!ms) return 'Never';
  const d = new Date(ms);
  return `${fmtDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function render(ctx) {
  const el = h('div', { class: 'stack page' });
  const url = input({ id: 'set-url', type: 'url', value: ctx.settings.url || '', placeholder: 'https://script.google.com/macros/s/…/exec', inputmode: 'url', 'aria-label': 'Script URL' });
  const token = input({ id: 'set-token', type: 'password', value: ctx.settings.token || '', placeholder: 'Token from the sheet menu', autocomplete: 'off', 'aria-label': 'Token' });
  const msg = h('p', { class: 'status-msg', id: 'set-msg', role: 'status', 'aria-live': 'polite' });
  const info = h('dl', { class: 'kv', id: 'set-info' });
  const say = (text, bad) => { msg.textContent = text; msg.className = 'status-msg' + (bad ? ' bad' : ' good'); };
  const paintInfo = () => {
    clear(info);
    const rows = [['Last synced', when(ctx.meta.lastSyncedAt)], ['Waiting to sync', String(ctx.meta.pending || 0)],
      ['Purchases on this phone', String(ctx.live.txns.length)]];
    for (const [k, v] of rows) info.append(h('dt', { text: k }), h('dd', { text: v }));
  };
  const saveCfg = async () => {
    const bad = validateScriptUrl(url.value, location.origin);
    if (url.value.trim() && bad) { say(bad, true); return false; }
    await ctx.db.setMeta('settings', { url: url.value.trim(), token: token.value.trim() });
    await ctx.load();
    return true;
  };
  const refreshInfo = async () => { await ctx.load(); paintInfo(); };

  el.append(h('section', { class: 'panel', 'aria-labelledby': 's-conn' }, h('h2', { id: 's-conn' }, 'Google Sheet'),
    h('p', { class: 'muted' }, 'In your sheet, open the Card app menu, then Show connection details. Paste the URL and token here.'),
    field('Script URL', url), field('Token', token), msg,
    h('div', { class: 'row-wrap' },
      button('Save', { id: 'set-save', onclick: async () => { if (await saveCfg()) { say('Saved.'); ctx.paintStatus(); } } }),
      button('Test', { id: 'set-test', onclick: async () => {
        if (!(await saveCfg())) return;
        say('Testing');
        try { const r = await ctx.sync.ping(); say(`Connected to "${r.sheetName}".`); paintScriptVersion(r.scriptVersion, r.keys); } catch (e) { say(e.message, true); }
      } }),
      button('Sync now', { kind: 'primary', id: 'set-sync', onclick: async () => {
        if (!(await saveCfg())) return;
        say('Syncing');
        try {
          const r = await ctx.sync.syncNow();
          ctx.syncStatus = { kind: 'ok', text: 'Synced' };
          await ctx.load(); ctx.paintStatus(); paintInfo();
          say(`Done. Sent ${r.pushed}, received ${r.pulled}.`);
        } catch (e) { ctx.syncStatus = { kind: 'err', text: e.message }; say(e.message, true); }
        await refreshInfo();
      } })),
    info));
  paintInfo();

  // Versions: what is on this phone and what the sheet's script reports, so an out-of-date script is obvious.
  const scriptLine = h('p', { id: 'ver-script' }, 'Script: checking');
  const scriptHelp = h('p', { class: 'small', id: 'ver-help', hidden: true });
  const keysLine = h('p', { id: 'ver-keys', class: 'muted small' });
  function paintScriptVersion(v, keys) {
    keysLine.textContent = keys ? `AI keys: Gemini ${keys.gemini ? 'set' : 'not set'}, Claude backup ${keys.claude ? 'set' : 'not set'}` : '';
    const st = compareScript(v);
    scriptLine.textContent = `Script: ${v || 'older than 2026-12-20, no version'} (app expects ${EXPECTED_SCRIPT_VERSION})`;
    scriptHelp.hidden = st === 'ok' || st === 'newer';
    scriptHelp.textContent = st === 'ok' || st === 'newer' ? '' : `Your script is out of date, so some answers will be wrong. ${UPDATE_STEPS}`;
    scriptLine.className = st === 'ok' || st === 'newer' ? '' : 'error';
  }
  el.append(h('section', { class: 'panel', id: 'ver-panel', 'aria-labelledby': 's-ver' }, h('h2', { id: 's-ver' }, 'Versions'),
    h('p', { id: 'ver-app' }, `App: ${APP_VERSION}`), scriptLine, scriptHelp, keysLine));
  if (ctx.configured() && navigator.onLine) ctx.sync.ping().then((r) => paintScriptVersion(r.scriptVersion, r.keys)).catch(() => { scriptLine.textContent = 'Script: could not check. Tap Test.'; });
  else scriptLine.textContent = 'Script: connect your sheet to check.';

  el.append(h('section', { class: 'panel', 'aria-labelledby': 's-data' }, h('h2', { id: 's-data' }, 'Your data'),
    h('div', { class: 'row-wrap' },
      button('Restore from sheet', { id: 'set-restore', onclick: async () => {
        if (!(await saveCfg())) return;
        const pend = ctx.meta.pending || 0;
        const ok = await confirmSheet({ title: 'Restore from sheet?', body: ['This replaces everything on this phone with what is in the sheet.', pend ? `${pend} change${pend === 1 ? '' : 's'} not yet synced will be lost. Sync first if you want to keep them.` : 'Nothing is waiting to sync.'], ok: 'Restore', danger: true });
        if (!ok) return;
        say('Restoring');
        try { const n = await ctx.sync.restore(); await ctx.load(); ctx.paintStatus(); paintInfo(); say(`Restored ${n} rows.`); } catch (e) { say(e.message, true); }
      } }),
      button('Export backup', { id: 'set-export', onclick: async () => {
        const blob = new Blob([await ctx.db.exportJSON()], { type: 'application/json' });
        const a = h('a', { href: URL.createObjectURL(blob), download: `card-tracker-${ctx.today()}.json` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        say('Backup downloaded.');
      } }),
      button('Import backup', { id: 'set-import', onclick: () => fileIn.click() })),
    h('p', { class: 'muted small' }, 'Backups hold last 4 digits only. Receipt images are never kept.')));
  const fileIn = h('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden', id: 'import-file', tabindex: '-1', 'aria-hidden': 'true' });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files && fileIn.files[0];
    if (!f) return;
    try { const n = await ctx.db.importJSON(await f.text()); await ctx.load(); ctx.paintStatus(); paintInfo(); say(n ? `Imported ${n} rows.` : 'Nothing new in that file.'); ctx.requestSync(); }
    catch (e) { say(e.message, true); }
    fileIn.value = '';
  });
  el.append(fileIn);

  const off = ctx.offline;
  const offRow = h('div', { class: 'stack' });
  el.append(h('section', { class: 'panel', 'aria-labelledby': 's-off' }, h('h2', { id: 's-off' }, 'Offline'), offRow));
  const paintOff = async () => {
    let persisted = null;
    try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { persisted = null; }
    clear(offRow); // after the wait, so overlapping repaints cannot stack up
    offRow.append(...[
      h('p', { id: 'offline-status' }, off.ready ? pill('Offline ready', 'ok') : pill(off.supported === false ? 'Offline not supported here' : 'Getting ready for offline', 'off'), off.version ? h('span', { class: 'muted small', text: ` version ${off.version}` }) : null),
      h('p', { class: 'muted small' }, off.ready ? 'The app and receipt reader are saved on this phone. They work with no signal.' : 'The app files are still being saved. Stay online until this says Offline ready.'),
      persisted === false ? h('p', { class: 'muted small' }, 'Storage is not marked as persistent. Keep the app on your Home Screen so iOS does not clear it.') : null,
      isStandaloneNote(),
      off.updateReady ? button('Update ready. Reload', { kind: 'primary', id: 'set-update', onclick: () => off.waiting && off.waiting.postMessage({ type: 'SKIP_WAITING' }) }) : null].filter(Boolean));
  };
  function isStandaloneNote() { return isStandalone() ? null : h('p', { class: 'muted small' }, 'Tip: in Safari, tap Share, then Add to Home Screen, for the full app.'); }
  paintOff();
  ctx.hooks.offline = paintOff;
  el.append(h('section', { class: 'panel', 'aria-labelledby': 's-priv' }, h('h2', { id: 's-priv' }, 'Privacy'),
    h('ul', { class: 'plain' },
      h('li', {}, 'Receipts are read on this phone. Images are not stored or sent.'),
      h('li', {}, 'Full card numbers are never saved. Only the last four digits.'),
      h('li', {}, 'Common questions are answered on this phone and send nothing.'),
      h('li', {}, 'When Gemini answers about your records, it sees card names and banks, rules, caps, due dates, fees, perks, and purchases (shop, items, amount, date, category).'),
      h('li', {}, 'A web research question sends only card names and banks.'),
      h('li', {}, 'Card endings, expiry dates, security codes and notes are never sent to Gemini.'))));
  return { el, title };
}
