import { h, clear, fmtDate, fmtMonth } from '../dom.js';
import { CATEGORIES, recommend, capStatus, summary, fmtRM, ruleMatches, addDays, usedFirstReason, poolKey, totalPoolKey } from '../engine.js';
import { cardLabel } from '../txnform.js';
import { chips, segmented, field, input, gauge, bars, empty, pill, button } from '../ui.js';
import { parseMoney } from '../ui.js';
import { alerts, bestToday, missed } from '../insights.js';
import { editTxn } from './log.js';

export const title = 'Now';
const st = { category: 'Groceries', amount: '', channel: 'store', date: '', on: '' };
// Slow sums are kept until the saved data or the day changes.
const memo = new WeakMap();
function kept(ctx, key, fn) {
  let m = memo.get(ctx.state);
  if (!m) memo.set(ctx.state, m = new Map());
  if (!m.has(key)) m.set(key, fn());
  return m.get(key);
}

export function isStandalone() {
  return window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
}

function firstRun(ctx) {
  const done = () => ctx.db.setMeta('firstRunDone', true).then(() => ctx.refresh());
  return h('section', { class: 'panel welcome', 'aria-labelledby': 'wl' },
    h('h2', { id: 'wl' }, 'Set up in three steps'),
    h('p', { class: 'muted' }, 'Pick what suits you. You can do the rest later.'),
    h('div', { class: 'stack' },
      button('Connect my sheet', { kind: 'primary', id: 'fr-connect', onclick: () => ctx.go('settings') }),
      button('Add a card by hand', { id: 'fr-add', onclick: () => { location.hash = '#/cards/new'; } }),
      isStandalone() ? null : h('div', { class: 'tip' },
        h('strong', {}, 'Install on your Home Screen'),
        h('p', {}, 'In Safari, tap the Share button, then Add to Home Screen. It then opens full screen and works offline.')),
      button('Skip for now', { kind: 'ghost', id: 'fr-skip', onclick: done })));
}

export function describeSplits(ctx, splits) {
  return splits.map((s) => {
    const r = ctx.state.rules.find((x) => x.id === s.ruleId);
    return { name: r ? r.name : 'Rule', spend: s.spend, reward: s.reward };
  });
}

export function renderAnswer(ctx, target, query) {
  clear(target);
  const recs = recommend(ctx.state, query);
  const perHundred = !(query.amount > 0);
  if (!recs.length) {
    target.append(empty('No active cards', 'Add a card, or switch one on, to get an answer.', button('Add a card', { kind: 'primary', onclick: () => { location.hash = '#/cards/new'; } })));
    return;
  }
  const best = recs[0];
  const basis = perHundred ? 'per RM100' : `on ${fmtRM(query.amount)}`;
  const none = recs.every((r) => r.reward <= 0 && !r.unknown);
  const parts = describeSplits(ctx, best.splits).filter((p) => p.reward > 0 || best.unknown);
  const needMin = best.blocked.find((b) => b.why === 'minSpend');
  target.append(
    h('div', { class: 'answer', 'data-card': best.card.id, vars: { '--card': best.card.color || 'var(--accent)' } },
      h('div', { class: 'answer-kicker' }, none ? 'No card earns a rebate here' : 'Use this card'),
      h('div', { class: 'answer-name', id: 'best-card', text: best.card.name }),
      h('div', { class: 'answer-reward' },
        h('span', { class: 'num big', id: 'best-reward', text: fmtRM(best.reward) }),
        h('span', { class: 'muted', text: ` ${basis}` }),
        best.estimated ? pill('estimate', 'est') : null),
      parts.length ? h('ul', { class: 'why' }, parts.map((p) => h('li', {}, query.amount > 0 && parts.length > 1 ? `${fmtRM(p.spend)} at ` : '', p.name))) : null,
      best.usedFirst ? h('p', { class: 'why-first', id: 'used-first', text: usedFirstReason(best.usedFirst) }) : null,
      best.unknown ? h('p', { class: 'note' }, 'The rate for this card is not set, so the reward is unknown. Set it in Cards.') : null,
      best.unlocked > 0 ? h('p', { class: 'note', id: 'unlock-note' }, `Includes ${fmtRM(best.unlocked)} this purchase unlocks on what you already spent.`) : null,
      needMin ? h('p', { class: 'note' }, `Spend ${fmtRM(needMin.toGo)} more this cycle on this card to unlock ${needMin.rule.name}.`) : null));
  if (recs.length > 1) {
    target.append(h('div', { class: 'next' }, h('h3', {}, 'Next best'),
      h('ul', { class: 'list' }, recs.slice(1, 3).map((r) => h('li', { class: 'row' },
        h('span', { class: 'dot', vars: { '--card': r.card.color || 'var(--accent)' } }),
        h('span', { class: 'grow', text: r.card.name }),
        r.estimated ? pill('estimate', 'est') : null,
        h('span', { class: 'num', text: fmtRM(r.reward) }))))));
  }
  const caps = capStatus(ctx.state, query.date);
  const skip = [];
  for (const r of recs) {
    for (const b of r.blocked.filter((x) => x.why === 'full')) {
      const cap = caps.find((c) => c.card.id === r.card.id && (c.pool === poolKey(b.rule) || (c.total && c.pool === totalPoolKey(b.rule))) && c.full);
      skip.push({ card: r.card.name, rule: b.rule.name, end: cap ? cap.end : '', noDay: !!(cap && cap.noDay) });
    }
  }
  if (skip.length) {
    target.append(h('div', { class: 'skip', id: 'skip-list' }, h('h3', {}, 'Full, skip'),
      h('ul', { class: 'list' }, skip.map((s) => h('li', { class: 'row' },
        h('span', { class: 'grow' }, h('strong', { text: s.card }), h('span', { class: 'muted', text: ` · ${s.rule}` })),
        h('span', { class: 'muted', text: s.noDay ? 'reset date unknown' : s.end ? `back ${fmtDate(addDays(s.end, 1))}` : 'full' }))))));
  }
  void ruleMatches;
}

export function render(ctx) {
  const today = ctx.today();
  // A picked date is kept for the day it was picked. The next day starts at today again.
  if (st.on !== today) { st.date = ''; st.on = today; }
  const el = h('div', { class: 'stack page' });
  const live = ctx.live;
  if (!ctx.meta.firstRunDone && !live.cards.length && !ctx.configured()) el.append(firstRun(ctx));

  const answer = h('div', { class: 'answer-wrap', id: 'answer', 'aria-live': 'polite' });
  const update = () => renderAnswer(ctx, answer, { amount: parseMoney(st.amount), category: st.category, channel: st.channel, date: st.date || today });

  const amount = input({ id: 'now-amount', inputmode: 'decimal', placeholder: 'Any amount', value: st.amount, 'aria-label': 'Amount in ringgit',
    oninput: (e) => { st.amount = e.target.value; update(); } });
  const date = input({ id: 'now-date', type: 'date', value: st.date || today, oninput: (e) => { st.date = e.target.value === today ? '' : e.target.value; update(); } });
  const cat = chips('Category', CATEGORIES, st.category, (v) => { st.category = v; update(); });
  const chan = segmented('How you pay', [['store', 'In store'], ['online', 'Online'], ['auto', 'Auto-debit']], st.channel, (v) => { st.channel = v; update(); });

  el.append(h('section', { class: 'panel', 'aria-labelledby': 'q-h' },
    h('h2', { id: 'q-h' }, 'Which card now?'),
    cat,
    h('div', { class: 'grid2' }, field('Amount (RM)', amount), field('Date', date)),
    chan,
    answer));
  update();

  const notes = kept(ctx, `a${today}`, () => alerts(ctx.state, today));
  if (notes.length) {
    el.append(h('section', { class: 'panel', 'aria-labelledby': 'a-h', id: 'alerts' }, h('h2', { id: 'a-h' }, 'Needs attention'),
      h('ul', { class: 'list' }, notes.slice(0, 5).map((n) => h('li', { class: 'alert-row' }, h('a', { class: `row tap alert ${n.level}`, href: n.cardId ? `#/cards/${encodeURIComponent(n.cardId)}` : '#/log', 'data-kind': n.kind },
        h('span', { class: 'grow' }, h('strong', { text: n.title }), h('span', { class: 'muted small', text: n.text })), h('span', { class: 'muted', 'aria-hidden': 'true' }, '›')),
        n.id ? button('Done', { class: 'small', 'aria-label': `Done: ${n.title}`, 'data-done': n.kind, onclick: async () => {
          await ctx.save('adjusts', { id: n.id, used: 0, full: false });
          ctx.toast('Reminder cleared.', { label: 'Undo', onAction: () => ctx.remove('adjusts', n.id) });
        } }) : null)))));
  }

  const best = kept(ctx, `b${today}`, () => bestToday(ctx.state, today));
  if (best.length) {
    el.append(h('section', { class: 'panel', 'aria-labelledby': 'b-h', id: 'best-today' }, h('h2', { id: 'b-h' }, 'Best card today'),
      h('ul', { class: 'list' }, best.map((g) => h('li', { class: 'row' },
        h('span', { class: 'grow' }, h('strong', { text: g.card }), h('span', { class: 'muted small', text: g.categories.join(', ') + (g.channel === 'online' ? ' (online)' : '') })),
        h('span', { class: 'right' }, h('span', { class: 'num', text: `${Number(g.per100.toFixed(2))}%` }), g.estimated ? pill('estimate', 'est') : null))))));
  }

  const caps = capStatus(ctx.state, today).sort((a, b) => (b.full - a.full) || (b.pct - a.pct));
  el.append(h('section', { class: 'panel', 'aria-labelledby': 'c-h' }, h('h2', { id: 'c-h' }, 'Caps'),
    caps.length ? h('div', { class: 'stack gauges', id: 'gauges' }, groupByCard(caps).map((g) => (g.caps.length === 1 ? gauge(g.caps[0])
      : h('div', { class: 'card-group', role: 'group', 'aria-label': g.card.name }, h('h3', { class: 'card-group-name', text: cardLabel(g.card) }), ...g.caps.map((c) => gauge(c, { hideCard: true }))))))
      : h('p', { class: 'muted' }, 'No caps yet. When a rule has a cap, its gauge shows here.')));

  const month = today.slice(0, 7);
  const sum = summary(ctx.state, month);
  const names = new Map(ctx.state.cards.map((c) => [c.id, c]));
  const byCard = Object.entries(sum.byCard).map(([id, v]) => ({ label: names.has(id) ? names.get(id).name : 'Unknown card', value: v.spend, color: names.has(id) ? names.get(id).color : '' }))
    .sort((a, b) => b.value - a.value);
  const byCat = Object.entries(sum.byCategory).map(([k, v]) => ({ label: k, value: v.spend })).sort((a, b) => b.value - a.value).slice(0, 6);
  el.append(h('section', { class: 'panel', 'aria-labelledby': 'm-h' }, h('h2', { id: 'm-h' }, fmtMonth(month)),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('span', { class: 'muted' }, 'Spent'), h('span', { class: 'num big', id: 'month-spend', text: fmtRM(sum.spend) })),
      h('div', { class: 'stat' }, h('span', { class: 'muted' }, 'Rewards'), h('span', { class: 'num big', id: 'month-reward', text: fmtRM(sum.reward) }))),
    missedBlock(ctx, month),
    byCard.length ? h('div', {}, h('h3', {}, 'By card'), bars(byCard)) : h('p', { class: 'muted' }, 'No purchases yet this month. Scan a receipt to start.'),
    byCat.length ? h('div', {}, h('h3', {}, 'By category'), bars(byCat)) : null));
  return { el, title };
}

// What the month would have earned with the best card each time.
function missedBlock(ctx, month) {
  const m = kept(ctx, `m${month}`, () => missed(ctx.state, month));
  if (m.total < 0.01) return null;
  return h('details', { class: 'missed', id: 'missed' },
    h('summary', {}, `Could have earned ${fmtRM(m.total)} more${m.estimated ? ' (estimate)' : ''}`),
    h('ul', { class: 'list' }, m.items.slice(0, 8).map((x) => h('li', {}, h('button', { type: 'button', class: 'row tap', onclick: () => editTxn(ctx, x.txn) },
      h('span', { class: 'grow' }, h('strong', { text: x.txn.merchant || x.txn.category }), h('span', { class: 'muted small', text: `${fmtDate(x.txn.date)}, ${fmtRM(x.txn.amount)}. Better on ${x.card.name}` })),
      h('span', { class: 'num', text: `+${fmtRM(x.gain)}` })))),
      m.items.length > 8 ? h('li', { class: 'row' }, h('span', { class: 'grow muted small', text: `${m.items.length - 8} more` }), h('span', { class: 'num', text: `+${fmtRM(m.items.slice(8).reduce((n, x) => n + x.gain, 0))}` })) : null,
      Math.abs(m.offset) >= 0.01 ? h('li', { class: 'row' }, h('span', { class: 'grow muted small', text: m.offset < 0 ? 'Other purchases, as caps would fill sooner' : 'Other purchases, from freed caps or a minimum spend reached' }), h('span', { class: 'num', text: (m.offset > 0 ? '+' : '') + fmtRM(m.offset) })) : null));
}

// One heading per card when it has several capped rules, so the same card name is not repeated.
function groupByCard(caps) {
  const out = [], at = new Map();
  for (const c of caps) {
    if (!at.has(c.card.id)) { at.set(c.card.id, { card: c.card, caps: [] }); out.push(at.get(c.card.id)); }
    at.get(c.card.id).caps.push(c);
  }
  return out;
}
