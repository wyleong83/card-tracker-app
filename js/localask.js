// Offline "which card" answers, and the context sent to Gemini. Uses engine.js only.
import { recommend, capStatus, fmtRM, CATEGORIES, usedFirstReason, addDays } from './engine.js';
import { parseQuestion } from './parse.js';

export function answerLocal(state, question, today) {
  const parsed = parseQuestion(question, today);
  return answerFor(state, parsed);
}

export function answerFor(state, parsed) {
  const perHundred = !(parsed.amount > 0);
  const amount = perHundred ? 100 : parsed.amount;
  const ranking = recommend(state, { amount, category: parsed.category, channel: parsed.channel, date: parsed.date });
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
    ? `Earns ${fmtRM(best.reward)} ${basis}${best.estimated ? ' (estimate)' : ''}.`
    : '';
  const reason = best && best.usedFirst ? usedFirstReason(best.usedFirst) : '';
  return { parsed, perHundred, amount, ranking, caps, skip, best, headline, detail, reason };
}

// What Gemini may see: card names, rules, cap fill, today's date. No merchants, receipts or digits.
export function buildContext(state, parsed, today) {
  const answer = answerFor(state, parsed);
  const cards = (state.cards || []).filter((c) => !c.deleted && c.status !== 'archived').map((c) => ({
    name: c.name, status: c.status,
    rules: (state.rules || []).filter((r) => !r.deleted && r.cardId === c.id).map((r) => ({
      name: r.name, categories: r.categories, channels: r.channels, days: r.days,
      ratePercent: r.rate == null ? null : Math.round(r.rate * 1e6) / 1e4,
      capRewardRM: r.capReward, capSpendRM: r.capSpend, minSpendRM: r.minSpend,
      estimate: !!r.estimated, kind: r.kind, useFirst: !!r.useFirst,
    })),
  }));
  return {
    today,
    purchase: { amountRM: answer.perHundred ? null : answer.amount, category: parsed.category, channel: parsed.channel, date: parsed.date },
    perRM100: answer.perHundred,
    cards,
    capFill: answer.caps.map((c) => ({ card: c.card.name, cap: c.label, unit: c.unit, used: c.used, limit: c.cap, full: c.full, backOn: addDays(c.end, 1), estimate: c.estimated })),
    engineRanking: answer.ranking.map((r) => ({
      card: r.card.name, rewardRM: r.reward, estimate: r.estimated, usedFirst: !!r.usedFirst,
      blocked: r.blocked.map((b) => ({ rule: b.rule.name, why: b.why, toGoRM: b.toGo })),
    })),
    categories: CATEGORIES,
  };
}
