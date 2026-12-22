// Offline "which card" answers, and the context sent to Gemini. Uses engine.js only.
import { recommend, capStatus, fmtRM, CATEGORIES, usedFirstReason, addDays, ledger, summary, round2 } from './engine.js';
import { parseQuestion } from './parse.js';
import { scrubDeep } from './safe.js';
import { overviewFor } from './overview.js';

export function answerLocal(state, question, today) {
  const parsed = parseQuestion(question, today);
  return answerFor(state, parsed);
}

export function answerFor(state, parsed) {
  const perHundred = !(parsed.amount > 0);
  const amount = perHundred ? 100 : parsed.amount;
  const ranking = recommend(state, { amount: perHundred ? null : amount, category: parsed.category, channel: parsed.channel, date: parsed.date });
  const caps = capStatus(state, parsed.date);
  const skip = ranking
    .filter((r) => r.blocked.some((b) => b.why === 'full'))
    .map((r) => r.card.name);
  const best = ranking[0] || null;
  let headline;
  if (!best) headline = 'No active cards yet. Add a card in Cards.';
  else if (best.reward <= 0 && !best.unknown) headline = `No card earns a rebate on this. ${best.card.name} is as good as any.`;
  else {
    headline = `Use ${best.card.name}.`;
  }
  const basis = perHundred ? 'per RM100' : `on ${fmtRM(amount)}`;
  const detail = best
    ? `Earns ${fmtRM(best.reward)} ${basis}${best.estimated ? ' (estimate)' : ''}.${best.unlocked > 0 ? ` That includes ${fmtRM(best.unlocked)} it unlocks on earlier purchases by reaching the minimum spend.` : ''}`
    : '';
  const reason = best && best.usedFirst ? usedFirstReason(best.usedFirst) : '';
  return { parsed, perHundred, amount, ranking, caps, skip, best, headline, detail, reason };
}

// What Gemini may see for a "which card" question: card names, rules, cap fill, today's date. No merchants, receipts or digits.
export function buildContext(state, parsed, today) {
  const answer = answerFor(state, parsed);
  const cards = (state.cards || []).filter((c) => !c.deleted && c.status !== 'archived').map((c) => ({
    name: c.name, status: c.status,
    rules: (state.rules || []).filter((r) => !r.deleted && r.cardId === c.id).map((r) => ({
      name: r.name, categories: r.categories, channels: r.channels, days: r.days,
      ratePercent: r.rate == null ? null : Math.round(r.rate * 1e6) / 1e4,
      capRewardRM: r.capReward, capSpendRM: r.capSpend, overallCapName: r.totalGroup || null, overallCapRewardRM: r.totalGroup ? r.totalCap : null, minSpendRM: r.minSpend,
      estimate: !!r.estimated, kind: r.kind, useFirst: !!r.useFirst,
    })),
  }));
  return {
    today,
    purchase: { amountRM: answer.perHundred ? null : answer.amount, category: parsed.category, channel: parsed.channel, date: parsed.date },
    perRM100: answer.perHundred,
    cards,
    capFill: answer.caps.map((c) => ({ card: c.card.name, cap: c.label, unit: c.unit, used: c.used, limit: c.cap, full: c.full, ...(c.locked ? { lockedUntilSpendRM: c.minSpend, moreSpendNeededRM: c.toGo } : {}), backOn: addDays(c.end, 1), estimate: c.estimated })),
    engineRanking: answer.ranking.map((r) => ({
      card: r.card.name, rewardRM: r.reward, estimate: r.estimated, usedFirst: !!r.usedFirst,
      blocked: r.blocked.map((b) => ({ rule: b.rule.name, why: b.why, toGoRM: b.toGo })),
    })),
    categories: CATEGORIES,
  };
}

// What Gemini may see for a question about your records: card name and bank, rebate rules, cap fill,
// monthly totals, and recent purchases (date, shop, amount, card, category, rebate).
// Never card digits, expiry dates, security codes, notes, receipts or ids. Every string is scrubbed again before it leaves.
const MAX_PURCHASES = 300;
const MAX_CHARS = 45000;
const monthOf = (d, n) => { const [y, m] = d.slice(0, 7).split('-').map(Number); const t = y * 12 + (m - 1) - n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };

const withoutIds = (o) => ({ ...o, cards: o.cards.map(({ cardId, ...c }) => c) }); // eslint-disable-line no-unused-vars

export function buildRecordsContext(state, today) {
  const cards = (state.cards || []).filter((c) => !c.deleted);
  const name = new Map(cards.map((c) => [c.id, c.name]));
  const { byTxn } = ledger(state);
  const live = (state.txns || []).filter((t) => !t.deleted).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const months = [0, 1, 2].map((n) => monthOf(today, n));
  const monthly = months.map((m) => {
    const s = summary(state, m);
    return {
      month: m, spendRM: s.spend, rebateRM: s.reward,
      byCard: Object.entries(s.byCard).map(([id, v]) => ({ card: name.get(id) || 'Unknown card', spendRM: v.spend, rebateRM: v.reward })),
      byCategory: Object.entries(s.byCategory).map(([cat, v]) => ({ category: cat, spendRM: v.spend, rebateRM: v.reward })),
    };
  });
  const base = buildContext(state, { amount: null, category: 'Other', channel: 'store', date: today }, today);
  const ctx = {
    today,
    cards: base.cards.map((c) => ({ ...c, bank: (cards.find((x) => x.name === c.name) || {}).bank || '' })),
    capFill: base.capFill,
    monthly,
    overview: withoutIds(overviewFor(state, today)),
    totalPurchasesRecorded: live.length,
    purchases: [],
  };
  for (const t of live.slice(0, MAX_PURCHASES)) {
    const l = byTxn.get(t.id) || { reward: 0, estimated: false };
    ctx.purchases.push({ date: t.date, shop: t.merchant || '', amountRM: round2(Number(t.amount) || 0), card: name.get(t.cardId) || 'Unknown card', category: t.category || 'Other', channel: t.channel || 'store', rebateRM: round2(l.reward), estimate: !!l.estimated, ...(t.items ? { items: String(t.items).split(/\r?\n/).filter(Boolean).slice(0, 12).join('; ').slice(0, 240) } : {}) });
  }
  while (ctx.purchases.length > 20 && JSON.stringify(ctx).length > MAX_CHARS) ctx.purchases.length = Math.floor(ctx.purchases.length * 0.8);
  ctx.purchasesShown = ctx.purchases.length;
  return scrubDeep(ctx);
}

// For a web search only public facts leave the phone: card names and banks. No purchases, amounts, dates of spend or notes.
export function buildResearchContext(state, today) {
  const cards = (state.cards || []).filter((c) => !c.deleted && c.status !== 'archived').map((c) => ({ name: c.name, bank: c.bank || '' }));
  return scrubDeep({ today, cards });
}
