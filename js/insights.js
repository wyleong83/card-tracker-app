// Advice worked out on the phone: reminders, what a better card choice would have earned, and checking the
// bank's real rebate against the app's estimate. Pure functions, no DOM, no network.
import { minimumAmount, addDays, capStatus, ledger, periodOf, poolKey, totalPoolKey, recommend, round2, ruleMatches, fmtRM } from './engine.js';
import { cardOverview, daysBetween, bestByCategory } from './overview.js';

const live = (r) => r && !r.deleted;
const activeCards = (s) => (s.cards || []).filter((c) => live(c) && (c.status || 'active') === 'active');
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

// ---------- a better card choice ----------
// Replays the month in order, giving each purchase to the card the Now screen would have named, with caps filling as
// they would have. Following the app therefore always scores zero missed.
// A purchase on a paused or removed card stays where it was: the app has no better advice about those.
export function missed(state, month) {
  const none = { total: 0, estimated: false, items: [], offset: 0 };
  const act = new Set(activeCards(state).map((c) => c.id));
  const all = (state.txns || []).filter((t) => live(t) && String(t.date).startsWith(month)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  if (!all.length || !act.size) return none;
  const from = addDays(`${month}-01`, -31);
  const before = (state.txns || []).filter((t) => live(t) && t.date >= from && t.date < `${month}-01`);
  const actual = ledger({ ...state, txns: [...before, ...all] }).byTxn;
  const sim = { ...state, txns: before.slice() };
  const picks = new Map();
  for (const t of all) {
    const best = act.has(t.cardId) ? recommend(sim, t)[0] : null;
    if (best && best.card.id !== t.cardId && best.reward > 0) picks.set(t.id, best.card);
    sim.txns.push(picks.has(t.id) ? { ...t, cardId: best.card.id } : t);
  }
  const ideal = ledger(sim).byTxn;
  const got = (m, t) => (m.get(t.id) || { reward: 0 }).reward;
  const total = round2(all.reduce((n, t) => n + got(ideal, t) - got(actual, t), 0));
  if (total < 0.01) return none;
  const items = all.filter((t) => picks.has(t.id)).map((t) => ({ txn: t, card: picks.get(t.id), gain: round2(got(ideal, t) - got(actual, t)), estimated: !!(ideal.get(t.id) || {}).estimated }))
    .filter((x) => x.gain >= 0.01).sort((a, b) => b.gain - a.gain);
  // what the switch would have cost other purchases (a cap used sooner), so the lines add up to the total
  const offset = round2(total - items.reduce((n, x) => n + x.gain, 0));
  return { total, estimated: items.some((x) => x.estimated), items, offset };
}

// ---------- statement check ----------
// Kept with the cap adjustments, so it syncs without a new sheet column.
export const checkId = (cardId, end) => `${cardId}:check|${end}`;

// Points cards are left out: a statement shows points, not a ringgit figure to compare.
export function statementChecks(state, card, today, n = 3) {
  const out = [];
  if (!(Number(card.statementDay) > 0)) return out;
  const { byTxn } = ledger(state);
  const mine = (state.rules || []).filter((r) => live(r) && r.cardId === card.id);
  const rules = new Map(mine.map((r) => [r.id, r]));
  const cash = mine.filter((r) => r.kind !== 'points');
  if (!cash.length) return out;
  let end = addDays(periodOf({ period: 'statement' }, card, today).start, -1);
  for (let i = 0; i < n; i++) {
    const cyc = periodOf({ period: 'statement' }, card, end);
    const txns = (state.txns || []).filter((t) => live(t) && t.cardId === card.id && t.date >= cyc.start && t.date <= cyc.end);
    if (txns.length) {
      let expected = 0, spend = 0, byHand = 0;
      for (const t of txns) {
        spend += Number(t.amount) || 0;
        for (const s of (byTxn.get(t.id) || { splits: [] }).splits) if ((rules.get(s.ruleId) || {}).kind !== 'points') expected += s.reward;
      }
      // rebate entered by hand as already used in this same period
      const hand = (state.adjusts || []).filter((a) => live(a) && a.id.startsWith(card.id + ':') && a.id.endsWith('|' + cyc.end) && a.id !== checkId(card.id, cyc.end) && (a.full || Number(a.used) > 0));
      for (const a of hand) if (cash.some((r) => r.capReward != null && r.period === 'statement' && `${poolKey(r)}|${cyc.end}` === a.id) && !a.full) byHand += Number(a.used) || 0;
      const overall = hand.filter((a) => !a.full && cash.some((r) => r.period === 'statement' && r.totalGroup && `${totalPoolKey(r)}|${cyc.end}` === a.id)).reduce((n, a) => n + (Number(a.used) || 0), 0);
      byHand = Math.max(byHand, overall); // the overall figure already includes its categories
      expected += byHand;
      const row = (state.adjusts || []).find((a) => live(a) && a.id === checkId(card.id, cyc.end));
      const actual = row ? Number(row.used) || 0 : null;
      out.push({ start: cyc.start, end: cyc.end, count: txns.length, spend: round2(spend), expected: round2(expected), byHand: round2(byHand), actual, diff: actual == null ? null : round2(actual - expected),
        suggest: actual == null || hand.length ? null : realRate(mine, txns, actual, byTxn), row });
    }
    end = addDays(cyc.start, -1);
  }
  return out;
}

// The bank's real rate, only when nothing else can explain the gap: one estimated cash rule with a plain statement cap,
// no other rule paying more on the same purchases, and a rebate below the cap.
function realRate(mine, txns, actual, byTxn) {
  const est = mine.filter((r) => r.estimated && r.kind !== 'points' && typeof r.rate === 'number' && txns.some((t) => ruleMatches(r, t)));
  if (est.length !== 1) return null;
  const rule = est[0];
  if (rule.period !== 'statement' || rule.capSpend != null || rule.minSpend > 0 || rule.capGroup || rule.totalGroup) return null;
  const on = txns.filter((t) => ruleMatches(rule, t));
  if (mine.some((r) => r !== rule && on.some((t) => ruleMatches(r, t)))) return null;
  const spend = on.reduce((n, t) => n + (Number(t.amount) || 0), 0);
  const fixed = txns.filter((t) => !on.includes(t)).reduce((n, t) => n + ((byTxn.get(t.id) || {}).reward || 0), 0);
  const paid = actual - fixed;
  const rate = paid / spend;
  if (!(spend > 0) || paid < 0 || rate > 0.25 || (rule.capReward != null && paid >= rule.capReward - 0.01)) return null;
  if (Math.abs(rate * spend - Math.min(rule.rate * spend, rule.capReward == null ? Infinity : rule.capReward)) < 0.05) return null; // already matches to the sen
  return { rule, rate: Math.round(rate * 1e5) / 1e5 };
}

// ---------- is a minimum-spend card worth feeding? ----------
// Takes the last full statement cycle as a normal month and compares buying card by card with putting the minimum here first.
export function minimumPlan(state, card, today) {
  if (!(Number(card.statementDay) > 0)) return null;
  const mins = (state.rules || []).filter((r) => live(r) && r.cardId === card.id && r.minSpend > 0 && r.rate > 0);
  if (!mins.length) return null;
  const need = Math.min(...mins.map((r) => r.minSpend));
  const cyc = periodOf({ period: 'statement' }, card, addDays(periodOf({ period: 'statement' }, card, today).start, -1));
  const act = new Set(activeCards(state).map((c) => c.id));
  const month = (state.txns || []).filter((t) => live(t) && act.has(t.cardId) && t.date >= cyc.start && t.date <= cyc.end).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  if (month.reduce((n, t) => n + minimumAmount(t), 0) < need) return null;
  const base = { ...state, adjusts: [] };
  const run = (forced) => {
    const s = { ...base, txns: [] };
    for (const t of month) { const b = forced.has(t.id) ? null : recommend(s, t)[0]; s.txns.push({ ...t, cardId: forced.has(t.id) ? card.id : b ? b.card.id : t.cardId }); }
    let sum = 0; for (const v of ledger(s).byTxn.values()) sum += v.reward;
    return sum;
  };
  // purchases its high rate covers first, then the others in order until the minimum is met
  const covered = month.filter((t) => mins.some((r) => ruleMatches(r, t))), rest = month.filter((t) => !covered.includes(t));
  const some = new Set(); let sum = 0;
  for (const t of [...covered, ...rest]) { if (sum >= need) break; if (!minimumAmount(t)) continue; some.add(t.id); sum += minimumAmount(t); }
  const usual = run(new Set());
  const focus = Math.max(run(some), run(new Set(month.map((t) => t.id))));
  return { need, start: cyc.start, end: cyc.end, usual: round2(usual), focus: round2(focus), gain: round2(focus - usual) };
}

// ---------- reminders ----------
export const seenId = (cardId, kind, key) => `${cardId}:seen|${kind}|${key}`;

export function alerts(state, today) {
  const out = [];
  const seen = new Set((state.adjusts || []).filter(live).map((a) => a.id));
  const add = (level, kind, card, key, title, text) => {
    const id = key ? seenId(card.id, kind, key) : '';
    if (!id || !seen.has(id)) out.push({ level, kind, cardId: card.id, id, title, text });
  };
  const undated = (state.txns || []).filter((t) => live(t) && !/^\d{4}-\d{2}-\d{2}$/.test(t.date)).length;
  if (undated) out.push({ level: 'high', kind: 'date', cardId: '', id: '', title: `${undated} purchase${undated === 1 ? ' needs' : 's need'} a date`, text: 'Open the Log and set it. Until then it earns nothing in the app.' });
  const { byTxn } = ledger(state);
  const caps = capStatus(state, today);
  const act = new Set(activeCards(state).map((c) => c.id));
  const month = (state.txns || []).filter((t) => live(t) && act.has(t.cardId) && t.date > addDays(today, -30) && t.date <= today).reduce((n, t) => n + Number(t.amount || 0), 0);
  for (const card of (state.cards || []).filter((c) => live(c) && c.status !== 'archived')) {
    const o = cardOverview(state, card, today, byTxn);
    if (o.dueDaySet && o.daysToDueForLastStatement != null && o.daysToDueForLastStatement >= 0 && o.daysToDueForLastStatement <= 7 && (act.has(card.id) || o.lastStatementSpendRM > 0)) {
      add(o.daysToDueForLastStatement <= 3 ? 'high' : 'mid', 'due', card, o.dueDateForLastStatement, `${card.name}: pay ${inDays(o.daysToDueForLastStatement)}`, o.lastStatementSpendRM > 0 ? `${fmtRM(o.lastStatementSpendRM)} recorded on the last statement. Check the bank's full amount.` : 'The app has no purchases for that statement. Check the bank for the amount, or tap Done if nothing is owed.');
    }
    if (o.annualFeeRM > 0 && o.daysToAnnualFee != null && o.daysToAnnualFee <= 30) {
      add('mid', 'fee', card, o.annualFeeDate, `${card.name}: annual fee ${inDays(o.daysToAnnualFee)}`, `${fmtRM(o.annualFeeRM)}. ${o.annualFeeWaiver || 'Ask the bank for a waiver before then.'}`);
    }
    if (!act.has(card.id)) continue;
    const own = caps.filter((c) => c.card.id === card.id);
    if (own.some((c) => c.noDay)) { add('mid', 'day', card, '', `${card.name}: set its statement day`, 'Its caps reset with the statement, so the app cannot count them right without it.'); continue; }
    // Only when it can really be reached at the pace of the last 30 days, or is nearly there.
    const c = own.filter((x) => x.locked && !x.unknown).sort((a, b) => a.toGo - b.toGo)[0];
    if (c && c.spent > 0) {
      const left = daysBetween(today, c.end);
      if (c.toGo <= c.minSpend * 0.1 || (c.spent >= c.minSpend / 2 && c.toGo <= (month / 30) * left)) add('mid', 'min', card, c.end, `${card.name}: ${fmtRM(c.toGo)} more to unlock its rebate`, `Needs ${fmtRM(c.minSpend)} by ${left === 0 ? 'today' : `the end of this period, ${inDays(left)}`}.`);
    }
    const plan = c ? minimumPlan(state, card, today) : null;
    if (plan && plan.gain >= 5) add('low', 'plan', card, plan.end, `${card.name}: worth putting ${fmtRM(plan.need)} a month on it`, `On last cycle's purchases that would have earned ${fmtRM(plan.focus)}, against ${fmtRM(plan.usual)} choosing card by card.`);
    const chk = statementChecks(state, card, today, 1)[0];
    if (chk && chk.actual == null && chk.expected >= 0.5 && daysBetween(chk.end, today) >= 2 && daysBetween(chk.end, today) <= 25) {
      add('low', 'check', card, chk.end, `${card.name}: check the rebate on your statement`, `The app expects ${fmtRM(chk.expected)}. Enter what the bank paid to keep the rates right.`);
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
