// Plain questions answered on the phone, at once and without Gemini: due dates, fees, caps, spend, best card,
// and whether a named card pays on something. Returns null when the question is not clearly one of these.
import { CATEGORIES, capStatus, ledger, addDays, fmtRM, round2, recommend } from './engine.js';
import { overviewFor } from './overview.js';
import { bestToday, missed } from './insights.js';
import { parseQuestion } from './parse.js';
import { fmtDate, fmtMonth } from './dom.js';

const live = (r) => r && !r.deleted;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const GENERIC = new Set(['card', 'cards', 'visa', 'mastercard', 'master', 'amex', 'platinum', 'infinite', 'signature', 'gold', 'virtual', 'bank', 'cash', 'rebate', 'cashback', 'credit', 'preferred', 'the', 'one', 'online', 'points']);

// letters changed, dropped, added or swapped between two words
export function slip(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// Which saved card a question names. More than one equally good: none.
export function cardNamed(state, text) {
  const words = norm(text).split(' ');
  const scored = (state.cards || []).filter((c) => live(c) && c.status !== 'archived').map((c) => {
    const own = [...new Set(norm(`${c.name} ${c.bank}`).split(' '))].filter((w) => w.length >= 2 && !/^\d+$/.test(w));
    let score = 0, strong = false;
    for (const w of own) {
      const hit = words.some((x) => x === w || (w.length >= 6 && x.length >= 5 && slip(x, w) <= 2));
      if (!hit) continue;
      if (GENERIC.has(w)) score += 1; else { score += 3; strong = true; }
    }
    return { c, score: strong ? score : 0 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return null;
  return scored[0].c;
}

const list = (a) => a.map((x) => `• ${x}`).join('\n');
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const pct = (r) => `${Number((r * 100).toPrecision(3))}%`;

// A plain "which card for this" question the rules can settle without Gemini.
export function isPlainPick(question, parsed) {
  const q = ` ${norm(question)} `;
  if (!parsed.known) return false;
  if (/ (why|how|did|was|were|perk|perks|fee|research|compare|latest|promo|promotion|history|record|recorded|bought|spent|spend so far|last|yesterday|semalam) /.test(q)) return false;
  return !!parsed.amount || / (which card|what card|kad mana|kad apa|best card|use) /.test(q);
}

export function localFacts(state, question, today) {
  const q = ` ${norm(question)} `;
  const has = (re) => re.test(q);
  if (has(/ (research|compare|latest|news|apply|application|recommend a new|new card|best cashback card|in malaysia|promo|promotion|promotions) /)) return null;
  const card = cardNamed(state, question);
  const parsed = parseQuestion(question, today);
  const cards = (state.cards || []).filter((c) => live(c) && (c.status || 'active') === 'active');
  if (!cards.length) return null;
  const pick = (o) => (card ? o.cardId === card.id : o.status !== 'paused');
  const ov = () => overviewFor(state, today).cards.filter(pick);

  // due dates and statements
  if (!parsed.amount && has(/ (due|statement|statements|bill date|payment date|jatuh tempo) /) && !has(/ (perk|perks|fee|fees|spent|spend|charged|how much) /)) {
    const rows = ov().map((o) => {
      const due = o.dueDateForLastStatement && o.dueDateForLastStatement >= today ? [o.dueDateForLastStatement, o.daysToDueForLastStatement] : [o.nextDueDate, o.daysToNextDue];
      return { at: due[1] == null ? 999 : due[1], text: `${o.name}: ${o.nextStatementDate ? `statement ${fmtDate(o.nextStatementDate)}` : 'statement day not set'}, ${due[0] ? `payment due ${fmtDate(due[0])} (${inDays(due[1])})` : 'due day not set'}` };
    }).sort((a, b) => a.at - b.at);
    return { kind: 'dates', text: list(rows.map((r) => r.text)) + (rows.some((r) => r.at === 999) ? '\nAdd a missing day in Cards > Edit card.' : '') };
  }
  // annual fees
  if (has(/ (annual fee|annual fees|yearly fee|yuran tahunan) /) && !has(/ (perk|perks|due|statement|statements) /)) {
    return { kind: 'fees', text: list(ov().map((o) => `${o.name}: ${o.annualFeeRM > 0 ? `${fmtRM(o.annualFeeRM)}${o.annualFeeDate ? ` on ${fmtDate(o.annualFeeDate)}` : ''}${o.annualFeeWaiver ? `. ${o.annualFeeWaiver}` : ''}` : o.annualFeeRM === 0 ? 'no annual fee' : 'not set'}`)) };
  }
  // missed rebate
  if (has(/ (miss|missed|missing|wrong card|better card) /)) {
    const m = missed(state, today.slice(0, 7));
    return { kind: 'missed', text: m.total < 0.01 ? 'Nothing missed this month. Every purchase went on the best card, going by your saved rules.'
      : `You could have earned up to ${fmtRM(m.total)} more this month${m.estimated ? ' (estimate)' : ''}.\n${list(m.items.slice(0, 5).map((x) => `${x.txn.merchant || x.txn.category}, ${fmtRM(x.txn.amount)}: ${x.card.name} would have paid ${fmtRM(x.gain)} more`))}` };
  }
  // caps
  if (has(/ (cap|caps|capped|limit|room left|full) /) && !has(/ (credit limit) /)) {
    const caps = capStatus(state, today).filter((c) => !card || c.card.id === card.id);
    if (!caps.length) return card ? { kind: 'caps', text: `${card.name} has no caps in your rules.` } : null;
    return { kind: 'caps', text: list(caps.map((c) => `${c.card.name}, ${c.label}: ${c.locked ? `locked, ${fmtRM(c.toGo)} more spend needed by ${fmtDate(c.end)}` : c.full ? `full, back ${fmtDate(addDays(c.end, 1))}` : `${fmtRM(c.used)} of ${fmtRM(c.cap)} used${c.spendLeft != null ? `, room for ${fmtRM(c.spendLeft)} more spend` : ''}, resets ${fmtDate(addDays(c.end, 1))}`}`)) };
  }
  // how much did I spend or earn
  if (has(/ (how much|total|berapa) /) && has(/ (spent|spend|spending|charged|charge|earned|earn|got back|belanja|rebate|cashback) /) && !parsed.amount) {
    const month = has(/ (last month|bulan lepas) /) ? addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7) : today.slice(0, 7);
    if (has(/ (year|week|minggu|tahun|since|between|average|january|february|march|april|june|july|august|september|october|november|december) /)) return null;
    const cat = CATEGORIES.find((c) => c !== 'Other' && q.includes(` ${norm(c)} `)) || (parsed.known ? parsed.category : null);
    const { byTxn } = ledger(state);
    const names = [...new Set((state.txns || []).filter(live).map((t) => t.merchant).filter(Boolean))];
    const shop = names.map((n) => ({ n, w: norm(n).split(' ').filter((x) => x.length >= 5) })).find((x) => x.w.some((w) => q.includes(` ${w} `)));
    const rows = (state.txns || []).filter((t) => live(t) && t.date.startsWith(month) && (!card || t.cardId === card.id)
      && (shop ? shop.w.some((w) => ` ${norm(t.merchant)} `.includes(` ${w} `) && q.includes(` ${w} `)) : !cat || t.category === cat));
    const spend = round2(rows.reduce((n, t) => n + Number(t.amount || 0), 0));
    const earned = round2(rows.reduce((n, t) => n + ((byTxn.get(t.id) || {}).reward || 0), 0));
    const what = shop ? ` at ${shop.n}` : cat ? ` on ${cat.toLowerCase()}` : '';
    return { kind: 'spend', text: `${fmtMonth(month)}${what}${card ? `, ${card.name}` : ''}: ${fmtRM(spend)} spent in ${rows.length} purchase${rows.length === 1 ? '' : 's'}, ${fmtRM(earned)} rebate. This counts only what you have recorded.` };
  }
  // does this card pay on this
  if (card && parsed.known && has(/ (rebate|rebates|cashback|cash back|points|reward|rewards|earn|get|got|dapat|entitled) /)) {
    const amount = parsed.amount || 100;
    const r = recommend({ ...state, cards: state.cards.map((c) => (c.id === card.id ? { ...c, status: 'active' } : c)) }, { ...parsed, amount });
    const own = r.find((x) => x.card.id === card.id);
    const names = own.splits.filter((s) => s.reward > 0).map((s) => (state.rules.find((x) => x.id === s.ruleId) || {}).name).filter(Boolean);
    const best = r[0];
    const how = { store: 'in store', online: 'online', auto: 'by auto-debit' }[parsed.channel];
    let text = own.reward > 0 ? `Yes. ${card.name} earns ${fmtRM(own.reward)} on ${fmtRM(amount)} of ${parsed.category.toLowerCase()} ${how}${own.estimated ? ' (estimate)' : ''}, from its rule "${names.join('" and "')}".`
      : `No. ${card.name} earns nothing on ${parsed.category.toLowerCase()} ${how}, going by your saved rules.`;
    const b = own.blocked[0];
    if (b) text += b.why === 'full' ? ` Its "${b.rule.name}" cap is full.` : ` "${b.rule.name}" needs ${fmtRM(b.toGo)} more spend first.`;
    if (best && best.card.id !== card.id && best.reward > own.reward + 0.005) text += `\n${best.card.name} pays more: ${fmtRM(best.reward)}${best.estimated ? ' (estimate)' : ''}.`;
    return { kind: 'pays', text };
  }
  // where should I spend
  if (!parsed.known && !parsed.amount && has(/ (where should i spend|which card for what|best card|which card to use|which card should i use|cheat sheet|kad mana) /)) {
    const g = bestToday(state, today);
    if (!g.length) return null;
    return { kind: 'best', text: `Best card today:\n${list(g.map((x) => `${x.categories.join(', ')}: ${x.card} (${pct(x.per100 / 100)}${x.estimated ? ', estimate' : ''})`))}` };
  }
  return null;
}
