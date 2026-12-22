// Per-card facts for the dashboard and for Gemini: statement and due dates, spend so far, annual fee, utilization, best card by category.
// Pure functions, no DOM. All dates are YYYY-MM-DD strings in the phone's local day.
import { CATEGORIES, addDays, periodOf, ledger, capStatus, recommend, round2 } from './engine.js';

const pad = (n) => String(n).padStart(2, '0');
const fmt = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const parse = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; };
const addM = (y, m, n) => { const t = y * 12 + (m - 1) + n; return { y: Math.floor(t / 12), m: (t % 12) + 1 }; };
const num = (v) => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
export const daysBetween = (a, b) => { const x = parse(a), y = parse(b); return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86400000); };

// First date after `after` that falls on day-of-month `day` (a day past the month's end means its last day).
export function nextDayAfter(after, day) {
  const p = parse(after);
  for (let i = 0; i < 3; i++) {
    const { y, m } = addM(p.y, p.m, i);
    const cand = fmt(y, m, Math.min(day, daysIn(y, m)));
    if (cand > after) return cand;
  }
  return null;
}

// Next time the annual fee falls on or after today.
export function nextFeeDate(card, today) {
  const fee = num(card.annualFee), month = num(card.feeMonth);
  if (!(fee > 0) || !(month >= 1 && month <= 12)) return null;
  const day = num(card.feeDay) || num(card.statementDay) || 1;
  const p = parse(today);
  for (let i = 0; i < 2; i++) {
    const y = p.y + i;
    const cand = fmt(y, month, Math.min(day, daysIn(y, month)));
    if (cand >= today) return cand;
  }
  return null;
}

export function cardOverview(state, card, today, byTxn) {
  const sd = num(card.statementDay);
  const cyc = periodOf({ period: 'statement' }, card, today); // start..end of the cycle that today sits in
  const lastStatement = addDays(cyc.start, -1);
  const prevCyc = periodOf({ period: 'statement' }, card, lastStatement);
  const spend = (from, to) => round2((state.txns || []).filter((t) => !t.deleted && t.cardId === card.id && t.date >= from && t.date <= to).reduce((s, t) => s + (Number(t.amount) || 0), 0));
  const cyc_txns = (state.txns || []).filter((t) => !t.deleted && t.cardId === card.id && t.date >= cyc.start && t.date <= today);
  const cats = new Map();
  for (const t of cyc_txns) {
    const c = t.category || 'Other';
    const e = cats.get(c) || { category: c, spendRM: 0, rebateRM: 0 };
    e.spendRM += Number(t.amount) || 0;
    const l = byTxn && byTxn.get(t.id);
    e.rebateRM += l ? l.reward : 0;
    cats.set(c, e);
  }
  const dueDay = num(card.dueDay);
  const dueForLast = dueDay ? nextDayAfter(lastStatement, dueDay) : null;
  const nextDue = dueDay ? nextDayAfter(cyc.end, dueDay) : null;
  const feeDate = nextFeeDate(card, today);
  return {
    cardId: card.id, name: card.name, bank: card.bank || '', status: card.status,
    statementDaySet: !!sd,
    cycleStart: cyc.start, lastStatementDate: sd ? lastStatement : null, nextStatementDate: sd ? cyc.end : null,
    daysToNextStatement: sd ? daysBetween(today, cyc.end) : null,
    chargedThisCycleRM: spend(cyc.start, today),
    lastStatementSpendRM: sd ? spend(prevCyc.start, prevCyc.end) : null,
    dueDaySet: !!dueDay,
    dueDateForLastStatement: dueForLast, daysToDueForLastStatement: dueForLast ? daysBetween(today, dueForLast) : null,
    nextDueDate: nextDue, daysToNextDue: nextDue ? daysBetween(today, nextDue) : null,
    annualFeeRM: num(card.annualFee), annualFeeDate: feeDate, daysToAnnualFee: feeDate ? daysBetween(today, feeDate) : null,
    annualFeeWaiver: card.feeWaiver || '',
    perks: String(card.perks || '').slice(0, 600),
    byCategoryThisCycle: [...cats.values()].map((e) => ({ category: e.category, spendRM: round2(e.spendRM), rebateRM: round2(e.rebateRM) })).sort((a, b) => b.spendRM - a.spendRM),
  };
}

// Best card to use today for each kind of spend, with a second choice. Uses the same rebate engine as the Now screen.
export function bestByCategory(state, today) {
  const out = [];
  for (const category of CATEGORIES) {
    const channel = category === 'Online shopping' || category === 'E-wallet top-up' ? 'online' : 'store';
    const ranking = recommend(state, { amount: 100, category, channel, date: today }).filter((r) => r.reward > 0);
    if (!ranking.length) continue;
    out.push({
      category, channel,
      best: { cardId: ranking[0].card.id, card: ranking[0].card.name, rewardPerRM100: round2(ranking[0].reward), estimate: !!ranking[0].estimated },
      second: ranking[1] ? { card: ranking[1].card.name, rewardPerRM100: round2(ranking[1].reward), estimate: !!ranking[1].estimated } : null,
    });
  }
  return out;
}

export function overviewFor(state, today) {
  const { byTxn } = ledger(state);
  const cards = (state.cards || []).filter((c) => !c.deleted && c.status !== 'archived');
  return {
    cards: cards.map((c) => cardOverview(state, c, today, byTxn)),
    caps: capStatus(state, today).map((c) => ({ card: c.card.name, cap: c.label, unit: c.unit, used: c.used, limit: c.cap, full: c.full, resetsOn: addDays(c.end, 1), estimate: !!c.estimated })),
    bestByCategory: bestByCategory(state, today).map(({ best: { cardId, ...best }, ...r }) => ({ ...r, best })), // eslint-disable-line no-unused-vars
  };
}
