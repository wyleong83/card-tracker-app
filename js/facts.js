// Plain questions answered on the phone, at once and without Gemini: due dates, fees, caps, spend, best card,
// and whether a named card pays on something. Returns null when the question is not clearly one of these.
import { CATEGORIES, capStatus, poolKey, ledger, addDays, fmtRM, round2, recommend } from './engine.js';
import { overviewFor } from './overview.js';
import { bestToday, missed } from './insights.js';
import { parseQuestion, categoriesIn } from './parse.js';
import { fmtDate, fmtMonth } from './dom.js';

const live = (r) => r && !r.deleted;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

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

const STOP = new Set(['card', 'cards', 'credit', 'cash', 'rebate', 'cashback', 'online', 'the', 'one', 'bank', 'points', 'and', 'for']);
const BRANDS = /^(visa|mastercard|amex|unionpay|maybank|mbb|cimb|hsbc|uob|rhb|ambank|ocbc|alliance|affin|aeon|citi|citibank|muamalat|bsn)$/;

// Which saved cards a question names: one, several that fit equally well, or a brand none of them has.
export function cardsNamed(state, text) {
  const words = norm(text).split(' ').filter((w) => !STOP.has(w));
  let top = 0, hits = [], known = new Set();
  for (const c of (state.cards || []).filter((x) => live(x) && x.status !== 'archived')) {
    const own = [...new Set(norm(`${c.name} ${c.bank}`).split(' '))].filter((w) => w.length >= 2 && !STOP.has(w));
    let score = 0;
    for (const x of words) {
      if (!own.some((w) => x === w || (w.length >= 6 && x.length >= 5 && x[0] === w[0] && slip(x, w) <= 2))) continue;
      score += 1; known.add(x);
    }
    if (score > top) { top = score; hits = [c]; } else if (score && score === top) hits.push(c);
  }
  return { cards: hits, unknown: words.some((w) => BRANDS.test(w) && !known.has(w)) };
}
export function cardNamed(state, text) { const r = cardsNamed(state, text); return r.cards.length === 1 && !r.unknown ? r.cards[0] : null; }

const list = (a) => a.map((x) => `• ${x}`).join('\n');
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const pct = (r) => `${Number((r * 100).toPrecision(3))}%`;

const NEGATED = / (not|no longer|except|excluding|exclude|excludes|without|avoid|dont|don t|never|besides|other than|bukan|jangan|kecuali|selain|tak nak|tak boleh|cannot|can t) /;
const ACTION = / (cancel|delete|remove|convert|close|transfer|edit|change|update|remind|batal|batalkan|tutup|padam|add|refund|interest|weather|cash advance|late|penalty|receipt|receipts|caps lock|usd|sgd|eur) /;
const PAST = / (did|was|were|used|guna semalam|dah guna|last|yesterday|semalam|lepas|history|recorded|bought|beli semalam) /;
const WHY = / (why|kenapa|mengapa|how come|how do|how does) /;
const MONTH_WORDS = [['jan', 'january', 'januari'], ['feb', 'february', 'februari'], ['mar', 'march', 'mac'], ['apr', 'april'], ['may', 'mei'], ['jun', 'june'], ['jul', 'july', 'julai'], ['aug', 'august', 'ogos'], ['sep', 'sept', 'september'], ['oct', 'october', 'okt', 'oktober'], ['nov', 'november'], ['dec', 'december', 'dis', 'disember']];

// Words that plainly name a kind of spend, unlike a brand or "holiday".
const GENERAL = / (petrol|fuel|minyak|groceries|grocery|barang dapur|dining|food|makan|restaurants?|shopping|online shopping|pharmacy|farmasi|e wallet|top up|reload|mobile bill|phone bill|utility bill|utilities|insurance|insurans|subscription|subscriptions|travel|grab|overseas|government) /;

// The time a question is about: { from, to, label }, or null when it names a time this cannot work out exactly.
export function timeOf(q, today) {
  const month = (m) => ({ from: `${m}-01`, to: `${m}-31`, label: fmtMonth(m), month: m });
  const day = (d) => ({ from: d, to: d, label: fmtDate(d) });
  let rest = q, found = null;
  const take = (re, v) => { if (re.test(rest)) { rest = rest.replace(re, ' '); found = found ? 'many' : v; } };
  take(/ (last month|previous month|bulan lepas|bulan lalu) /, month(addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)));
  take(/ (this month|bulan ini|bulan ni|so far this month) /, month(today.slice(0, 7)));
  take(/ (today|hari ini|hari ni) /, day(today));
  take(/ (yesterday|semalam) /, day(addDays(today, -1)));
  take(/ (this|current) (statement|cycle|statement cycle) /, { cycle: true });
  MONTH_WORDS.forEach((names, i) => {
    const w = names.join('|');
    // "may" alone is also a verb, so it needs a word such as "in" before it
    const re = i === 4 ? / (?:(?:in|for|during|bulan) may|mei) / : new RegExp(` (${w}) `);
    if (!re.test(rest)) return;
    if (new RegExp(`(\\d (${w}) | (${w}) \\d)`).test(rest)) { found = 'many'; return; } // a single day or a year
    const y = Number(today.slice(0, 4)) - (i + 1 > Number(today.slice(5, 7)) ? 1 : 0);
    rest = rest.replace(re, ' ');
    found = found ? 'many' : month(`${y}-${String(i + 1).padStart(2, '0')}`);
  });
  if (found === 'many' || / (year|years|week|weeks|weekend|weekly|minggu|tahun|since|between|average|avg|ago|past|quarter|q[1-4]|days|hari|months|monthly|statement|cycle|last|previous|until|before|after|from \d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|sabtu|ahad|isnin|selasa|rabu|khamis|jumaat|20\d\d) /.test(rest)) return null;
  return found || { ...month(today.slice(0, 7)), implied: true };
}

// A plain "which card for this" question the rules can settle without Gemini.
export function isPlainPick(question, parsed) {
  const q = ` ${norm(question)} `;
  if (!parsed.known || categoriesIn(question).length > 2) return false;
  if (NEGATED.test(q) || ACTION.test(q) || PAST.test(q) || WHY.test(q)) return false;
  if (/ (how|perk|perks|fee|fees|due|limit|cap|full|research|compare|latest|promo|promotion|record|next month|next week|how many|litre|litres|liter|liters|tank|spent|spend so far|can i|boleh ke|is it|does|do i|got|get|earn|muamalat|alliance|maybank|cimb|uob|amex|visa) /.test(q)) return false;
  return !!parsed.amount || / (which|what|mana|apa|best) /.test(q);
}

export function localFacts(state, question, today) {
  const q = ` ${norm(question)} `;
  const has = (re) => re.test(q);
  if (has(/ (research|compare|latest|news|apply|application|recommend a new|new card|best cashback card|in malaysia|promo|promotion|promotions|lounge) /)) return null;
  if (has(NEGATED) || has(ACTION)) return null;
  const parsed = parseQuestion(question, today);
  const cats = categoriesIn(question);
  const active = (state.cards || []).filter((c) => live(c) && (c.status || 'active') === 'active');
  if (!active.length) return null;
  const named = cardsNamed(state, question);
  if (named.unknown) return null;
  const card = named.cards.length === 1 ? named.cards[0] : null;
  const unsure = named.cards.length > 1 ? { kind: 'which', text: `Which card do you mean: ${named.cards.map((c) => c.name).join(', ')}? Ask again with its full name.` } : null;
  const paused = card && card.status === 'paused' ? ' (paused)' : '';
  const who = card ? card.name + paused : 'all cards';
  // treat a paused card as active when it is the one being asked about
  const st = paused ? { ...state, cards: state.cards.map((c) => (c.id === card.id ? { ...c, status: 'active' } : c)) } : state;
  const pick = (o) => (card ? o.cardId === card.id : o.status !== 'paused');
  const ov = () => overviewFor(state, today).cards.filter(pick);
  const spendWords = has(/ (spent|spend|spending|charged|earned|earn|got back|belanja|rebate|cashback|cash back|get|got|dapat) /);
  const amountWords = has(/ (how much|total|berapa|brapa) /);

  // due dates and statements
  if (!parsed.amount && !cats.length && !amountWords && has(/ (due|statement|statements|bill date|payment date|jatuh tempo) /) && !has(/ (perk|perks|fee|fees|spent|spend|charged|rebate|cashback|out|insurance|loan|last|this|did|miss|missed|pay|paid) /)) {
    if (unsure) return unsure;
    const rows = ov().map((o) => {
      const due = o.dueDateForLastStatement && o.dueDateForLastStatement >= today ? [o.dueDateForLastStatement, o.daysToDueForLastStatement] : [o.nextDueDate, o.daysToNextDue];
      return { at: due[1] == null ? 999 : due[1], text: `${o.name}: ${o.nextStatementDate ? `statement ${fmtDate(o.nextStatementDate)}` : 'statement day not set'}, ${due[0] ? `payment due ${fmtDate(due[0])} (${inDays(due[1])})` : 'due day not set'}` };
    }).sort((a, b) => a.at - b.at);
    return { kind: 'dates', text: list(rows.map((r) => r.text)) + (rows.some((r) => r.at === 999) ? '\nAdd a missing day in Cards > Edit card.' : '') };
  }
  // annual fees
  if (has(/ (annual fee|annual fees|yearly fee|yuran tahunan) /) && !has(/ (perk|perks|due|statement|statements|waive|waived|waiver|how) /)) {
    if (unsure) return unsure;
    return { kind: 'fees', text: list(ov().map((o) => `${o.name}: ${o.annualFeeRM > 0 ? `${fmtRM(o.annualFeeRM)}${o.annualFeeDate ? ` on ${fmtDate(o.annualFeeDate)}` : ''}${o.annualFeeWaiver ? `. ${o.annualFeeWaiver}` : ''}` : o.annualFeeRM === 0 ? 'no annual fee' : 'not set'}`)) };
  }
  // missed rebate
  if (has(/ (miss|missed|missing|better card|wrong card) /)) {
    if (has(/ (bill|bills|payment|payments|pay|due|deadline|fee) /) || card || unsure || cats.length) return null;
    const when = timeOf(q, today);
    if (!when || !when.month) return null;
    const m = missed(state, when.month);
    return { kind: 'missed', text: m.total < 0.01 ? `${when.label}: nothing missed. Every purchase went on the card the app would have picked, or did as well.`
      : `${when.label}: you could have earned ${fmtRM(m.total)} more${m.estimated ? ' (estimate)' : ''}.\n${list([...m.items.slice(0, 6).map((x) => `${x.txn.merchant || x.txn.category}, ${fmtRM(x.txn.amount)}: ${x.card.name}, +${fmtRM(x.gain)}`), ...(m.items.length > 6 ? [`and ${m.items.length - 6} more`] : []), ...(m.offset <= -0.01 ? [`less ${fmtRM(-m.offset)} on other purchases, as caps fill sooner`] : m.offset >= 0.01 ? [`plus ${fmtRM(m.offset)} on other purchases, from freed caps or a minimum spend reached`] : [])])}` };
  }
  // caps
  if ((has(/ (cap|caps|capped|penuh) /) || (has(/ full /) && has(/ (is|are|which) /))) && !has(/ (credit limit|card limit|full price|full amount|no cap|no caps|uncapped|highest|biggest|lowest|most|least|tank) /) && !WHY.test(q)) {
    if (unsure) return unsure;
    const want = cats.length === 1 ? cats[0] : null;
    const caps = capStatus(st, today).filter((c) => !card || c.card.id === card.id)
      .filter((c) => !want || c.total || (state.rules || []).some((r) => live(r) && c.pool === poolKey(r) && ((r.categories || ['*']).includes('*') || r.categories.includes(want))));
    if (!caps.length) return card && !want ? { kind: 'caps', text: `${who} has no caps in your rules.` } : null;
    const back = (c) => (c.noDay ? 'reset date unknown, statement day not set' : `resets ${fmtDate(addDays(c.end, 1))}`);
    const full = caps.filter((c) => c.full && !c.locked);
    const lead = has(/ (full|penuh) /) ? `${full.length ? `Full: ${full.map((c) => `${c.card.name}, ${c.label}`).join('; ')}.` : 'Nothing is full yet.'}\n` : '';
    return { kind: 'caps', text: lead + list(caps.map((c) => `${c.card.name}${c.card.id === (card || {}).id ? paused : ''}, ${c.label}: ${c.locked ? `locked, ${fmtRM(c.toGo)} more spend needed${c.noDay ? '' : ` by ${fmtDate(c.end)}`}, then up to ${fmtRM(c.cap)} ${c.unit}` : c.full ? `full, ${back(c)}` : `${fmtRM(c.used)} of ${fmtRM(c.cap)} used${c.spendLeft != null ? `, room for ${fmtRM(c.spendLeft)} more spend` : ''}, ${back(c)}`}`)) };
  }
  // how much did I spend or earn
  if (amountWords && spendWords && !parsed.amount) {
    if (has(/ (will|would|can|could|should|if|more|must|need|owe|limit|akan|boleh) /) || WHY.test(q) || cats.length > 1) return null;
    if (unsure) return unsure;
    let when = timeOf(q, today);
    if (!when) return null;
    if (when.implied && !has(/ (spent|spend|spending|did|have|earned|charged|belanja|so far) /)) return null; // could be about a future purchase
    if (when.cycle) {
      const o = card && ov()[0];
      if (!o || !o.nextStatementDate) return null;
      when = { from: o.cycleStart, to: o.nextStatementDate, label: `${fmtDate(o.cycleStart)} to ${fmtDate(o.nextStatementDate)}` };
    }
    const how = has(/ (online|on line) /) && !has(/ online shopping /) ? 'online' : has(/ (in store|in shop|in shops|in stores|di kedai) /) ? 'store' : has(/ (auto debit|autodebit) /) ? 'auto' : '';
    const rows0 = (state.txns || []).filter((t) => live(t) && t.date >= when.from && t.date <= when.to && (!card || t.cardId === card.id) && (!how || (t.channel || 'store') === how));
    const tight = (x) => norm(x).replace(/ /g, '');
    const shopKnown = (x) => (state.txns || []).some((t) => live(t) && tight(t.merchant).includes(x));
    const END = '(?= (?:on|in|with|using|this|last|today|yesterday|for|bulan|semalam|hari|so far|guna) | $)';
    const at = new RegExp(` (at|kat|dekat|di|on|from) (.+?)${END}`).exec(q);
    const word = GENERAL.exec(q);
    let rows = rows0, what = how ? ` ${{ online: 'online', store: 'in store', auto: 'by auto-debit' }[how]}` : '';
    const place = at && !(card && cardNamed(state, at[2])) && !GENERAL.test(` ${at[2]} `) && !/^(line|kedai)$/.test(at[2]) ? tight(at[2]) : '';
    if (place) {
      if (place.length < 2) return null;
      if (!shopKnown(place)) return /^(on|from)$/.test(at[1]) ? null : { kind: 'spend', text: `No saved purchase has a shop name like "${at[2]}".` };
      rows = rows0.filter((t) => tight(t.merchant).includes(place)); what += ` at "${at[2]}"`;
    } else if (word) {
      const cat = CATEGORIES.find((c) => c !== 'Other' && q.includes(` ${norm(c)} `)) || cats[0];
      if (!cat) return null;
      rows = rows0.filter((t) => t.category === cat); what += ` on ${cat.toLowerCase()}`;
    } else if (cats.length) return null; // a brand or a loose word, not a kind of spend
    else if (!card && has(/ (for|to|untuk) (?!me |all |far |now |this |last |today |yesterday |bulan |saya )\w/)) return null; // an unknown word could change the meaning
    const { byTxn } = ledger(state);
    const spend = round2(rows.reduce((n, t) => n + Number(t.amount || 0), 0));
    const earned = round2(rows.reduce((n, t) => n + ((byTxn.get(t.id) || {}).reward || 0), 0));
    return { kind: 'spend', text: `${when.label}${what}, ${who}: ${fmtRM(spend)} spent in ${rows.length} purchase${rows.length === 1 ? '' : 's'}, ${fmtRM(earned)} rebate. This counts only what you have recorded.` };
  }
  if (has(PAST) || has(WHY)) return null;
  // does this card pay on this
  if (parsed.known && cats.length <= 2 && has(/ (rebate|rebates|cashback|cash back|points|reward|rewards|earn|get|got|dapat|entitled) /)) {
    if (unsure) return unsure;
    if (card) {
      const amount = parsed.amount || 100;
      const r = recommend(st, { ...parsed });
      const own = r.find((x) => x.card.id === card.id);
      const names = own.splits.filter((s) => s.reward > 0).map((s) => (state.rules.find((x) => x.id === s.ruleId) || {}).name).filter(Boolean);
      const how = { store: 'in store', online: 'online', auto: 'by auto-debit' }[parsed.channel];
      const plain = round2(own.reward - own.unlocked);
      let text = own.unknown ? `The rate of ${who} for this is not set in your rules.`
        : plain > 0 ? `Yes. ${who} earns ${fmtRM(plain)} on ${fmtRM(amount)} of ${parsed.category.toLowerCase()} ${how}${parsed.date !== today ? ` on ${fmtDate(parsed.date, true)}` : ''}${own.estimated ? ' (estimate)' : ''}, from its rule "${names.join('" and "')}".`
          : `No. ${who} earns nothing on ${parsed.category.toLowerCase()} ${how}${parsed.date !== today ? ` on ${fmtDate(parsed.date, true)}` : ' today'}, going by your saved rules.`;
      if (own.unlocked > 0) text += ` It would also unlock ${fmtRM(own.unlocked)} on earlier purchases by reaching the minimum spend.`;
      const b = own.blocked[0];
      if (b) text += b.why === 'full' ? ` Its "${b.rule.name}" cap is full.` : ` "${b.rule.name}" needs ${fmtRM(b.toGo)} more spend first.`;
      const best = r.slice().sort((x, y) => y.reward - x.reward).find((x) => x.card.status !== 'paused' && !(paused && x.card.id === card.id));
      if (best && best.card.id !== card.id && best.reward > own.reward + 0.005) text += `\n${best.card.name} pays more: ${fmtRM(best.reward)}${best.estimated ? ' (estimate)' : ''}.`;
      return { kind: 'pays', text };
    }
  }
  // where should I spend
  if (!parsed.known && !parsed.amount && !card && !unsure && has(/ (where should i spend|which card for what|best card|which card to use|which card should i use|cheat sheet|kad mana|guna kad apa) /)) {
    if (has(/ (week|minggu|next month|always|overall|ever) /)) return null;
    const g = bestToday(state, parsed.date);
    if (!g.length) return null;
    return { kind: 'best', text: `Best card ${parsed.date === today ? 'today' : `on ${fmtDate(parsed.date, true)}`}:\n${list(g.map((x) => `${x.categories.join(', ')}: ${x.card} (${pct(x.per100 / 100)}${x.estimated ? ', estimate' : ''})`))}` };
  }
  return null;
}
