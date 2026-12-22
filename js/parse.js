// Receipt and question parsing. Pure functions, no DOM.
import { addDays, weekdayOf } from './engine.js';

const pad = (n) => String(n).padStart(2, '0');
const MASKS = '*xX#•·¥«+●✱';

// ---------- helpers ----------
export function maskDigits(text) {
  return String(text || '').replace(/\d(?:[ -]?\d){11,}/g, (run) => {
    const total = run.replace(/\D/g, '').length;
    let i = 0;
    return run.replace(/\d/g, (d) => (++i <= total - 4 ? '*' : d));
  });
}

// Fix O/0 and l/1 slips inside tokens that are mostly digits.
export function deslip(text) {
  return String(text || '').replace(/(?<![A-Za-z])[0-9OolI][0-9OolI/.\-:,]*[0-9OolI](?![A-Za-z])/g, (tok) => {
    const real = (tok.match(/\d/g) || []).length;
    if (real < 2) return tok;
    return tok.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
  });
}

function validDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const MONTHS = { jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogo: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12 };
const monthOf = (w) => MONTHS[String(w).slice(0, 3).toLowerCase()] || 0;
// a two-digit year, or a four-digit one whose leading 2 was misread as 0 ("0026" is 2026)
const yr = (s) => (s.length === 2 ? 2000 + +s : /^00\d\d$/.test(s) ? 2000 + +s.slice(2) : +s);

function daysBetween(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

function findDates(text) {
  const out = [];
  const push = (index, y, m, d) => { if (validDate(y, m, d)) out.push({ index, date: iso(y, m, d) }); };
  let m;
  const iso1 = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g;
  while ((m = iso1.exec(text))) push(m.index, +m[1], +m[2], +m[3]);
  const dmy = /(?<![\d.])(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})(?![\d])/g;
  while ((m = dmy.exec(text))) {
    const y = yr(m[3]);
    if (validDate(y, +m[2], +m[1])) push(m.index, y, +m[2], +m[1]);
    else if (validDate(y, +m[1], +m[2])) push(m.index, y, +m[1], +m[2]);
  }
  const dMy = /(?<!\d)(\d{1,2})\s*[-\s]\s*([A-Za-z]{3,9})\.?[\s,\-]*(\d{4}|\d{2})(?!\d)/g;
  while ((m = dMy.exec(text))) { const mo = monthOf(m[2]); if (mo) push(m.index, yr(m[3]), mo, +m[1]); }
  const Mdy = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)/g;
  while ((m = Mdy.exec(text))) { const mo = monthOf(m[1]); if (mo) push(m.index, +m[3], mo, +m[2]); }
  return out.sort((a, b) => a.index - b.index);
}

// ---------- amounts ----------
const NUM = '[0-9OolI][0-9OolI,]*';
function findMoney(line) {
  const out = [];
  const re = new RegExp(`(?<![\\w.])(?:(RM|MYR)\\s*)?(${NUM})\\s?\\.\\s?([0-9OolI]{2})(?![0-9OolI])(?!\\.\\d)`, 'gi');
  let m;
  while ((m = re.exec(line))) {
    const intPart = m[2];
    if (!/\d/.test(intPart) && !m[1]) continue;
    const toNum = (s) => s.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
    const val = parseFloat(toNum(intPart).replace(/,/g, '') + '.' + toNum(m[3]));
    if (isFinite(val)) out.push({ value: val, index: m.index, end: m.index + m[0].length, cur: !!m[1] });
  }
  const re2 = /\b(?:RM|MYR)\s?(\d{1,3}(?:,\d{3})+|\d{1,6})(?![\d.,]\d)(?!\.\d)/gi;
  while ((m = re2.exec(line))) {
    if (out.some((o) => m.index >= o.index && m.index < o.end)) continue;
    out.push({ value: parseFloat(m[1].replace(/,/g, '')), index: m.index, end: m.index + m[0].length, cur: true });
  }
  return out.sort((a, b) => a.index - b.index);
}

const SKIP = /\b(SUB\s*-?\s*TOTAL|TAX|SST|GST|CHANGE|CHG|TENDER(?:ED)?|CASH|ROUND(?:ING)?|ROUNDING|DISCOUNT|DISC|SAVING|SAVINGS|QTY|SERVICE\s*CHARGE|SHIPPING|MERCHANDISE|VOLUME|PRICE|UNIT)\b/i;
const TIER1 = /(GRAND\s*TOTAL|NET\s*TOTAL|TOTAL\s*SALE|ORDER\s*TOTAL|TOTAL\s*PAYABLE|TOTAL\s*DUE|AMOUNT\s*DUE|AMOUNT\s*PAYABLE|TOTAL\s*PAYMENT|TOTAL\s*AMOUNT)/i;
// TOTAL as OCR often prints it: ToraL, T0TAL, TOTA1
const TIER2 = /\bT[O0Q][TRI7F]A[L1I]\b|\bJUMLAH\b/i;
const TIER3 = /\b(AMOUNT|AMT|SALE|BAYARAN)\b/i;
const SPENT = /\b(spent|purchase|transaction|txn|trx|charged|debited|paid|payment of|used for|dibelanjakan)\b/i;
const BAL = /(bal|balance|available|avail|limit|points|earn|reward|baki)\W*$/i;

function stripIncl(line) {
  return line.replace(/\(?\s*incl(?:usive|\.)?\s*(?:of\s*)?(?:sst|gst|tax|service[^)]*)\s*\)?/gi, ' ');
}

export function findAmount(rawText) {
  const text = deslip(rawText);
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const tiers = [TIER1, TIER2, TIER3];
  for (let t = 0; t < tiers.length; t++) {
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const line = stripIncl(lines[i]);
      if (!line || !tiers[t].test(line)) continue;
      if (t > 0 && SKIP.test(line)) continue;
      if (t === 0 && /SUB\s*-?\s*TOTAL/i.test(line)) continue;
      if (/\b(time|masa)\b/i.test(line) && !/total|amount/i.test(line)) continue;
      let money = findMoney(line);
      if (!money.length) {
        for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
          if (!lines[j]) continue;
          const mj = findMoney(lines[j]);
          if (mj.length && lines[j].replace(/(RM|MYR|[\d,.\s])/gi, '').length < 3) money = mj;
          break;
        }
      }
      if (money.length) hits.push(money[money.length - 1].value);
    }
    if (hits.length) return { amount: hits[hits.length - 1], conf: 'high' };
  }
  // sentence style: "RM85.50 spent at ..."
  const flat = lines.join(' ');
  const monies = findMoney(flat).filter((m) => !BAL.test(flat.slice(Math.max(0, m.index - 22), m.index)));
  if (SPENT.test(flat)) {
    const k = SPENT.exec(flat);
    let best = null;
    for (const m of monies) {
      const dist = Math.min(Math.abs(m.index - k.index), Math.abs(m.end - k.index));
      if (dist <= 40 && (!best || dist < best.dist)) best = { v: m.value, dist };
    }
    if (best) return { amount: best.v, conf: 'high' };
  }
  const all = [];
  for (const line of lines) {
    if (SKIP.test(line) || /\b(time|masa)\b/i.test(line)) continue;
    for (const m of findMoney(line)) {
      if (BAL.test(line.slice(Math.max(0, m.index - 22), m.index))) continue;
      all.push(m.value);
    }
  }
  if (all.length) return { amount: Math.max(...all), conf: 'low' };
  return { amount: null, conf: 'none' };
}

// ---------- card digits ----------
function luhn(d) {
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = +d[i];
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}
const REFLINE = /\b(MID|TID|APPR|APPROVAL|BATCH|TRACE|TRC|REF|RRN|STAN|TEL|PHONE|FAX|INV|INVOICE|RECEIPT|ORDER|AUTH)\b/i;

export function findLast4s(rawText) {
  const text = deslip(rawText);
  const found = [];
  const lines = text.split(/\r?\n/);
  const maskRe = new RegExp(`(?<![A-Za-z])[\\d${MASKS.replace(/[\\\]^-]/g, '\\$&')}][\\d${MASKS}\\s\\-]{8,}?(\\d{4})(?!\\d)`, 'g');
  const shortMask = new RegExp(`(?<![A-Za-z])[${MASKS}]{3,}[\\s\\-]*(\\d{4})(?!\\d)`, 'g');
  const ending = /\b(?:ending|ends|ended|akhir|last\s*4(?:\s*digits)?)\s*(?:in|with|no\.?|:|-)?\s*(\d{4})(?!\d)/gi;
  const isMask = (c) => MASKS.includes(c);
  for (const line of lines) {
    let m;
    maskRe.lastIndex = 0;
    while ((m = maskRe.exec(line))) {
      const masks = [...m[0]].filter(isMask).length;
      if (masks >= 3) found.push({ last4: m[1], at: m.index });
    }
    shortMask.lastIndex = 0;
    while ((m = shortMask.exec(line))) found.push({ last4: m[1], at: m.index });
    ending.lastIndex = 0;
    while ((m = ending.exec(line))) found.push({ last4: m[1], at: m.index });
    // masks that OCR turned into letters, e.g. "CARD NO: ¥** kkk sok 1111": label, no digits, then 4 digits at the end
    const fuzzy = /\b(?:card(?:\s*no\.?)?|kad|visa|master\s?card|amex)\b[^\d\n]{0,60}?(?<!\d)(\d{4})\s*$/i.exec(line);
    if (fuzzy && !/^(19|20)\d\d$/.test(fuzzy[1])) found.push({ last4: fuzzy[1], at: fuzzy.index });
    // masks read as letters, no label: three groups of mask-like characters then four digits, e.g. "EEE EEEE EERE 1111"
    const shaped = /(?<![A-Za-z0-9])(?:[*xXkKEeRrsSoO#•·¥«+●✱%<>-]{3,5}\s+){2,3}(\d{4})(?:\s+\S{1,4}){0,2}\s*$/.exec(line);
    if (shaped && !/^(19|20)\d\d$/.test(shaped[1])) found.push({ last4: shaped[1], at: shaped.index });
    if (!REFLINE.test(line) || /\bcard\b/i.test(line)) {
      const pan = /(?<!\d)([2-6](?:[ -]?\d){12,18})(?!\d)/g;
      while ((m = pan.exec(line))) {
        const d = m[1].replace(/\D/g, '');
        if (d.length >= 13 && d.length <= 19 && luhn(d)) found.push({ last4: d.slice(-4), at: m.index });
      }
    }
  }
  const seen = new Set();
  return found.filter((f) => (seen.has(f.last4) ? false : seen.add(f.last4))).map((f) => f.last4);
}


// ---------- banks and card networks ----------
// Alias groups: any name in a group is the same bank. The terminal's bank (acquirer) is printed at the top of a slip.
const BANK_GROUPS = [
  ['united overseas bank', 'uob'], ['maybank', 'mbb', 'malayan banking'], ['cimb'], ['public bank', 'pbb'], ['rhb'],
  ['hong leong', 'hlb'], ['ambank', 'am bank'], ['ghl'], ['affin'], ['alliance'], ['ocbc'], ['hsbc'], ['bank islam', 'bimb'],
  ['bank muamalat', 'muamalat'], ['standard chartered', 'scb'], ['citibank', 'citi'], ['bank rakyat'], ['bsn', 'bank simpanan'], ['agrobank'], ['kuwait finance'],
];
const NETWORKS = [['amex', /\b(?:amex|american\s*express)\b/i], ['visa', /\bvisa\b/i], ['mastercard', /\b(?:master\s*card|mastercard)\b/i], ['unionpay', /\b(?:union\s*pay|unionpay)\b/i]];
const aliasRe = (a) => new RegExp(`(^|[^a-z0-9])${a.replace(/ /g, '\\s*')}([^a-z0-9]|$)`, 'i');
const BANK_RES = BANK_GROUPS.map((g) => g.map(aliasRe));
const bankGroupsIn = (text) => BANK_RES.map((res, i) => (res.some((re) => re.test(text)) ? i : -1)).filter((i) => i >= 0);
const networksIn = (text) => NETWORKS.filter(([, re]) => re.test(text)).map(([n]) => n);
const FILLER = /\b(bank|berhad|bhd|malaysia|islam|plc|\(m\)|sdn|ltd|\(\d+-?[a-z]?\))\b/gi;
// a line that names only a bank (like "UNITED OVERSEAS BANK") is the terminal's bank, not the shop
export function isBankLine(line) {
  const l = String(line || '');
  if (!bankGroupsIn(l).length) return false;
  let rest = l.toLowerCase();
  for (const res of BANK_GROUPS.flat()) rest = rest.replace(new RegExp(res.replace(/ /g, '\\s*'), 'g'), ' ');
  rest = rest.replace(FILLER, ' ').replace(/[^a-z]+/g, ' ').trim();
  return rest.length < 4;
}

const wordIn = (text, w) => new RegExp(`(^|[^a-z0-9])${w}([^a-z0-9]|$)`, 'i').test(text);
const cardWords = (c) => `${c.name || ''} ${c.bank || ''}`.toLowerCase();

// A brand line such as "MAYBANK AMEX": bank and network on one line. Returns the ids of non-archived cards it fits.
export function brandCards(text, cards) {
  const ids = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const banks = bankGroupsIn(line), nets = networksIn(line);
    if (!banks.length || !nets.length) continue;
    for (const c of cards) {
      const w = cardWords(c);
      const bankOk = banks.some((i) => BANK_GROUPS[i].some((a) => wordIn(w, a.replace(/ /g, '\\s*'))));
      const netOk = nets.some((n) => (n === 'amex' ? /\bamex\b|american\s*express/.test(w) : n === 'mastercard' ? /master\s*card|mastercard/.test(w) : n === 'unionpay' ? /union\s*pay/.test(w) : /\bvisa\b/.test(w)));
      if (bankOk && netOk) ids.add(c.id);
    }
  }
  return [...ids];
}

// Digits seen at the end of a masked number when fewer than four could be read ("***9 876" gives 9876;
// rubbish then "451" gives the suffix 451). Only meant to be matched against saved cards.
export function findSuffixes(rawText) {
  const text = deslip(rawText);
  const lines = text.split(/\r?\n/);
  const full = [], suffix = [];
  const maskSet = new Set(MASKS);
  const isBrandish = (l) => bankGroupsIn(l).length > 0 || /\b(SALE|CARD\s*NO|VISA|AMEX|MASTER)\b/i.test(l);
  let near = -99;
  lines.forEach((line, i) => {
    if (isBrandish(line)) near = i;
    // masks with a gap before the digits
    const gap = new RegExp(`[${MASKS.replace(/[\\\]^-]/g, '\\$&')}]{2,}[\\s\\-]*(\\d)\\s+(\\d{3})(?!\\d)`).exec(line);
    if (gap) { full.push(gap[1] + gap[2]); return; }
    if (REFLINE.test(line) && !/\bcard\b/i.test(line)) return;
    if (/[.:/]\d|\d[.:/]/.test(line)) return; // amounts, dates, times
    if (i - near > 5) return; // the number sits just under the brand line
    const m = /(?<![\d.,:/-])(\d{3})(?![\d.,:/-])(?=((?:\s+\S{1,4}){0,3})\s*$)/.exec(line);
    if (!m) return;
    const before = line.slice(0, m.index);
    const words = before.match(/[A-Za-z]{5,}/g) || [];
    const symbols = [...before].filter((c) => maskSet.has(c) || /[^A-Za-z0-9\s]/.test(c) || /[lI|L]/.test(c)).length;
    if (words.length || (before.replace(/\s/g, '').length > 0 && symbols < 2)) return;
    if (/\b(rm|myr)\s*$/i.test(before)) return;
    suffix.push(m[1]);
  });
  return { full, suffix };
}

// What one reading says about the card.
export function cardEvidence(text, cards) {
  const open = cards.filter((c) => !c.deleted && c.status !== 'archived');
  const digits = findLast4s(text);
  const sf = findSuffixes(text);
  for (const d of sf.full) if (!digits.includes(d)) digits.push(d);
  const endIds = new Map(); // suffix -> card ids
  for (const sx of sf.suffix) {
    const ids = open.filter((c) => (c.last4 || []).some((l) => l.endsWith(sx)));
    endIds.set(sx, ids);
  }
  return { digits, suffix: sf.suffix, endIds, brand: brandCards(text, open) };
}

// Decides the card from one or more readings. Full digits that match a saved card win. Otherwise the ending of the
// number (a) and the brand line (b) are matched against saved cards: both agreeing is high, one alone is low,
// disagreement gives no card.
export function decideCard(evs, cards) {
  const live = cards.filter((c) => !c.deleted);
  const open = live.filter((c) => c.status !== 'archived');
  const digits = [];
  for (const e of evs) for (const d of e.digits) if (!digits.includes(d)) digits.push(d);
  const matched = [];
  for (const l4 of digits) { const hit = live.filter((c) => (c.last4 || []).includes(l4)); if (hit.length) matched.push({ l4, hit }); }
  const out = { last4: '', cardId: '', conf: 'none', note: '' };
  if (matched.length) {
    const ids = new Set(matched.map((m) => m.hit.length === 1 ? m.hit[0].id : '?'));
    if (matched.length > 1 && ids.size > 1) { out.last4 = matched[0].l4; return out; } // two different saved cards read: let the user choose
    out.last4 = matched[0].l4;
    if (matched[0].hit.length === 1) {
      const card = matched[0].hit[0], l4 = matched[0].l4;
      out.cardId = card.id; out.conf = 'high';
      // Another saved card ends in almost the same number: one misread digit would swap them. Ask unless the
      // number was read twice, or the receipt's brand line points to this card and not to the other one.
      const twin = open.filter((c) => c.id !== card.id && (c.last4 || []).some((x) => x.length === l4.length && [...x].filter((ch, i) => ch !== l4[i]).length === 1));
      if (twin.length) {
        const reads = evs.filter((e) => e.digits.includes(l4)).length;
        const brands = new Set(evs.flatMap((e) => e.brand));
        const brandOk = brands.has(card.id) && !twin.some((c) => brands.has(c.id));
        if (reads < 2 && !brandOk) { out.conf = 'low'; out.note = 'twin'; }
      }
    }
    return out;
  }
  if (digits.length) return out; // a full number was read and no saved card has it: an unknown card, do not guess
  const aSets = [], bSets = [];
  for (const e of evs) {
    const ids = new Set();
    for (const list of e.endIds.values()) for (const c of list) ids.add(c.id);
    if (ids.size) aSets.push(ids);
    if (e.brand.length) bSets.push(new Set(e.brand));
  }
  const uniq = (sets) => { const all = new Set(); sets.forEach((s) => s.forEach((x) => all.add(x))); return all; };
  const aAll = uniq(aSets), bAll = uniq(bSets);
  const a = aAll.size === 1 ? [...aAll][0] : null;
  const b = bAll.size === 1 ? [...bAll][0] : null;
  const aSeen = aAll.size > 0, bSeen = bAll.size > 0;
  if (aSeen && aAll.size > 1 && !bSeen) return out; // ending fits several cards: no guess
  if (a && b) { if (a === b) { out.cardId = a; out.conf = 'high'; } else out.conf = 'none'; }
  else if (a && !bSeen) { out.cardId = a; out.conf = 'low'; }
  else if (b && !aSeen) { out.cardId = b; out.conf = 'low'; }
  else if (a && bSeen && !b) { out.cardId = a; out.conf = 'low'; } // brand fits several cards, ending fits one
  else if (b && aSeen && !a) { out.cardId = b; out.conf = 'low'; }
  if (out.cardId && (a === out.cardId)) {
    const card = open.find((c) => c.id === out.cardId);
    const ends = [...new Set(evs.flatMap((e) => e.suffix))];
    const l4 = card && (card.last4 || []).find((l) => ends.some((x) => l.endsWith(x)));
    if (l4) out.last4 = l4; // from the matched card, never invented
  }
  return out;
}

// ---------- matching a shop you already saved ----------
const compact = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// Looks the same after the usual print and OCR slips: 0/o, 1/l/i, 5/s, 8/b, rn/m. Case and symbols such as "@" are gone already.
const loose = (s) => compact(s).replace(/rn/g, 'm').replace(/[0]/g, 'o').replace(/[1i]/g, 'l').replace(/5/g, 's').replace(/8/g, 'b');
const STOP = new Set(['at', 'the', 'of', 'and', 'sdn', 'bhd', 'berhad', 'cafe', 'restaurant', 'restoran', 'kedai', 'store', 'outlet']);
const tokens = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t)).map((t) => loose(t));
function editDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function similar(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const [lo, hi] = a.length <= b.length ? [a, b] : [b, a];
  if (lo.length >= 5 && hi.includes(lo)) return 0.95;
  if (hi.length < 5) return 0;
  return 1 - editDistance(a, b) / hi.length;
}
// Shops from your saved purchases, one entry per spelling-insensitive name; the most used spelling wins, then the newest.
export function knownShops(txns) {
  const groups = new Map();
  for (const t of txns || []) {
    if (t.deleted) continue;
    const name = String(t.merchant || '').replace(/\s+/g, ' ').trim();
    const key = compact(name);
    if (key.length < 3) continue;
    const g = groups.get(key) || { key, spellings: new Map(), n: 0 };
    const sp = g.spellings.get(name) || { name, n: 0, last: '' };
    sp.n++; if ((t.date || '') > sp.last) sp.last = t.date || '';
    g.spellings.set(name, sp); g.n++;
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => {
    const best = [...g.spellings.values()].sort((x, y) => y.n - x.n || (x.last < y.last ? 1 : -1))[0];
    return { key: g.key, name: best.name, n: g.n };
  });
}
// Compare what the receipt says with the shops you saved. 'high' means use the saved name; 'medium' means offer it.
export function matchKnownShop(rawName, rawTexts, txns) {
  const shops = knownShops(txns);
  if (!shops.length) return null;
  const top = (Array.isArray(rawTexts) ? rawTexts : [rawTexts]).flatMap((t) => String(t || '').split(/\r?\n/).slice(0, 14).map(compact).filter((l) => l.length >= 3));
  const guess = compact(rawName);
  const guessL = loose(rawName);
  const topL = (Array.isArray(rawTexts) ? rawTexts : [rawTexts]).flatMap((t) => String(t || '').split(/\r?\n/).slice(0, 14).map(loose).filter((l) => l.length >= 3));
  const topTok = (Array.isArray(rawTexts) ? rawTexts : [rawTexts]).flatMap((t) => String(t || '').split(/\r?\n/).slice(0, 14).map(tokens)).concat([tokens(rawName)]);
  const scored = shops.map((sh) => {
    let score = similar(guess, sh.key);
    const keyL = loose(sh.name), shTok = tokens(sh.name);
    score = Math.max(score, similar(guessL, keyL) * 0.99);
    for (const l of top) {
      if (sh.key.length >= 5 && l.includes(sh.key)) score = Math.max(score, 0.97);
      else score = Math.max(score, similar(l, sh.key) * 0.98);
    }
    for (const l of topL) {
      if (keyL.length >= 5 && l.includes(keyL)) score = Math.max(score, 0.96);
      else score = Math.max(score, similar(l, keyL) * 0.97);
    }
    // every word of the saved name is on one line of the receipt, in any case and with any symbols between them
    if (shTok.length && shTok.join('').length >= 5 && topTok.some((tk) => shTok.every((w) => tk.includes(w)))) score = Math.max(score, 0.95);
    return { sh, score };
  }).filter((x) => x.score >= 0.68).sort((a, b) => b.score - a.score || b.sh.n - a.sh.n);
  if (!scored.length) return null;
  const first = scored[0];
  const rival = scored.find((x) => x !== first && x.sh.key !== first.sh.key && x.score >= first.score - 0.03 && !x.sh.key.includes(first.sh.key) && !first.sh.key.includes(x.sh.key));
  const level = first.score >= 0.86 && !rival ? 'high' : 'medium';
  return { level, name: first.sh.name, score: first.score, options: scored.slice(0, 3).map((x) => x.sh.name) };
}

// ---------- merchant and category ----------
const KEYWORDS = [
  ['Petrol', ['petronas', 'petron', 'shell', 'bhp', 'caltex', 'setel', 'petrol station', 'stesen minyak']],
  ['Pharmacy', ['guardian', 'watsons', 'caring pharmacy', 'caring', 'big pharmacy', 'farmasi', 'pharmacy', 'apotek']],
  ['Groceries', ['lotus', 'aeon', 'giant', 'jaya grocer', 'village grocer', 'econsave', 'mydin', 'nsk', '99 speedmart', 'speedmart', 'tesco', 'kk mart', 'cold storage', '7-eleven', 'supermarket', 'hypermarket', 'hyper', 'grocer']],
  ['Online shopping', ['shopee', 'lazada', 'temu', 'zalora', 'amazon', 'aliexpress', 'taobao', 'shein', 'tiktok shop']],
  ['E-wallet top-up', ['touch n go', "touch 'n go", 'tng', 'boost', 'grabpay', 'top up', 'topup', 'reload']],
  ['Mobile bill', ['maxis', 'celcomdigi', 'celcom', 'digi', 'u mobile', 'umobile', 'unifi', 'time dotcom', 'time internet', 'time fibre', 'hotlink', 'yes 4g']],
  ['Utility bill', ['tnb', 'tenaga', 'pba', 'air selangor', 'syabas', 'indah water', 'sesb', 'saj ']],
  ['Travel', ['trip.com', 'airasia', 'air asia', 'agoda', 'malaysia airlines', 'firefly', 'booking.com', 'traveloka', 'klook', 'hotel', 'resort', 'ktmb']],
  ['Insurance', ['insurance', 'insurans', 'takaful', 'allianz', 'prudential', 'great eastern', 'etiqa', 'zurich']],
  ['Subscription', ['netflix', 'spotify', 'icloud', 'apple.com/bill', 'youtube premium', 'disney', 'chatgpt', 'openai', 'subscription']],
  ['Grab', ['grab', 'grabfood', 'grabmart', 'grabcar', 'grab.com']],
  ['Government', ['jpj', 'lhdn', 'kerajaan', 'imigresen', 'road tax', 'saman', 'pdrm']],
  ['Dining', ['restoran', 'restaurant', 'kopitiam', 'cafe', 'café', 'mcdonald', 'kfc', 'starbucks', 'pizza hut', 'domino', 'burger king', 'subway', 'old town', 'secret recipe', 'sushi', 'nasi', 'mamak', 'bistro', 'bakery', 'coffee', 'zus', 'tealive', 'chatime', 'dunkin', 'texas chicken', 'marrybrown', 'warung', 'kedai makan']],
  ['Shopping', ['uniqlo', 'h&m', 'zara', 'mr diy', 'mr.diy', 'ikea', 'popular bookstore', 'harvey norman', 'senheng', 'courts', 'padini', 'sports direct', 'parkson', 'mall']],
];
const GENERIC = new Set(['cafe', 'café', 'coffee', 'hotel', 'mall', 'nasi', 'bakery', 'resort', 'caring', 'digi', 'tng', 'boost', 'grab', 'reload', 'top up', 'topup', 'shell', 'giant', 'zus', 'bistro', 'supermarket', 'hypermarket', 'pharmacy', 'insurance', 'subscription']);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function kwIn(textLower, kw) {
  const k = kw.toLowerCase();
  if (/^[a-z0-9]{1,4}$/.test(k)) return new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`).test(textLower);
  return textLower.includes(k);
}
export function categoryFromKeywords(text) {
  const t = String(text || '').toLowerCase();
  for (const [cat, kws] of KEYWORDS) {
    for (const kw of kws) if (kwIn(t, kw)) return { category: cat, keyword: kw };
  }
  return null;
}

const JUNK = /\b(tax\s*invoice|invoice|receipt|resit|welcome|thank|terima kasih|tel|telephone|fax|gst|sst|reg|co\.?\s*no|company|date|time|cashier|server|table|bill no|order|pump|www|http|@|sdn|bhd|jalan|jln|lorong|taman|lot|floor|level|no\.|copy|customer|merchant copy|sale slip|credit card|card no|approved|duplicate|order completed|order details)\b/i;

// A line that is an address, not a shop: a unit number like "8-B2-1" or "504-202", a state, a street word, a postcode,
// or a line that starts with "@" (the mall the shop is in).
const ADDRESS = /(?:^|[\s,])[A-Za-z]{0,2}\d{1,3}[A-Za-z]?\s*[-\u2013/]\s*[A-Za-z]?\d{1,4}[A-Za-z]?(?=[\s,.]|$)|\b(?:bandar|jalan|jln|persiaran|lebuh|lorong|taman|pulau|penang|pulau pinang|selangor|kuala lumpur|johor|perak|sabah|sarawak|kedah|melaka|negeri sembilan|pahang|kelantan|terengganu|putrajaya|labuan)\b|\b\d{5}\b/i;
const isAddressLine = (l) => /^\s*[@\u00a9(]/.test(l) || ADDRESS.test(l);

function pickMerchant(text, originalLines) {
  const first = pickMerchantFrom(text, originalLines, true);
  return first.name ? first : pickMerchantFrom(text, originalLines, false);
}
function pickMerchantFrom(text, originalLines, skipAddress) {
  const lines = originalLines.map((l) => l.trim()).filter(Boolean);
  let m = /^(?:merchant|merchant name|kedai|store|outlet)\s*[:\-]\s*(.{3,60})$/im.exec(text);
  if (m) return { name: tidy(m[1]), conf: 'high' };
  m = /\b(?:spent|purchase|transaction|charged|paid)\b[^.\n]*?\b(?:at|@|di)\s+([A-Za-z0-9][A-Za-z0-9 &'.\-]{2,40}?)(?=\s+(?:on|pada|dated|using|with|via|\.)|[.,\n]|$)/i.exec(text);
  if (m) return { name: tidy(m[1]), conf: 'high' };
  const top = lines.slice(0, 12).filter((l) => !isBankLine(l) && !(skipAddress && isAddressLine(l)));
  for (const l of top) {
    if (!/[A-Za-z]{3}/.test(l)) continue;
    const hit = categoryFromKeywords(l);
    if (hit && !/\b(date|tel|total)\b/i.test(l) && l.length <= 50) return { name: tidy(l), conf: 'high' };
  }
  for (const l of top) {
    const letters = (l.match(/[A-Za-z]/g) || []).length;
    if (letters < 3 || letters < l.replace(/\s/g, '').length * 0.5) continue;
    if (JUNK.test(l) || findDates(l).length) continue;
    return { name: tidy(l), conf: 'low' };
  }
  return { name: '', conf: 'none' };
}
// stray marks at either end that OCR adds: a leading "\\" or "|", and a trailing scrap like "8Ho" (short, with a digit)
function trimScraps(s) {
  const w = String(s).trim().split(/\s+/);
  while (w.length > 1 && /^[^A-Za-z0-9]+$/.test(w[0])) w.shift();
  w[0] = (w[0] || '').replace(/^[^A-Za-z0-9@(]+/, '');
  while (w.length > 1 && w[w.length - 1].length <= 3 && /\d/.test(w[w.length - 1]) && /[A-Za-z]/.test(w[w.length - 1])) w.pop();
  return w.join(' ');
}
function tidy(s) {
  s = trimScraps(s);
  let t = String(s).replace(/\s+/g, ' ').replace(/[*#|_~]+/g, ' ').replace(/\s*\([^)]*\)\s*$/, '').trim().replace(/[.,:;\-]+$/, '').trim();
  if (t.length > 60) t = t.slice(0, 60).trim();
  if (t === t.toUpperCase() && /[A-Z]{3}/.test(t)) {
    t = t.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Sdn|Bhd)\b/g, (x) => x.toUpperCase());
    t = t.replace(/(^|\s)([A-Z][a-z])(?=\s|$)/g, (m, sp, w) => (/^(?:An|Of|At|In|On|To|Or|Da|De|Le|La|El|Al)$/.test(w) ? m : sp + w.toUpperCase())); // two-letter outlet codes such as SC stay capitals
  }
  return t;
}

const TERMINAL = /\b(APPR(?:OVAL)?\.?\s*CODE|TID|MID|CONTACTLESS|PAYWAVE|PAYPASS|CHIP|SWIPE|TERMINAL|EMV|ATC|TC:)\b/i;
const ONLINE_WORDS = /\b(shopee|lazada|temu|zalora|aliexpress|amazon|taobao|shein|order\s*id|order\s*total|tracking|e-?commerce|online)\b/i;
const AUTO_WORDS = /\b(standing instruction|auto-?\s*debit|autodebit|recurring|giro|direct debit)\b/i;

export function parseReceipt(text, { cards = [], txns = [], today, myrSeen = false } = {}) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const conf = {};
  const live = cards.filter((c) => !c.deleted);

  // amount
  const a = findAmount(raw);
  conf.amount = a.conf;

  // date
  let date = today;
  conf.date = 'none';
  for (const d of findDates(deslip(raw))) {
    const diff = daysBetween(d.date, today);
    if (diff >= -1 && diff <= 400) { date = d.date; conf.date = 'high'; break; }
  }

  // card: full digits, else the ending of the number and the brand line
  const ev = cardEvidence(raw, live);
  const dec = decideCard([ev], live);
  let last4 = dec.last4, cardId = dec.cardId;
  if (!last4 && !cardId && ev.digits.length) last4 = ev.digits[0]; // digits read but no saved card has them
  conf.last4 = last4 ? 'high' : 'none';
  conf.cardId = cardId ? dec.conf : 'none';

  // merchant
  const mer = pickMerchant(raw, lines);
  conf.merchant = mer.conf;

  // category
  let category = 'Other';
  conf.category = 'none';
  const nm = norm(mer.name);
  if (nm) {
    const hist = [...txns].filter((t) => !t.deleted && t.merchant && t.category)
      .sort((x, y) => (x.date < y.date ? 1 : -1))
      .find((t) => { const n2 = norm(t.merchant); return n2 && (n2 === nm || n2.includes(nm) || nm.includes(n2)); });
    if (hist) { category = hist.category; conf.category = 'high'; }
  }
  if (conf.category === 'none') {
    const byMer = categoryFromKeywords(mer.name);
    if (byMer) { category = byMer.category; conf.category = 'high'; }
    else {
      const whole = categoryFromKeywords(raw.split(/\r?\n/).slice(0, 14).join('\n'));
      if (whole && !GENERIC.has(whole.keyword)) { category = whole.category; conf.category = 'low'; }
      else if (!myrSeen && !/\b(?:MYR|RM)\s?\d/i.test(raw) && /\b(?:SGD|USD|THB|JPY|EUR|GBP|IDR|CNY|HKD|AUD)\s?\d|\d\s?(?:SGD|USD|THB|JPY|EUR|GBP|IDR|CNY|HKD|AUD)\b/.test(raw)) { category = 'Overseas'; conf.category = 'low'; }
    }
  }

  // channel
  let channel = 'store';
  conf.channel = 'low';
  if (AUTO_WORDS.test(raw)) { channel = 'auto'; conf.channel = 'low'; }
  else if (TERMINAL.test(raw)) { channel = 'store'; conf.channel = 'high'; }
  else if (category === 'Online shopping' || ONLINE_WORDS.test(raw)) { channel = 'online'; conf.channel = 'high'; }

  return { merchant: mer.name, amount: a.amount, date, last4, cardId, category, channel, confidence: conf };
}


// ---------- several readings of one picture ----------
const QUALITY_MIN = 75, BAD_MAX = 0.25;
const MAX_AGE_DAYS = 60;
const confRank = { high: 2, low: 1, none: 0 };

function poorRead(quality) {
  const q = (quality || []).filter(Boolean);
  if (!q.length) return false;
  const mean = q.reduce((n, x) => n + (x.mean || 0), 0) / q.length;
  const bad = q.reduce((n, x) => n + (x.bad || 0), 0) / q.length;
  return mean < QUALITY_MIN || bad > BAD_MAX;
}

// Parses each reading and votes field by field. Anything the readings disagree on, or that only one reading found,
// is 'low' so the form asks the person to check it. A poor read (rubbish words, low confidence) caps amount and date
// at 'low' too, because a misread digit then looks the same in every pass.
export function mergeReceipts(texts, ctx = {}) {
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || ''));
  const cards = ctx.cards || [];
  const live = cards.filter((c) => !c.deleted);
  const today = ctx.today;
  const myrSeen = list.some((t) => /\b(?:MYR|RM)\s?\d/i.test(t));
  const parsed = list.map((t) => parseReceipt(t, { ...ctx, myrSeen }));
  const poor = poorRead(ctx.quality);
  const conf = {};

  // amount
  const amounts = new Map();
  parsed.forEach((p, i) => {
    if (p.amount == null) return;
    const k = Math.round(p.amount * 100);
    const e = amounts.get(k) || { value: Math.round(p.amount * 100) / 100, n: 0, sure: 0, first: i };
    e.n++; if (p.confidence.amount === 'high') e.sure++;
    amounts.set(k, e);
  });
  const ranked = [...amounts.values()].sort((a, b) => b.sure - a.sure || b.n - a.n || a.first - b.first);
  // High when every reading agrees on one value and the picture was read well. A poor photo makes the same digit
  // read wrong the same way twice, so two readings agreeing is not enough on its own. The one exception is when the
  // readings differ only in the sen (the cents, under RM0.10 apart), a clear majority agrees, and a close look at the
  // TOTAL row (ctx.amountLook, see ocr.js: cut sharp, enlarged, digits only) gives the same value. The worst case of
  // that exception is a few sen, so it is trusted; any larger doubt stays 'low' and the form asks to check.
  const top = ranked[0], second = ranked[1];
  const look = ctx.amountLook && ctx.amountLook.value != null ? ctx.amountLook : null;
  const cents = (v) => Math.round(v * 100);
  let amount = top ? top.value : null;
  if (top && look && look.votes >= 4 && look.votes >= look.total * 0.6 && ranked.some((r) => cents(r.value) === cents(look.value))) amount = look.value;
  const lookAgrees = !!(top && look && look.votes >= 2 && cents(look.value) === cents(amount));
  const senOnly = !!top && ranked.every((r) => Math.abs(r.value - top.value) < 0.095);
  const majority = !!top && top.n >= 2 && top.sure >= 2 && (!second || top.n > second.n);
  conf.amount = !ranked.length ? 'none'
    : ranked.length === 1 && top.n >= 2 && top.sure >= 2 && !poor ? 'high'
    : senOnly && majority && lookAgrees && cents(amount) === cents(top.value) ? 'high' : 'low';

  // date
  const dates = new Map();
  parsed.forEach((p, i) => {
    if (p.confidence.date !== 'high') return;
    const e = dates.get(p.date) || { value: p.date, n: 0, first: i };
    e.n++; dates.set(p.date, e);
  });
  const dr = [...dates.values()].sort((a, b) => b.n - a.n || a.first - b.first);
  let date = today;
  if (dr.length) {
    date = dr[0].value;
    const age = today ? daysBetween(date, today) : 0;
    conf.date = dr.length === 1 && dr[0].n >= 2 && !poor && age <= MAX_AGE_DAYS ? 'high' : 'low';
  } else conf.date = 'none';

  // card, from all the evidence together
  const evs = list.map((t) => cardEvidence(t, live));
  const dec = decideCard(evs, live);
  let last4 = dec.last4;
  if (!last4 && !dec.cardId) { const d = evs.flatMap((e) => e.digits); if (d.length) last4 = d[0]; }
  conf.last4 = last4 ? 'high' : 'none';
  conf.cardId = dec.cardId ? dec.conf : 'none';

  // shop: the most common name, the clearer one on a tie
  const names = new Map();
  parsed.forEach((p, i) => {
    if (!p.merchant) return;
    const k = norm(p.merchant);
    const e = names.get(k) || { p, n: 0, rank: -1, first: i };
    e.n++;
    const r = confRank[p.confidence.merchant] || 0;
    if (r > e.rank || (r === e.rank && p.merchant.length > e.p.merchant.length)) { e.p = p; e.rank = r; }
    names.set(k, e);
  });
  const nr = [...names.values()].sort((a, b) => b.n - a.n || b.rank - a.rank || a.first - b.first);
  const lead = nr.length ? nr[0].p : parsed[0] || { merchant: '', category: 'Other', channel: 'store', confidence: {} };
  conf.merchant = nr.length ? ((nr[0].n >= 2 || nr[0].rank === 2) && !poor ? lead.confidence.merchant : 'low') : 'none';
  const category = lead.category;
  conf.category = lead.confidence.category || 'none';
  const chans = parsed.map((p) => p.channel);
  const channel = chans.every((c) => c === chans[0]) ? chans[0] : lead.channel;
  conf.channel = chans.every((c) => c === chans[0]) ? (lead.confidence.channel || 'low') : 'low';

  let merchant = lead.merchant || '';
  let finalCategory = category;
  let rawMerchant = '';
  let shopOptions = [];
  const known = matchKnownShop(merchant, list, ctx.txns || []);
  if (known && known.level === 'high') {
    rawMerchant = merchant && merchant !== known.name ? merchant : '';
    merchant = known.name; conf.merchant = 'high';
    const hist = (ctx.txns || []).filter((t) => !t.deleted && compact(t.merchant) === compact(known.name) && t.category).sort((x, y) => (x.date < y.date ? 1 : -1))[0];
    if (hist) { finalCategory = hist.category; conf.category = 'high'; }
  } else if (known) {
    shopOptions = known.options.filter((n) => n !== merchant);
  }
  return {
    merchant, amount, date, last4, cardId: dec.cardId, cardNote: dec.note, category: finalCategory, channel, confidence: conf,
    candidates: { amount: [...new Set([amount, ...ranked.map((r) => r.value)].filter((v) => v != null))] }, shopMatched: !!(known && known.level === 'high'), rawMerchant, shopOptions,
    passes: list.length, poorRead: poor,
  };
}

// ---------- questions ----------
const DAYS = [
  [/\b(sun(?:day)?|ahad)\b/i, 0], [/\b(mon(?:day)?|isnin)\b/i, 1], [/\b(tue(?:s|sday)?|selasa)\b/i, 2],
  [/\b(wed(?:nesday)?|rabu)\b/i, 3], [/\b(thu(?:r|rs|rsday)?|khamis)\b/i, 4], [/\b(fri(?:day)?|jumaat)\b/i, 5],
  [/\b(sat(?:urday)?|sabtu)\b/i, 6],
];
const CATEGORY_WORDS = [
    ['Online shopping', /\b(shopee|lazada|temu|zalora|amazon|aliexpress|taobao|shein|tiktok shop|online shopping|beli online)\b/],
    ['E-wallet top-up', /\b(top\s?-?up|reload|tng|touch\s?n?'?\s?go|boost|grabpay|e-?wallet)\b/],
    ['Grab', /\b(grab|grabfood|grabmart|grabcar|grab ?express)\b/],
    ['Petrol', /\b(petrol|fuel|minyak|isi minyak|gas station|petronas|shell|petron|bhp|caltex|setel|ron\s?9[57])\b/],
    ['Groceries', /\b(grocer(?:y|ies)|barang dapur|supermarket|pasar|tesco|lotus'?s?|aeon|giant|mydin|econsave|jaya grocer|village grocer|speedmart|nsk)\b/],
    ['Pharmacy', /\b(pharmacy|farmasi|ubat|medicine|watsons|guardian|caring|vitamins?)\b/],
    ['Mobile bill', /\b(phone bill|mobile bill|bil telefon|bil mobile|maxis|celcomdigi|celcom|digi|u mobile|unifi|hotlink|postpaid|broadband)\b/],
    ['Utility bill', /\b(utility|utilities|electric(?:ity)?|elektrik|tnb|tenaga|water bill|bil air|air selangor|pba)\b/],
    ['Insurance', /\b(insurance|insurans|takaful|premium)\b/],
    ['Subscription', /\b(subscription|netflix|spotify|icloud|youtube premium|disney)\b/],
    ['Government', /\b(saman|summons|road tax|cukai jalan|jpj|lhdn|income tax|cukai pendapatan|government|kerajaan)\b/],
    ['Overseas', /\b(overseas|abroad|luar negara|singapore|japan|thailand|bangkok|tokyo|korea|london|usd|sgd|thb|jpy)\b/],
    ['Travel', /\b(flight|tiket|ticket|hotel|airasia|agoda|trip\.com|travel|resort|holiday|bas|train)\b/],
    ['Dining', /\b(dining|dinner|lunch|breakfast|makan|food|restaurant|restoran|cafe|coffee|kopi|kopitiam|mamak|brunch|eat|eating|starbucks|mcdonald'?s?|kfc|sushi|buffet)\b/],
    ['Shopping', /\b(shopping|shoes?|kasut|clothes|baju|bag|beg|mall|fashion|electronics?|laptop|phone|gadget|furniture|uniqlo|ikea|watch)\b/],
];
// Every kind of spend a question mentions.
export const categoriesIn = (text) => CATEGORY_WORDS.filter(([, re]) => re.test(String(text || '').toLowerCase())).map(([c]) => c);

export function parseQuestion(text, today) {
  const q = String(text || '');
  const lower = q.toLowerCase();
  // amount
  let amount = null;
  let m = /(?:rm|myr)\s?(\d[\d,]*(?:\.\d+)?)/i.exec(q) || /(\d[\d,]*(?:\.\d+)?)\s?(?:rm|ringgit|myr)\b/i.exec(q);
  if (m) amount = parseFloat(m[1].replace(/,/g, ''));
  else {
    const stripped = q.replace(/\d{1,2}[/\-.]\d{1,2}([/\-.]\d{2,4})?/g, ' ').replace(/\b\d{1,2}\s*(jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogos|sep|oct|okt|nov|dec|dis)[a-z]*/gi, ' ');
    const nums = [...stripped.matchAll(/(?<![\w.])(\d[\d,]*(?:\.\d+)?)(?![\w])/g)];
    if (nums.length) amount = parseFloat(nums[nums.length - 1][1].replace(/,/g, ''));
  }
  if (amount != null && !(amount > 0)) amount = null;

  // category
  const rules = CATEGORY_WORDS;
  let category = 'Other';
  const known = rules.some(([, re]) => re.test(lower));
  for (const [cat, re] of rules) if (re.test(lower)) { category = cat; break; }

  // channel
  let channel = 'store';
  if (/\b(auto-?\s?debit|standing instruction|giro|recurring|direct debit)\b/.test(lower)) channel = 'auto';
  else if (/\b(online|internet|website|app|shopee|lazada|temu|zalora|amazon|aliexpress|taobao|shein|tiktok|e-?commerce)\b/.test(lower)) channel = 'online';
  else if (category === 'E-wallet top-up' || category === 'Online shopping' || category === 'Grab') channel = 'online';
  if (category === 'Other' && channel === 'online') category = 'Online shopping';
  else if (channel === 'online' && /\b(shoes?|kasut|clothes|baju|bag|beg|fashion|gadget|laptop|phone|watch|electronics?)\b/.test(lower) && category === 'Shopping') category = 'Online shopping';

  // date
  let date = today;
  const rel = [[/\b(tomorrow|esok|tmr|tmrw)\b/, 1], [/\b(day after tomorrow|lusa)\b/, 2], [/\b(yesterday|semalam)\b/, -1]];
  const explicit = findDates(deslip(q).replace(/\b(\d{1,2})[/](\d{1,2})\b(?![/\d])/g, (s, d, mo) => `${d}/${mo}/${today.slice(0, 4)}`));
  if (explicit.length) date = explicit[0].date;
  else {
    let found = false;
    for (const [re, n] of rel) if (re.test(lower)) { date = addDays(today, n); found = true; break; }
    if (!found && /\b(weekend|hujung minggu|hujung minggu ini)\b/.test(lower)) {
      const wd = weekdayOf(today);
      date = wd === 6 || wd === 0 ? today : addDays(today, 6 - wd);
      found = true;
    }
    if (!found) {
      for (const [re, wd] of DAYS) {
        if (re.test(lower)) { date = addDays(today, (wd - weekdayOf(today) + 7) % 7); break; }
      }
    }
  }
  return { amount, category, channel, date, known };
}
