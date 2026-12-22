import { h, clear, icon, fmtDate } from '../dom.js';
import { CATEGORIES, periodOf, poolKey, totalPoolKey, fmtRM } from '../engine.js';
import { cardOverview } from '../overview.js';
import { ledger } from '../engine.js';
import { scrub } from '../safe.js';
import { statementChecks, checkId } from '../insights.js';
import { field, input, select, sheet, confirmSheet, button, pill, empty, parseMoney, fmtInput } from '../ui.js';

export const title = 'Cards';
const COLORS = [['#0B6B4B', 'Green'], ['#1B5E9B', 'Blue'], ['#9B1B30', 'Red'], ['#B45309', 'Amber'], ['#6A3FA0', 'Purple'], ['#4A5A52', 'Grey']];
const STATUS_LABEL = { active: 'Active', paused: 'Paused', archived: 'Archived' };

export const pct = (r) => `${Number((r * 100).toPrecision(4))}%`;

export function ruleSummary(r) {
  const bits = [];
  bits.push(r.rate == null ? 'Rate unknown' : `${pct(r.rate)} ${r.kind === 'points' ? 'in points' : 'cash'}`);
  const cats = r.categories || ['*'];
  bits.push(cats.includes('*') ? 'All categories' : cats.length > 3 ? `${cats.slice(0, 3).join(', ')} +${cats.length - 3}` : cats.join(', '));
  const chs = r.channels || ['*'];
  if (!chs.includes('*')) bits.push(chs.map((c) => ({ store: 'in store', online: 'online', auto: 'auto-debit' }[c] || c)).join(' or '));
  if (r.days === 'weekend') bits.push('weekends'); else if (r.days === 'weekday') bits.push('weekdays');
  if (r.capReward != null) bits.push(`cap ${fmtRM(r.capReward)} reward`);
  if (r.capSpend != null) bits.push(`cap ${fmtRM(r.capSpend)} spend`);
  if (r.totalGroup && r.totalCap != null) bits.push(`counts toward ${r.totalGroup}, max ${fmtRM(r.totalCap)} in total`);
  else if (r.totalGroup) bits.push(`counts toward ${r.totalGroup}`);
  if (r.minSpend != null) bits.push(`needs ${fmtRM(r.minSpend)} spend`);
  if (r.useFirst) bits.push('use first');
  if (r.capReward != null || r.capSpend != null || (r.totalGroup && r.totalCap != null)) bits.push(r.period === 'statement' ? 'resets each statement' : 'resets each month');
  return bits.join(' · ');
}

function parseLast4(s) {
  const parts = String(s || '').split(/[\s,;]+/).filter(Boolean);
  if (parts.some((p) => !/^\d{4}$/.test(p))) return null;
  return Array.from(new Set(parts));
}

export function cardFormSheet(ctx, existing, onSaved) {
  sheet(existing ? 'Edit card' : 'Add a card', (close) => {
    const name = input({ id: 'cf-name', value: existing ? existing.name : '', placeholder: 'Name you will recognise', autocapitalize: 'words' });
    const bank = input({ id: 'cf-bank', value: existing ? existing.bank : '', autocapitalize: 'words' });
    const l4 = input({ id: 'cf-last4', value: existing ? (existing.last4 || []).join(', ') : '', inputmode: 'numeric', placeholder: 'e.g. 1234, 5678' });
    const day = input({ id: 'cf-day', value: existing ? existing.statementDay : '', inputmode: 'numeric', placeholder: '1 to 31' });
    const due = input({ id: 'cf-due', value: existing && existing.dueDay != null ? existing.dueDay : '', inputmode: 'numeric', placeholder: '1 to 31' });
    const fee = input({ id: 'cf-fee', value: existing && existing.annualFee != null ? existing.annualFee : '', inputmode: 'decimal', placeholder: 'RM per year, blank if none' });
    const feeM = select([['', 'Not set'], ...['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((n, i) => [String(i + 1), n])], existing && existing.feeMonth ? String(existing.feeMonth) : '', { id: 'cf-fee-month' });
    const feeD = input({ id: 'cf-fee-day', value: existing && existing.feeDay != null ? existing.feeDay : '', inputmode: 'numeric', placeholder: 'Day, blank = statement day' });
    const waiver = input({ id: 'cf-waiver', value: existing ? existing.feeWaiver || '' : '', placeholder: 'e.g. waived with 12 swipes a year' });
    const perks = h('textarea', { class: 'inp', id: 'cf-perks', rows: 4, placeholder: 'Lounge access, insurance, birthday bonus, anything worth knowing', autocapitalize: 'sentences' });
    perks.value = existing ? existing.perks || '' : '';
    const color = select(COLORS, existing ? existing.color : COLORS[ctx.live.cards.length % COLORS.length][0], { id: 'cf-color' });
    const note = input({ id: 'cf-note', value: existing ? existing.note : '', autocapitalize: 'sentences' });
    const err = h('p', { class: 'error', role: 'alert', id: 'cf-err', hidden: true });
    const body = h('div', { class: 'stack form' },
      field('Card name', name), field('Bank', bank),
      field('Last 4 digits', l4, { hint: 'Only the last four digits, never the full number. Add more than one if you have a replacement card. The scanner uses these to pick the card.' }),
      field('Statement day of month', day, { hint: 'Used for caps that reset each statement. Check it on your statement.' }),
      field('Payment due day of month', due, { hint: 'The day the bill must be paid by. Optional.' }),
      field('Annual fee (RM)', fee), field('Fee charged in', feeM), field('Fee day of month', feeD), field('Fee waiver', waiver),
      field('Perks', perks, { hint: 'Never type your card number, expiry date or security code here.' }),
      field('Colour', color), field('Note', note), err,
      h('div', { class: 'row-end' }, button('Cancel', { kind: 'ghost', onclick: () => close() }),
        button('Save card', { kind: 'primary', id: 'cf-save', onclick: async () => {
          const last4 = parseLast4(l4.value);
          const sd = Math.round(Number(day.value));
          let msg = '';
          if (!name.value.trim()) msg = 'Give the card a name.';
          else if (!last4) msg = 'Last 4 digits must be exactly four digits each, separated by commas.';
          else if (!(sd >= 1 && sd <= 31)) msg = 'Statement day must be between 1 and 31.';
          const dueN = due.value.trim() === '' ? null : Math.round(Number(due.value));
          const feeN = fee.value.trim() === '' ? null : Number(fee.value.replace(/,/g, ''));
          const feeDN = feeD.value.trim() === '' ? null : Math.round(Number(feeD.value));
          if (!msg && dueN != null && !(dueN >= 1 && dueN <= 31)) msg = 'Payment due day must be between 1 and 31.';
          if (!msg && feeN != null && !(feeN >= 0)) msg = 'Annual fee must be a number, or leave it blank.';
          if (!msg && feeDN != null && !(feeDN >= 1 && feeDN <= 31)) msg = 'Fee day must be between 1 and 31.';
          if (!msg && feeN > 0 && !feeM.value) msg = 'Choose the month the annual fee is charged.';
          err.textContent = msg; err.hidden = !msg;
          if (msg) return;
          const row = { ...(existing || { status: 'active' }), name: name.value.trim(), bank: bank.value.trim(), last4, statementDay: sd, color: color.value, note: note.value.trim(),
            dueDay: dueN, annualFee: feeN, feeMonth: feeM.value ? Number(feeM.value) : null, feeDay: feeDN, feeWaiver: scrub(waiver.value).trim(), perks: scrub(perks.value).trim() };
          close();
          const saved = await ctx.save('cards', row);
          ctx.toast(existing ? 'Card saved.' : 'Card added. Now add its rules.');
          if (onSaved) onSaved(saved);
        } })));
    return body;
  });
}

function check(id, label, checked, onchange) {
  const c = h('input', { type: 'checkbox', id, checked, onchange });
  return h('label', { class: 'check', for: id }, c, h('span', { text: label }));
}

export function ruleSheet(ctx, card, existing) {
  const r = existing || { name: '', categories: [], channels: ['*'], days: 'any', rate: null, capReward: null, capSpend: null, minSpend: null, capGroup: '', totalGroup: '', totalCap: null, period: 'statement', kind: 'cash', estimated: false, useFirst: false, source: '' };
  sheet(existing ? 'Edit rule' : 'Add a rule', (close) => {
    const name = input({ id: 'rf-name', value: r.name, placeholder: 'e.g. 5% on weekends', autocapitalize: 'sentences' });
    const allCats = (r.categories || []).includes('*');
    const catBoxes = CATEGORIES.map((c, i) => check(`rf-cat-${i}`, c, allCats || (r.categories || []).includes(c)));
    const catGrid = h('div', { class: 'check-grid', id: 'rf-cats' }, catBoxes);
    const setAll = (on) => catBoxes.forEach((b) => { b.querySelector('input').disabled = on; if (on) b.querySelector('input').checked = true; });
    const allBox = check('rf-allcats', 'All categories', allCats, (e) => setAll(e.target.checked));
    setAll(allCats);
    const anyCh = (r.channels || ['*']).includes('*');
    const chBoxes = [['store', 'In store'], ['online', 'Online'], ['auto', 'Auto-debit']].map(([v, l]) => check(`rf-ch-${v}`, l, anyCh || r.channels.includes(v)));
    const setAny = (on) => chBoxes.forEach((b) => { b.querySelector('input').disabled = on; if (on) b.querySelector('input').checked = true; });
    const anyBox = check('rf-anych', 'Any way of paying', anyCh, (e) => setAny(e.target.checked));
    setAny(anyCh);
    const days = select([['any', 'Any day'], ['weekend', 'Saturday and Sunday only'], ['weekday', 'Monday to Friday only']], r.days || 'any', { id: 'rf-days' });
    const rate = input({ id: 'rf-rate', inputmode: 'decimal', value: r.rate == null ? '' : Number((r.rate * 100).toPrecision(6)), placeholder: 'e.g. 5 for 5%' });
    const kind = select([['cash', 'Cash rebate'], ['points', 'Points, counted as RM']], r.kind || 'cash', { id: 'rf-kind' });
    const capR = input({ id: 'rf-capr', inputmode: 'decimal', value: fmtInput(r.capReward), placeholder: 'No cap' });
    const capS = input({ id: 'rf-caps', inputmode: 'decimal', value: fmtInput(r.capSpend), placeholder: 'No cap' });
    const minS = input({ id: 'rf-min', inputmode: 'decimal', value: fmtInput(r.minSpend), placeholder: 'None' });
    const grp = input({ id: 'rf-group', value: r.capGroup || '', placeholder: 'Leave empty if not shared' });
    const totG = input({ id: 'rf-totg', value: r.totalGroup || '', placeholder: 'e.g. Total rebate. Empty if none' });
    const totC = input({ id: 'rf-totc', inputmode: 'decimal', value: fmtInput(r.totalCap), placeholder: 'Max reward across the group' });
    const per = select([['calendar', 'Each calendar month'], ['statement', 'Each statement cycle']], r.period || 'statement', { id: 'rf-period' });
    const est = check('rf-est', 'This rate is an estimate', !!r.estimated);
    const first = check('rf-first', 'Use this first when it applies', !!r.useFirst);
    const src = input({ id: 'rf-src', value: r.source || '', placeholder: 'Where the rule comes from', autocapitalize: 'sentences' });
    const err = h('p', { class: 'error', role: 'alert', id: 'rf-err', hidden: true });
    return h('div', { class: 'stack form' },
      field('Rule name', name),
      h('fieldset', { class: 'field' }, h('legend', { class: 'lbl' }, 'Applies to'), allBox, catGrid),
      h('fieldset', { class: 'field' }, h('legend', { class: 'lbl' }, 'Paid how'), anyBox, h('div', { class: 'check-grid' }, chBoxes)),
      field('Days', days),
      h('div', { class: 'grid2' }, field('Earn rate (% of spend)', rate, { hint: 'Leave empty if you do not know yet. It then counts as unknown.' }), field('Reward type', kind)),
      h('div', { class: 'grid2' }, field('Cap on reward (RM)', capR), field('Cap on spend (RM)', capS)),
      field('Minimum spend to earn (RM)', minS, { hint: 'Spend needed on this card in the cap period before this rule pays. Government and utility bills are not counted, as banks usually leave them out.' }),
      field('Shared cap name', grp, { hint: 'Rules with the same name on this card share one cap.' }),
      h('fieldset', { class: 'field' }, h('legend', { class: 'lbl' }, 'Overall cap across categories'),
        h('p', { class: 'muted' }, 'For cards with one total rebate limit and a smaller limit per category. Put the per-category limit above, then give every category rule the same overall name here.'),
        h('div', { class: 'grid2' }, field('Overall cap name', totG), field('Overall cap on reward (RM)', totC))),
      field('Cap resets', per), est, first, field('Source', src), err,
      h('div', { class: 'row-end' }, button('Cancel', { kind: 'ghost', onclick: () => close() }),
        button('Save rule', { kind: 'primary', id: 'rf-save', onclick: async () => {
          const categories = allBox.querySelector('input').checked ? ['*'] : CATEGORIES.filter((c, i) => catBoxes[i].querySelector('input').checked);
          const channels = anyBox.querySelector('input').checked ? ['*'] : ['store', 'online', 'auto'].filter((v, i) => chBoxes[i].querySelector('input').checked);
          const rateTxt = rate.value.trim();
          const ratePct = rateTxt === '' ? null : parseMoney(rateTxt);
          const caps = [capR, capS, minS].map((x) => (x.value.trim() === '' ? null : parseMoney(x.value)));
          let msg = '';
          if (!name.value.trim()) msg = 'Give the rule a name.';
          else if (!categories.length) msg = 'Choose at least one category.';
          else if (!channels.length) msg = 'Choose at least one way of paying.';
          else if (rateTxt !== '' && (ratePct == null || ratePct < 0 || ratePct > 100)) msg = 'Earn rate must be a number from 0 to 100.';
          else if (caps.some((c, i) => (c == null ? capsTxt(i) !== '' : c < 0))) msg = 'Caps and minimum spend must be numbers, zero or more.';
          const totName = totG.value.trim();
          const totVal = totC.value.trim() === '' ? null : parseMoney(totC.value);
          if (!msg && totC.value.trim() !== '' && (totVal == null || totVal < 0)) msg = 'Overall cap must be a number, zero or more.';
          if (!msg && totC.value.trim() !== '' && !totName) msg = 'Give the overall cap a name so rules can share it.';
          if (!msg && totName && totVal == null && !ctx.live.rules.some((x) => x.cardId === card.id && x.id !== r.id && x.totalGroup === totName && x.totalCap != null)) msg = 'Enter the overall cap amount for this group.';
          err.textContent = msg; err.hidden = !msg;
          if (msg) return;
          function capsTxt(i) { return [capR, capS, minS][i].value.trim(); }
          close();
          await ctx.save('rules', { ...r, cardId: card.id, name: name.value.trim(), categories, channels, days: days.value,
            rate: ratePct == null ? null : ratePct / 100, kind: kind.value, capReward: caps[0], capSpend: caps[1], minSpend: caps[2],
            capGroup: grp.value.trim(), totalGroup: totName, totalCap: totName ? totVal : null, period: per.value, estimated: est.querySelector('input').checked, useFirst: first.querySelector('input').checked, source: src.value.trim() });
          if (totName && totVal != null) {
            for (const o of ctx.live.rules.filter((x) => x.cardId === card.id && x.id !== r.id && x.totalGroup === totName && x.totalCap !== totVal)) await ctx.save('rules', { ...o, totalCap: totVal });
          }
          ctx.toast('Rule saved.');
        } })));
  });
}

function cappedPools(ctx, card) {
  const today = ctx.today();
  const seen = new Map();
  for (const r of ctx.live.rules.filter((x) => x.cardId === card.id)) {
    if (r.capReward == null && r.capSpend == null) continue;
    const pk = poolKey(r);
    if (seen.has(pk)) { seen.get(pk).names.push(r.name); continue; }
    const period = periodOf(r, card, today);
    seen.set(pk, { rule: r, names: [r.name], id: `${pk}|${period.key}`, period });
  }
  // overall caps shared across categories count rewards only
  for (const r of ctx.live.rules.filter((x) => x.cardId === card.id && x.totalGroup && x.totalCap != null)) {
    const pk = totalPoolKey(r);
    if (seen.has(pk)) continue;
    const period = periodOf(r, card, today);
    seen.set(pk, { rule: { ...r, capReward: r.totalCap, capSpend: null }, names: [`${r.totalGroup} (overall)`], id: `${pk}|${period.key}`, period });
  }
  return [...seen.values()];
}

function adjustSheet(ctx, card, pool) {
  const adj = ctx.state.adjusts.find((a) => a.id === pool.id && !a.deleted) || { used: 0, full: false };
  const unit = pool.rule.capReward != null ? 'reward' : 'spend';
  sheet('Usage this period', (close) => {
    const used = input({ id: 'ad-used', inputmode: 'decimal', value: fmtInput(adj.used || 0) });
    const full = check('ad-full', 'Mark this cap as full', !!adj.full);
    return h('div', { class: 'stack form' },
      h('p', {}, h('strong', { text: pool.names.join(' + ') }), h('span', { class: 'muted' }, ` · ${fmtDate(pool.period.start)} to ${fmtDate(pool.period.end)}`)),
      field(`Already used before tracking (RM of ${unit})`, used, { hint: `Use this for ${unit} earned or spent this period before you started logging in the app. Purchases you log are added on top.` }),
      full,
      h('div', { class: 'row-end' }, button('Cancel', { kind: 'ghost', onclick: () => close() }),
        button('Save', { kind: 'primary', id: 'ad-save', onclick: async () => {
          close();
          await ctx.save('adjusts', { ...(ctx.state.adjusts.find((a) => a.id === pool.id) || {}), id: pool.id, used: parseMoney(used.value) || 0, full: full.querySelector('input').checked, deleted: false });
          ctx.toast('Usage saved.');
        } })));
  });
}

// Compare the bank's real rebate for a closed statement with the app's figure.
function checkSheet(ctx, card, c) {
  sheet('Rebate the bank paid', (close) => {
    const inp = input({ id: 'chk-actual', inputmode: 'decimal', value: c.actual == null ? '' : fmtInput(c.actual), placeholder: '0.00' });
    const err = h('p', { class: 'error', role: 'alert', id: 'chk-err', hidden: true });
    return h('div', { class: 'stack form' },
      h('p', {}, `${card.name}, ${fmtDate(c.start)} to ${fmtDate(c.end)}. The app expects ${fmtRM(c.expected)} on ${fmtRM(c.spend)} of recorded spend.`),
      field('Rebate on the statement (RM)', inp, { hint: 'The figure can only match if every purchase of this statement is recorded.' }), err,
      h('div', { class: 'row-end' }, button('Cancel', { kind: 'ghost', onclick: () => close() }),
        button('Save', { kind: 'primary', id: 'chk-save', onclick: async () => {
          const v = parseMoney(inp.value);
          if (v == null || v < 0) { err.textContent = 'Enter the rebate in RM. Use 0 if there was none.'; err.hidden = false; return; }
          close();
          await ctx.save('adjusts', { ...(c.row || {}), id: checkId(card.id, c.end), used: v, full: false, deleted: false });
          ctx.toast('Saved.');
        } })));
  });
}

function checkPanel(ctx, card) {
  const rows = statementChecks(ctx.state, card, ctx.today());
  if (!rows.length) return null;
  return h('section', { class: 'panel', 'aria-labelledby': 'chk-h', id: 'check-panel' }, h('h2', { id: 'chk-h' }, 'Statement check'),
    h('p', { class: 'muted' }, 'Enter the rebate the bank really paid. The app compares it and can correct an estimated rate. A new rate also changes the figures of past months.'),
    h('ul', { class: 'list' }, rows.map((c) => h('li', { class: 'row' },
      h('span', { class: 'grow' }, h('strong', { text: `Statement ${fmtDate(c.end)}` }),
        h('span', { class: 'muted small', text: c.actual == null ? `Expected ${fmtRM(c.expected)}${c.byHand ? ` (with ${fmtRM(c.byHand)} entered by hand)` : ''}` : `Expected ${fmtRM(c.expected)}, bank paid ${fmtRM(c.actual)} (${Math.abs(c.diff) < 0.05 ? 'matches' : `${fmtRM(Math.abs(c.diff))} ${c.diff > 0 ? 'more' : 'less'}`})` }),
        c.suggest ? button(`Set "${c.suggest.rule.name}" to ${pct(c.suggest.rate)}`, { class: 'small', 'data-suggest': c.end, onclick: async () => {
          const old = ctx.state.rules.find((r) => r.id === c.suggest.rule.id);
          await ctx.save('rules', { ...old, rate: c.suggest.rate });
          ctx.toast(`Rate set to ${pct(c.suggest.rate)}.`, { label: 'Undo', onAction: () => ctx.save('rules', old) });
        } }) : null),
      button(c.actual == null ? 'Enter' : 'Change', { class: 'small', 'data-check': c.end, onclick: () => checkSheet(ctx, card, c) })))));
}

async function removeCard(ctx, card) {
  const n = ctx.live.txns.filter((t) => t.cardId === card.id).length;
  const ok = await confirmSheet(n
    ? { title: `Remove ${card.name}?`, body: [`It has ${n} saved purchase${n === 1 ? '' : 's'}, so it will be archived, not deleted. Your history and monthly totals stay.`, 'Archived cards are not recommended and do not show caps. You can restore it any time.'], ok: 'Archive card', danger: true }
    : { title: `Delete ${card.name}?`, body: ['It has no purchases, so it will be deleted together with its rules.'], ok: 'Delete card', danger: true });
  if (!ok) return;
  if (n) {
    await ctx.save('cards', { ...card, status: 'archived' });
    ctx.toast(`${card.name} archived. History kept.`);
  } else {
    for (const r of ctx.live.rules.filter((x) => x.cardId === card.id)) await ctx.db.remove('rules', r.id);
    for (const a of ctx.live.adjusts.filter((x) => x.id.startsWith(card.id + ':'))) await ctx.db.remove('adjusts', a.id);
    await ctx.remove('cards', card.id);
    ctx.toast(`${card.name} deleted.`);
  }
  location.hash = '#/cards';
}

function detail(ctx, card) {
  const el = h('div', { class: 'stack page' });
  el.append(h('a', { class: 'back', href: '#/cards', id: 'back' }, icon('back', 18), 'All cards'));
  el.append(h('div', { class: 'card-head', vars: { '--card': card.color || 'var(--accent)' } },
    h('div', { class: 'grow' }, h('h2', { id: 'card-title', text: card.name }), h('p', { class: 'muted', text: [card.bank, (card.last4 || []).map((l) => '•• ' + l).join(' ')].filter(Boolean).join(' · ') })),
    pill(STATUS_LABEL[card.status] || card.status, card.status)));
  if (card.note) el.append(h('p', { class: 'note-line', text: card.note }));
  el.append(h('div', { class: 'row-wrap' },
    button('Edit card', { id: 'card-edit', onclick: () => cardFormSheet(ctx, card) }),
    card.status === 'active' ? button('Pause', { id: 'card-pause', icon: 'pause', onclick: async () => { await ctx.save('cards', { ...card, status: 'paused' }); ctx.toast('Paused. It is not recommended, but its purchases still count.'); } }) : null,
    card.status === 'paused' ? button('Resume', { kind: 'primary', id: 'card-resume', onclick: async () => { await ctx.save('cards', { ...card, status: 'active' }); ctx.toast('Card is active.'); } }) : null,
    card.status === 'archived' ? button('Restore', { kind: 'primary', id: 'card-restore', onclick: async () => { await ctx.save('cards', { ...card, status: 'active' }); ctx.toast('Card restored.'); } }) : null,
    card.status !== 'archived' ? button('Remove', { kind: 'danger-ghost', id: 'card-remove', onclick: () => removeCard(ctx, card) }) : null));

  const ov = cardOverview({ cards: ctx.live.cards, txns: ctx.live.txns, rules: ctx.live.rules, adjusts: ctx.live.adjusts }, card, ctx.today(), ledger({ cards: ctx.live.cards, txns: ctx.live.txns, rules: ctx.live.rules, adjusts: ctx.live.adjusts }).byTxn);
  const when = (d, n) => (d ? `${fmtDate(d)} (${n === 0 ? 'today' : n < 0 ? Math.abs(n) + ' days ago' : 'in ' + n + ' day' + (n === 1 ? '' : 's')})` : 'Not set');
  el.append(h('section', { class: 'panel', id: 'cycle-panel', 'aria-labelledby': 'cycle-h' },
    h('h2', { id: 'cycle-h' }, 'Statement and fees'),
    h('dl', { class: 'facts' },
      h('dt', {}, 'Next statement'), h('dd', { id: 'f-next-stmt' }, when(ov.nextStatementDate, ov.daysToNextStatement)),
      h('dt', {}, 'Charged this cycle'), h('dd', { id: 'f-charged' }, fmtRM(ov.chargedThisCycleRM)),
      h('dt', {}, 'Last statement spend'), h('dd', { id: 'f-last-spend' }, ov.lastStatementSpendRM == null ? 'Not set' : fmtRM(ov.lastStatementSpendRM)),
      h('dt', {}, 'Payment due'), h('dd', { id: 'f-due' }, ov.dueDaySet ? when(ov.dueDateForLastStatement >= ctx.today() ? ov.dueDateForLastStatement : ov.nextDueDate, ov.dueDateForLastStatement >= ctx.today() ? ov.daysToDueForLastStatement : ov.daysToNextDue) : 'Not set. Add the due day in Edit card.'),
      h('dt', {}, 'Annual fee'), h('dd', { id: 'f-fee' }, ov.annualFeeRM > 0 ? `${fmtRM(ov.annualFeeRM)} on ${when(ov.annualFeeDate, ov.daysToAnnualFee)}${ov.annualFeeWaiver ? '. ' + ov.annualFeeWaiver : ''}` : (ov.annualFeeRM === 0 ? 'No annual fee' : 'Not set'))),
    ov.perks ? h('p', { class: 'small', id: 'f-perks' }, h('strong', { text: 'Perks: ' }), ov.perks) : null,
    h('p', { class: 'muted small', text: 'Spend counts only purchases you have recorded.' })));

  const chk = checkPanel(ctx, card);
  if (chk) el.append(chk);

  const rules = ctx.live.rules.filter((r) => r.cardId === card.id);
  el.append(h('section', { class: 'panel', 'aria-labelledby': 'rules-h' },
    h('div', { class: 'row-between' }, h('h2', { id: 'rules-h' }, 'Rebate rules'), button('Add rule', { id: 'rule-add', icon: 'plus', onclick: () => ruleSheet(ctx, card) })),
    rules.length ? h('ul', { class: 'list card-list', id: 'rule-list' }, rules.map((r) => h('li', {},
      h('div', { class: 'rule' },
        h('div', { class: 'grow' }, h('strong', { text: r.name }), r.estimated ? [' ', pill('estimate', 'est')] : null, h('p', { class: 'muted small', text: ruleSummary(r) }), r.source ? h('p', { class: 'muted small', text: r.source }) : null),
        h('div', { class: 'row-wrap' },
          button('Edit', { class: 'small', 'data-rule': r.id, onclick: () => ruleSheet(ctx, card, r) }),
          button('Delete', { kind: 'danger-ghost', class: 'small', onclick: async () => {
            await ctx.remove('rules', r.id);
            ctx.toast('Rule deleted.', { label: 'Undo', onAction: () => ctx.save('rules', { ...r, deleted: false }) });
          } }))))))
      : h('p', { class: 'muted' }, 'No rules yet. Without rules this card earns nothing in the app.')));

  const pools = cappedPools(ctx, card);
  if (pools.length) {
    el.append(h('section', { class: 'panel', 'aria-labelledby': 'use-h' }, h('h2', { id: 'use-h' }, 'Usage this period'),
      h('p', { class: 'muted' }, 'Tell the app what you used before you started logging, or mark a cap full.'),
      !(Number(card.statementDay) > 0) && pools.some((p) => p.rule.period === 'statement') ? h('p', { class: 'note', id: 'no-day' }, 'The statement day is not set, so these caps are counted from the 1st of the month. Set it in Edit card.') : null,
      h('ul', { class: 'list' }, pools.map((p) => {
        const adj = ctx.state.adjusts.find((a) => a.id === p.id && !a.deleted);
        const L = ctx.ledger.pools.get(p.id) || { spend: 0, reward: 0 };
        const unit = p.rule.capReward != null ? 'reward' : 'spend';
        return h('li', { class: 'row' },
          h('span', { class: 'grow' }, h('strong', { text: p.names.join(' + ') }), h('span', { class: 'muted small' }, `Logged ${fmtRM(unit === 'reward' ? L.reward : L.spend)}${adj && adj.used ? ` + ${fmtRM(adj.used)} before` : ''}${adj && adj.full ? ' · marked full' : ''}`)),
          button('Set', { class: 'small', 'data-pool': p.id, onclick: () => adjustSheet(ctx, card, p) }));
      }))));
  }
  return el;
}

export function render(ctx) {
  const id = ctx.params[0];
  if (id && id !== 'new') {
    const card = ctx.state.cards.find((c) => c.id === id && !c.deleted);
    if (card) return { el: detail(ctx, card), title: 'Card' };
  }
  const el = h('div', { class: 'stack page' });
  el.append(h('div', { class: 'row-between' }, h('p', { class: 'muted' }, 'Add, pause or remove cards here.'),
    button('Add card', { kind: 'primary', id: 'card-add', icon: 'plus', onclick: () => cardFormSheet(ctx, null, (c) => { location.hash = '#/cards/' + encodeURIComponent(c.id); }) })));
  const groups = [['active', 'Active'], ['paused', 'Paused'], ['archived', 'Archived']];
  const cards = ctx.live.cards;
  if (!cards.length) el.append(empty('No cards yet', 'Add the first card, then give it rebate rules.', null));
  for (const [s, label] of groups) {
    const list = cards.filter((c) => (c.status || 'active') === s);
    if (!list.length) continue;
    el.append(h('section', { class: 'stack', 'aria-label': label }, h('h3', { class: 'group-h', text: label }),
      h('ul', { class: 'list card-list', id: `cards-${s}` }, list.map((c) => h('li', {},
        h('a', { class: 'row tap', href: '#/cards/' + encodeURIComponent(c.id), 'data-card': c.id },
          h('span', { class: 'dot', vars: { '--card': c.color || 'var(--accent)' } }),
          h('span', { class: 'grow' }, h('span', { class: 'row-title', text: c.name }),
            h('span', { class: 'row-sub muted' }, [c.bank, (c.last4 || []).length ? (c.last4 || []).map((l) => '•• ' + l).join(' ') : 'no digits yet', (n => `${n} rule${n === 1 ? '' : 's'}`)(ctx.live.rules.filter((r) => r.cardId === c.id).length)].filter(Boolean).join(' · '))),
          icon('chevron', 18)))))));
  }
  if (id === 'new') { ctx.params = []; setTimeout(() => { history.replaceState(null, '', '#/cards'); cardFormSheet(ctx, null, (c) => { location.hash = '#/cards/' + encodeURIComponent(c.id); }); }, 0); }
  return { el, title };
}
