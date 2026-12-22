import { h, clear, fmtDate, fmtMonth } from '../dom.js';
import { fmtRM, round2 } from '../engine.js';
import { txnForm } from '../txnform.js';
import { sheet, button, empty, input, pill } from '../ui.js';

export const title = 'Log';
const st = { month: '', q: '', on: '' };

const shiftMonth = (key, n) => {
  const [y, m] = key.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

export function editTxn(ctx, t) {
  sheet('Edit purchase', (close) => {
    const form = txnForm(ctx, t, { idPrefix: 'ed' });
    return h('div', { class: 'stack' }, form.el,
      h('div', { class: 'row-between' },
        button('Delete', { kind: 'danger-ghost', id: 'ed-delete', onclick: async () => {
          close();
          await ctx.remove('txns', t.id);
          ctx.toast('Purchase deleted.', { label: 'Undo', onAction: async () => { await ctx.save('txns', { ...t, deleted: false }); ctx.toast('Restored.'); } });
        } }),
        button('Save', { kind: 'primary', id: 'ed-save', onclick: async () => {
          const x = form.validate();
          if (!x) return;
          close();
          await ctx.save('txns', { ...t, ...x });
          ctx.toast('Saved.');
        } })));
  });
}

export function render(ctx) {
  const today = ctx.today();
  if (!st.month || (st.on !== today && st.month === st.on.slice(0, 7))) st.month = today.slice(0, 7); // follow the calendar into a new month
  st.on = today;
  if (ctx.navigated) st.q = ''; // a search does not follow you to another tab
  const el = h('div', { class: 'stack page' });
  const list = h('div', { class: 'stack', id: 'log-list' });
  const names = new Map(ctx.state.cards.map((c) => [c.id, c]));

  const paint = () => {
    clear(list);
    const q = st.q.trim().toLowerCase();
    const rows = ctx.live.txns.filter((t) => (q ? true : !t.date || t.date.startsWith(st.month)) &&
      (!q || `${t.merchant} ${t.category} ${t.note} ${(names.get(t.cardId) || {}).name || ''} ${t.amount}`.toLowerCase().includes(q)))
      .sort((a, b) => (!a.date !== !b.date ? (a.date ? 1 : -1) : a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1));
    if (!rows.length) {
      list.append(empty(q ? 'Nothing matches' : 'No purchases this month', q ? 'Try another word, or clear the search.' : 'Scan a receipt or enter one by hand.',
        q ? null : button('Scan a receipt', { kind: 'primary', onclick: () => ctx.go('scan') })));
      return;
    }
    const total = rows.reduce((s, t) => s + t.amount, 0);
    const reward = rows.reduce((s, t) => s + (ctx.ledger.byTxn.get(t.id) || { reward: 0 }).reward, 0);
    list.append(h('p', { class: 'muted sum-line', id: 'log-sum' }, `${rows.length} purchase${rows.length === 1 ? '' : 's'} · ${fmtRM(total)} spent · ${fmtRM(round2(reward))} earned`));
    let day = null;
    let ul = null;
    for (const t of rows) {
      if (t.date !== day) {
        day = t.date;
        list.append(h('h3', { class: 'day' }, t.date ? fmtDate(t.date, true) : 'Needs a date'));
        ul = h('ul', { class: 'list card-list' });
        list.append(ul);
      }
      const L = ctx.ledger.byTxn.get(t.id) || { reward: 0, estimated: false };
      const c = names.get(t.cardId);
      ul.append(h('li', {}, h('button', { type: 'button', class: 'row tap', 'data-id': t.id, onclick: () => editTxn(ctx, t) },
        h('span', { class: 'dot', vars: { '--card': c && c.color ? c.color : 'var(--muted)' } }),
        h('span', { class: 'grow' },
          h('span', { class: 'row-title', text: t.merchant || t.category }),
          h('span', { class: 'row-sub muted' }, `${t.category} · ${c ? c.name : 'Unknown card'}`, c && c.status === 'archived' ? ' (archived)' : '')),
        h('span', { class: 'right' },
          h('span', { class: 'num', text: fmtRM(t.amount) }),
          h('span', { class: 'row-sub muted num' }, `+${fmtRM(round2(L.reward))}`, L.estimated ? ' est.' : '')))));
    }
  };

  const search = input({ id: 'log-search', type: 'search', placeholder: 'Search shop, card, category', 'aria-label': 'Search purchases', value: st.q,
    oninput: (e) => { st.q = e.target.value; paint(); monthNav.hidden = !!st.q.trim(); } });
  const monthNav = h('div', { class: 'month-nav', hidden: !!st.q.trim() },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Previous month', id: 'm-prev', onclick: () => { st.month = shiftMonth(st.month, -1); label.textContent = fmtMonth(st.month); paint(); } }, '‹'),
    h('strong', { id: 'm-label', 'aria-live': 'polite' }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Next month', id: 'm-next', onclick: () => { st.month = shiftMonth(st.month, 1); label.textContent = fmtMonth(st.month); paint(); } }, '›'));
  const label = monthNav.querySelector('#m-label');
  label.textContent = fmtMonth(st.month);
  el.append(search, monthNav, list);
  paint();
  void pill;
  return { el, title };
}
