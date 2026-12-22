// Pure rebate engine. No DOM, no storage. All money maths lives here.
export const CATEGORIES = [
  'Petrol', 'Groceries', 'Dining', 'Shopping', 'Pharmacy', 'Online shopping',
  'E-wallet top-up', 'Mobile bill', 'Utility bill', 'Insurance', 'Subscription',
  'Travel', 'Grab', 'Overseas', 'Government', 'Other',
];
// Banks leave these out of a minimum spend, so they never help to reach one.
const NOT_MINIMUM = ['Government', 'Utility bill'];
export const minimumAmount = (t) => (NOT_MINIMUM.includes(t.category) ? 0 : Number(t.amount) || 0);
export const CHANNELS = ['store', 'online', 'auto'];
const EPS = 1e-6;

export const round2 = (x) => Math.round((x + 1e-9) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return { y: +m[1], m: +m[2], d: +m[3] };
}
const fmt = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function addMonths(y, m, n) {
  const t = y * 12 + (m - 1) + n;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
}
// A date typed by hand ("22/12/2026", "2026-1-5") as YYYY-MM-DD. Empty when it is not a real date.
export function cleanDate(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s), y, mo, d;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s))) [d, mo, y] = [+m[1], +m[2], +m[3] < 100 ? 2000 + +m[3] : +m[3]];
  else return '';
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo) ? fmt(y, mo, d) : '';
}
export function weekdayOf(dateStr) {
  const p = parseDate(dateStr);
  if (!p) return 1;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); // 0 Sun .. 6 Sat
}
export function addDays(dateStr, n) {
  const p = parseDate(dateStr);
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function periodOf(rule, card, date) {
  const p = parseDate(date);
  if (!p) throw new Error('bad date ' + date);
  if (rule.period !== 'statement') {
    return {
      key: `${p.y}-${pad(p.m)}`,
      start: fmt(p.y, p.m, 1),
      end: fmt(p.y, p.m, daysIn(p.y, p.m)),
    };
  }
  const sd = Math.min(31, Math.max(1, Math.round(Number(card && card.statementDay) || 1)));
  const clamp = (y, m) => Math.min(sd, daysIn(y, m));
  let endY = p.y, endM = p.m;
  if (p.d > clamp(p.y, p.m)) ({ y: endY, m: endM } = addMonths(p.y, p.m, 1));
  const end = fmt(endY, endM, clamp(endY, endM));
  const prev = addMonths(endY, endM, -1);
  const start = addDays(fmt(prev.y, prev.m, clamp(prev.y, prev.m)), 1);
  return { key: end, start, end };
}

export const poolKey = (rule) => `${rule.cardId}:${rule.capGroup || rule.id}`;
// Overall reward cap shared by several rules on one card (for example one total rebate, with a smaller limit per category).
export const totalPoolKey = (rule) => (rule.totalGroup ? `${rule.cardId}:T:${rule.totalGroup}` : null);
const totalCapOf = (rules, rule) => {
  const caps = rules.filter((r) => r.totalGroup === rule.totalGroup && typeof r.totalCap === 'number' && isFinite(r.totalCap)).map((r) => r.totalCap);
  return caps.length ? Math.max(...caps) : null;
};
const live = (r) => r && !r.deleted;

function indexState(state) {
  const cards = new Map();
  for (const c of state.cards || []) if (live(c)) cards.set(c.id, c);
  const rulesByCard = new Map();
  for (const r of state.rules || []) {
    if (!live(r) || !cards.has(r.cardId)) continue;
    if (!rulesByCard.has(r.cardId)) rulesByCard.set(r.cardId, []);
    rulesByCard.get(r.cardId).push(r);
  }
  const adjusts = new Map();
  for (const a of state.adjusts || []) if (live(a)) adjusts.set(a.id, a);
  return { cards, rulesByCard, adjusts };
}

const hasRate = (r) => typeof r.rate === 'number' && isFinite(r.rate);

export function ruleMatches(rule, p) {
  const cats = rule.categories || ['*'];
  if (!cats.includes('*') && !cats.includes(p.category)) return false;
  const chs = rule.channels || ['*'];
  if (!chs.includes('*') && !chs.includes(p.channel || 'store')) return false;
  const wd = weekdayOf(p.date);
  const weekend = wd === 0 || wd === 6;
  if (rule.days === 'weekend' && !weekend) return false;
  if (rule.days === 'weekday' && weekend) return false;
  return true;
}

function sortedMatches(rules, purchase) {
  return rules
    .filter((r) => ruleMatches(r, purchase))
    .sort((a, b) => {
      const ra = hasRate(a) ? a.rate : -Infinity;
      const rb = hasRate(b) ? b.rate : -Infinity;
      return rb - ra;
    });
}

function cardPeriodSpend(state, card, rule, purchase, idx) {
  const target = periodOf(rule, card, purchase.date).key;
  let total = 0;
  for (const t of state.txns || []) {
    if (!live(t) || t.cardId !== card.id || !parseDate(t.date)) continue;
    if (periodOf(rule, card, t.date).key === target) total += minimumAmount(t);
  }
  return total;
}

// allocate one purchase against pools. Does not mutate pools.
export function allocate(state, pools, card, purchase, opts = {}) {
  const idx = opts.idx || indexState(state);
  const rules = idx.rulesByCard.get(card.id) || [];
  const matches = sortedMatches(rules, purchase);
  const local = new Map(); // overlay of spend/reward added inside this purchase
  let remaining = Number(purchase.amount) || 0;
  const splits = [];
  const blocked = [];
  let reward = 0;
  let estimated = false;
  let unknown = false;

  for (const rule of matches) {
    if (remaining <= EPS) break;
    const period = periodOf(rule, card, purchase.date);
    if (rule.minSpend != null) {
      const total = opts.periodTotals
        ? opts.periodTotals(rule, period)
        : cardPeriodSpend(state, card, rule, purchase, idx) + (opts.addSelf === false ? 0 : minimumAmount(purchase));
      if (total + EPS < rule.minSpend) {
        blocked.push({ rule, why: 'minSpend', toGo: round2(rule.minSpend - total) });
        continue;
      }
    }
    const pk = `${poolKey(rule)}|${period.key}`;
    const base = pools.get(pk) || { spend: 0, reward: 0 };
    const ov = local.get(pk) || { spend: 0, reward: 0 };
    const adj = idx.adjusts.get(pk);
    let spend = base.spend + ov.spend;
    let rew = base.reward + ov.reward;
    if (adj && !adj.full) {
      if (rule.capReward != null) rew += Number(adj.used) || 0;
      else spend += Number(adj.used) || 0;
    }
    let room = Infinity;
    if (adj && adj.full && (rule.capReward != null || rule.capSpend != null)) room = 0;
    if (rule.capSpend != null) room = Math.min(room, rule.capSpend - spend);
    if (rule.capReward != null && hasRate(rule) && rule.rate > 0) {
      room = Math.min(room, (rule.capReward - rew) / rule.rate);
    } else if (rule.capReward != null && rule.capReward - rew <= EPS) {
      room = 0;
    }
    let tk = null;
    const tcap = rule.totalGroup ? totalCapOf(rules, rule) : null;
    if (tcap != null) {
      tk = `${totalPoolKey(rule)}|${period.key}`;
      const tb = pools.get(tk) || { spend: 0, reward: 0 };
      const tov = local.get(tk) || { spend: 0, reward: 0 };
      const tadj = idx.adjusts.get(tk);
      let trew = tb.reward + tov.reward;
      if (tadj && !tadj.full) trew += Number(tadj.used) || 0;
      if (tadj && tadj.full) room = 0;
      else if (hasRate(rule) && rule.rate > 0) room = Math.min(room, (tcap - trew) / rule.rate);
      else if (tcap - trew <= EPS) room = 0;
    }
    if (room < EPS) {
      blocked.push({ rule, why: 'full', toGo: 0 });
      continue;
    }
    const take = Math.min(remaining, room);
    const earn = hasRate(rule) ? take * rule.rate : 0;
    if (!hasRate(rule)) unknown = true;
    if (rule.estimated && earn > 0) estimated = true;
    splits.push({ ruleId: rule.id, poolId: pk, totalPoolId: tk, spend: take, reward: earn });
    local.set(pk, { spend: ov.spend + take, reward: ov.reward + earn });
    if (tk) {
      const tov2 = local.get(tk) || { spend: 0, reward: 0 };
      local.set(tk, { spend: tov2.spend + take, reward: tov2.reward + earn });
    }
    reward += earn;
    remaining -= take;
  }
  return { reward, estimated, unknown, splits, blocked };
}

const cmpTxn = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function ledger(state) {
  const idx = indexState(state);
  const byTxn = new Map();
  const pools = new Map();
  const txns = (state.txns || []).filter((t) => live(t) && parseDate(t.date)).sort(cmpTxn); // a purchase without a date earns nothing until it has one
  // card spend per rule-period, over the whole period (for minSpend)
  const totals = new Map();
  for (const t of txns) {
    const card = idx.cards.get(t.cardId);
    if (!card) continue;
    for (const rule of idx.rulesByCard.get(card.id) || []) {
      if (rule.minSpend == null) continue;
      const k = `${rule.id}|${periodOf(rule, card, t.date).key}`;
      totals.set(k, (totals.get(k) || 0) + minimumAmount(t));
    }
  }
  for (const t of txns) {
    const card = idx.cards.get(t.cardId);
    if (!card) {
      byTxn.set(t.id, { reward: 0, estimated: false, unknown: false, splits: [] });
      continue;
    }
    const res = allocate(state, pools, card, t, {
      idx,
      periodTotals: (rule, period) => totals.get(`${rule.id}|${period.key}`) || 0,
    });
    for (const s of res.splits) {
      const p = pools.get(s.poolId) || { spend: 0, reward: 0 };
      p.spend += s.spend;
      p.reward += s.reward;
      pools.set(s.poolId, p);
      if (s.totalPoolId) {
        const tp = pools.get(s.totalPoolId) || { spend: 0, reward: 0 };
        tp.spend += s.spend;
        tp.reward += s.reward;
        pools.set(s.totalPoolId, tp);
      }
    }
    byTxn.set(t.id, {
      reward: res.reward, estimated: res.estimated, unknown: res.unknown,
      splits: res.splits.map((s) => ({ ruleId: s.ruleId, spend: s.spend, reward: s.reward })),
    });
  }
  return { byTxn, pools };
}

const isActive = (c) => live(c) && (c.status || 'active') === 'active';

// How far a card is from the minimum spend of a rule, in the period that holds `date`.
function minSpendState(state, card, rule, date, idx) {
  if (!(rule.minSpend > 0)) return { locked: false };
  const spent = cardPeriodSpend(state, card, rule, { date }, idx);
  const toGo = round2(Math.max(0, rule.minSpend - spent));
  return { locked: toGo > 0, minSpend: rule.minSpend, spent: round2(spent), toGo };
}

export function capStatus(state, date) {
  const idx = indexState(state);
  const { pools } = ledger(state);
  const out = [];
  const seen = new Set();
  for (const card of idx.cards.values()) {
    if (!isActive(card)) continue;
    for (const rule of idx.rulesByCard.get(card.id) || []) {
      if (rule.capReward == null && rule.capSpend == null) continue;
      const pk0 = poolKey(rule);
      if (seen.has(pk0)) continue;
      seen.add(pk0);
      const group = (idx.rulesByCard.get(card.id) || []).filter((r) => poolKey(r) === pk0);
      const period = periodOf(rule, card, date);
      const pk = `${pk0}|${period.key}`;
      const base = pools.get(pk) || { spend: 0, reward: 0 };
      const adj = idx.adjusts.get(pk);
      const unit = rule.capReward != null ? 'reward' : 'spend';
      let used = unit === 'reward' ? base.reward : base.spend;
      if (adj && !adj.full) used += Number(adj.used) || 0;
      const cap = unit === 'reward' ? rule.capReward : rule.capSpend;
      let full = !!(adj && adj.full) || used >= cap - EPS;
      if (unit === 'reward' && rule.capSpend != null && base.spend >= rule.capSpend - EPS) full = true;
      const best = group.filter(hasRate).sort((a, b) => b.rate - a.rate)[0];
      let spendLeft;
      if (full) spendLeft = 0;
      else if (unit === 'spend') spendLeft = cap - used;
      else spendLeft = best && best.rate > 0 ? (cap - used) / best.rate : null;
      out.push({
        card, pool: pk0,
        label: group.length > 1 ? group.map((r) => r.name).join(' + ') : rule.name,
        unit, used: round2(used), cap, pct: cap > 0 ? Math.min(1, used / cap) : 0,
        full, estimated: group.some((r) => r.estimated),
        spendLeft: spendLeft == null ? null : round2(Math.max(0, spendLeft)),
        totalPool: totalPoolKey(rule), topRate: best ? best.rate : 0,
        ...minSpendState(state, card, rule, date, idx),
        start: period.start, end: period.end, noDay: rule.period === 'statement' && !(Number(card.statementDay) > 0), unknown: group.every((r) => !hasRate(r)),
      });
    }
    const cardRules = idx.rulesByCard.get(card.id) || [];
    const doneTotals = new Set();
    for (const rule of cardRules) {
      if (!rule.totalGroup || doneTotals.has(rule.totalGroup)) continue;
      doneTotals.add(rule.totalGroup);
      const cap = totalCapOf(cardRules, rule);
      if (cap == null) continue;
      const group = cardRules.filter((r) => r.totalGroup === rule.totalGroup);
      const period = periodOf(rule, card, date);
      const pk = `${totalPoolKey(rule)}|${period.key}`;
      const base = pools.get(pk) || { spend: 0, reward: 0 };
      const adj = idx.adjusts.get(pk);
      let used = base.reward;
      if (adj && !adj.full) used += Number(adj.used) || 0;
      const full = !!(adj && adj.full) || used >= cap - EPS;
      const best = group.filter(hasRate).sort((a, b) => b.rate - a.rate)[0];
      out.push({
        card, pool: totalPoolKey(rule), total: true,
        label: `${rule.totalGroup} · all categories`,
        unit: 'reward', used: round2(used), cap, pct: cap > 0 ? Math.min(1, used / cap) : 0,
        full, estimated: group.some((r) => r.estimated),
        spendLeft: full ? 0 : best && best.rate > 0 ? round2(Math.max(0, (cap - used) / best.rate)) : null,
        ...minSpendState(state, card, rule, date, idx),
        start: period.start, end: period.end, noDay: rule.period === 'statement' && !(Number(card.statementDay) > 0), unknown: group.every((r) => !hasRate(r)),
      });
      // a category can never earn more than what is left of the overall cap
      for (const c of out) {
        if (c.card.id !== card.id || c.totalPool !== totalPoolKey(rule)) continue;
        const left = Math.max(0, cap - used);
        if (full) { c.full = true; c.spendLeft = 0; }
        else if (c.spendLeft != null && c.topRate > 0) c.spendLeft = round2(Math.min(c.spendLeft, left / c.topRate));
      }
    }
  }
  return out;
}

// What one more purchase changes in this card's total reward.
function unlockGain(state, card, purchase) {
  const from = addDays(purchase.date, -62), to = addDays(purchase.date, 62); // no cap period is longer than this
  const one = { cards: [card], rules: state.rules, adjusts: state.adjusts, txns: (state.txns || []).filter((t) => live(t) && t.cardId === card.id && t.date >= from && t.date <= to) };
  const sum = (s) => { let n = 0; for (const v of ledger(s).byTxn.values()) n += v.reward; return n; };
  return sum({ ...one, txns: [...one.txns, { ...purchase, id: '\uffff', cardId: card.id }] }) - sum(one);
}

// Without an amount the answer is a rate per RM100, so a one-off minimum-spend unlock is left out of it.
export function recommend(state, { amount, category, channel, date }) {
  const real = Number(amount) > 0;
  // a cap period is at most 31 days, so nothing further away can change the answer
  const lo = addDays(date, -31), hi = addDays(date, 31);
  state = { ...state, txns: (state.txns || []).filter((t) => t.date >= lo && t.date <= hi) };
  const idx = indexState(state);
  const { pools } = ledger(state);
  const amt = Number(amount) > 0 ? Number(amount) : 100;
  const purchase = { amount: amt, category: category || 'Other', channel: channel || 'store', date };
  const out = [];
  for (const card of idx.cards.values()) {
    if (!isActive(card)) continue;
    const r = allocate(state, pools, card, purchase, { idx, addSelf: real }); // without an amount, a minimum counts only what is already spent
    // Reaching a minimum spend also pays on what was already bought this period. Count that gain for this purchase.
    let unlocked = 0;
    if (real) {
      const min = (idx.rulesByCard.get(card.id) || []).some((x) => x.minSpend > 0);
      const later = (state.txns || []).some((t) => live(t) && t.cardId === card.id && t.date > date);
      if (min || later) {
        const gain = Math.max(0, unlockGain(state, card, purchase)); // the exact change, also for a back-dated purchase
        if (min && gain - r.reward >= 0.005) unlocked = gain - r.reward;
        r.reward = gain;
      }
    }
    out.push({
      card, unlocked: round2(unlocked), reward: round2(r.reward), raw: r.reward, estimated: r.estimated, unknown: r.unknown,
      splits: r.splits, blocked: r.blocked,
    });
  }
  const maxRaw = Math.max(0, ...out.map((r) => r.raw));
  for (const r of out) {
    r.usedFirst = null;
    const rules = idx.rulesByCard.get(r.card.id) || [];
    const uf = r.splits.filter((sp) => {
      const rule = rules.find((x) => x.id === sp.ruleId);
      return rule && rule.useFirst && sp.spend > EPS && sp.reward > EPS;
    });
    if (!uf.length) continue;
    if (out.some((x) => x !== r && x.unlocked > 0 && x.raw > r.raw)) continue; // a bigger one-off gain wins
    const partial = uf.reduce((n, sp) => n + sp.spend, 0) < amt - EPS;
    if (partial && r.raw < maxRaw / 2) continue;
    r.usedFirst = rules.find((x) => x.id === uf[0].ruleId);
  }
  out.sort((a, b) =>
    ((b.usedFirst ? 1 : 0) - (a.usedFirst ? 1 : 0)) ||
    (Math.abs(b.raw - a.raw) > 1e-9 ? b.raw - a.raw : 0) ||
    (a.estimated === b.estimated ? 0 : a.estimated ? 1 : -1) ||
    String(a.card.name).localeCompare(String(b.card.name)));
  return out.map(({ raw, ...rest }) => rest);
}

export function usedFirstReason(rule) {
  if (!rule) return '';
  return rule.days === 'weekend' ? 'Used first: this cap only fills on weekends' : 'Used first: your setting';
}

export function summary(state, month) {
  const { byTxn } = ledger(state);
  const idx = indexState(state);
  let spend = 0, reward = 0;
  const byCard = {}, byCategory = {};
  for (const t of state.txns || []) {
    if (!live(t) || !String(t.date).startsWith(month)) continue;
    const amt = Number(t.amount) || 0;
    const rw = (byTxn.get(t.id) || { reward: 0 }).reward;
    spend += amt; reward += rw;
    const bc = (byCard[t.cardId] = byCard[t.cardId] || { spend: 0, reward: 0 });
    bc.spend += amt; bc.reward += rw;
    const cat = t.category || 'Other';
    const cc = (byCategory[cat] = byCategory[cat] || { spend: 0, reward: 0 });
    cc.spend += amt; cc.reward += rw;
  }
  const rnd = (o) => { for (const k of Object.keys(o)) { o[k].spend = round2(o[k].spend); o[k].reward = round2(o[k].reward); } return o; };
  void idx;
  return { spend: round2(spend), reward: round2(reward), byCard: rnd(byCard), byCategory: rnd(byCategory) };
}

export function fmtRM(n) {
  const v = Number(n) || 0;
  const s = Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? '-RM' : 'RM') + s;
}
