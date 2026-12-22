// Advice worked out on the phone: reminders, what a better card choice would have earned, and checking the
// bank's real rebate against the app's estimate. Pure functions, no DOM, no network.
import { addDays, capStatus, ledger, periodOf, recommend, round2, fmtRM } from './engine.js';
import { cardOverview, daysBetween, bestByCategory } from './overview.js';

const live = (r) => r && !r.deleted;
const activeCards = (s) => (s.cards || []).filter((c) => live(c) && (c.status || 'active') === 'active');
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

// ---------- a better card choice ----------
// Replays the month in order, giving each purchase to the card that paid most at that moment, with caps filling as
// they would have. The gap to what was really earned is the honest "could have earned" figure.
export function missed(state, month) {
  const act = new Set(activeCards(state).map((c) => c.id));
  const all = (state.txns || []).filter((t) => live(t) && t.date.startsWith(month)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  if (!all.length || !act.size) return { total: 0, estimated: false, items: [] };
  const from = addDays(`${month}-01`, -62);
  const before = (state.txns || []).filter((t) => live(t) && t.date >= from && t.date < `${month}-01`);
  const real = { ...state, txns: [...before, ...all] };
  const actual = ledger(real).byTxn;
  const sim = { ...state, txns: before.slice() };
  const picks = [];
  for (const t of all) {
    const ranked = recommend(sim, t).slice().sort((a, b) => b.reward - a.reward);
    const best = ranked[0];
    const own = ranked.find((r) => r.card.id === t.cardId);
    const better = best && best.reward > (own ? own.reward : 0) + 0.005;
    sim.txns.push({ ...t, cardId: better ? best.card.id : t.cardId });
    if (better) picks.push({ txn: t, best });
  }
  const ideal = ledger(sim).byTxn;
  const sum = (m) => all.reduce((n, t) => n + ((m.get(t.id) || {}).reward || 0), 0);
  const items = picks.map(({ txn, best }) => {
    const want = ideal.get(txn.id) || { reward: 0 }, got = actual.get(txn.id) || { reward: 0 };
    return { txn, card: best.card, gain: round2(want.reward - got.reward), estimated: !!want.estimated };
  }).filter((x) => x.gain >= 0.01).sort((a, b) => b.gain - a.gain);
  const total = round2(Math.max(0, sum(ideal) - sum(actual)));
  return { total, estimated: items.some((x) => x.estimated), items: total >= 0.01 ? items : [] };
}

// ---------- statement check ----------
// Kept with the cap adjustments, so it syncs without a new sheet column.
export const checkId = (cardId, end) => `${cardId}:check|${end}`;

export function statementChecks(state, card, today, n = 3) {
  const out = [];
  if (!(Number(card.statementDay) > 0)) return out;
  const { byTxn } = ledger(state);
  const rules = new Map((state.rules || []).map((r) => [r.id, r]));
  let end = addDays(periodOf({ period: 'statement' }, card, today).start, -1);
  for (let i = 0; i < n; i++) {
    const cyc = periodOf({ period: 'statement' }, card, end);
    const txns = (state.txns || []).filter((t) => live(t) && t.cardId === card.id && t.date >= cyc.start && t.date <= cyc.end);
    if (txns.length) {
      let expected = 0, estSpend = 0, fixed = 0, spend = 0;
      const est = new Set();
      for (const t of txns) {
        const l = byTxn.get(t.id) || { reward: 0, splits: [] };
        expected += l.reward; spend += Number(t.amount) || 0;
        for (const s of l.splits) {
          const r = rules.get(s.ruleId);
          if (r && r.estimated) { est.add(r.id); estSpend += s.spend; } else fixed += s.reward;
        }
      }
      const row = (state.adjusts || []).find((a) => live(a) && a.id === checkId(card.id, cyc.end));
      const actual = row ? Number(row.used) || 0 : null;
      // Only one estimated rule, and the bank's figure did not hit its cap: then the real rate can be worked out.
      let suggest = null;
      if (actual != null && est.size === 1 && estSpend > 0) {
        const rule = rules.get([...est][0]);
        const paid = actual - fixed;
        const capped = rule.capReward != null && paid >= rule.capReward - 0.01;
        const rate = paid / estSpend;
        if (!capped && rate >= 0 && rate <= 0.25 && Math.abs(rate - rule.rate) >= 0.0005) suggest = { rule, rate: Math.round(rate * 1e5) / 1e5 };
      }
      out.push({ start: cyc.start, end: cyc.end, count: txns.length, spend: round2(spend), expected: round2(expected), actual, diff: actual == null ? null : round2(actual - expected), suggest, row });
    }
    end = addDays(cyc.start, -1);
  }
  return out;
}

// ---------- reminders ----------
export function alerts(state, today) {
  const out = [];
  const add = (level, kind, card, title, text) => out.push({ level, kind, cardId: card.id, title, text });
  const { byTxn } = ledger(state);
  const caps = capStatus(state, today);
  for (const card of (state.cards || []).filter((c) => live(c) && c.status !== 'archived')) {
    const o = cardOverview(state, card, today, byTxn);
    const used = (state.txns || []).some((t) => live(t) && t.cardId === card.id);
    if (o.dueDaySet && o.daysToDueForLastStatement != null && o.daysToDueForLastStatement >= 0 && o.daysToDueForLastStatement <= 7 && o.lastStatementSpendRM > 0) {
      add(o.daysToDueForLastStatement <= 3 ? 'high' : 'mid', 'due', card, `${card.name}: pay ${inDays(o.daysToDueForLastStatement)}`, `${fmtRM(o.lastStatementSpendRM)} recorded on the last statement. Check the bank's full amount.`);
    }
    if (o.annualFeeRM > 0 && o.daysToAnnualFee != null && o.daysToAnnualFee <= 30) {
      add('mid', 'fee', card, `${card.name}: annual fee ${inDays(o.daysToAnnualFee)}`, `${fmtRM(o.annualFeeRM)}. ${o.annualFeeWaiver || 'Ask the bank for a waiver before then.'}`);
    }
    if ((card.status || 'active') !== 'active') continue;
    const locked = caps.filter((c) => c.card.id === card.id && c.locked && !c.unknown);
    if (locked.length && used) {
      const c = locked.slice().sort((a, b) => a.toGo - b.toGo)[0];
      const left = daysBetween(today, c.end);
      if (c.spent > 0 && (c.spent >= c.minSpend / 2 || left <= 10)) add('mid', 'min', card, `${card.name}: ${fmtRM(c.toGo)} more to unlock its rebate`, `Needs ${fmtRM(c.minSpend)} by the end of this period, ${left === 0 ? 'which is today' : inDays(left)}.`);
    }
    const chk = statementChecks(state, card, today, 1)[0];
    if (chk && chk.actual == null && chk.expected >= 0.5 && daysBetween(chk.end, today) >= 2 && daysBetween(chk.end, today) <= 25) {
      add('low', 'check', card, `${card.name}: check the rebate on your statement`, `The app expects ${fmtRM(chk.expected)}. Enter what the bank paid to keep the rates right.`);
    }
  }
  const rank = { high: 0, mid: 1, low: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ---------- best card today, grouped by card ----------
export function bestToday(state, today) {
  const groups = [];
  for (const r of bestByCategory(state, today)) {
    const key = `${r.best.card}|${r.best.rewardPerRM100}|${r.channel}`;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push(g = { key, card: r.best.card, cardId: r.best.cardId, per100: r.best.rewardPerRM100, estimated: r.best.estimate, channel: r.channel, categories: [] });
    g.categories.push(r.category);
  }
  return groups.sort((a, b) => b.per100 - a.per100);
}
