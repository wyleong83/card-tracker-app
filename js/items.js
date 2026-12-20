// Best-guess reading of the item lines on a detailed receipt. Never throws; always returns its best guess.
// An item line is kept as plain text so it syncs to the sheet and can be edited by hand:
//   "2 x Teh Tarik 10.00"  (quantity is optional; the price is the line total)
import { scrub } from './safe.js';

const MAX_ITEMS = 60;
const MAX_CHARS = 2000;

// Lines that are never items.
const SKIP = /\b(sub\s*-?\s*total|total|grand|amount\s*due|balance|change|cash|tendered|tender|round(?:ing|ed)?|sst|gst|tax|service\s*(?:charge|tax)|s\/c|svc|visa|master\s*card|mastercard|amex|american\s*express|debit|credit|card|approval|appr|auth|ref(?:erence)?|rrn|tid|mid|batch|stan|invoice|inv\b|receipt|bill|order\s*no|table|pax|cashier|server|staff|date|time|tel|phone|fax|reg\s*no|co\.?\s*reg|tin\b|thank|welcome|visit|wifi|www\.|http|gst\s*id|sst\s*id|points?|member|jumlah|baki|tunai|baucer|terima\s*kasih)\b/i;
const TOTAL = /\b(grand\s*total|total\s*(?:amount|due|payable|rm)?|amount\s*due|jumlah(?:\s*bayaran)?|net\s*total)\b/i;
const MONEY = /(?:rm\s*)?(-?\d{1,6}[.,]\d{2})(?!\d)/gi;

const num = (s) => { const n = Number(String(s).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;

function cleanName(s) {
  return s.replace(/[|_~=]+/g, ' ').replace(/^[\s\-*.:#)]+|[\s\-*.:#(]+$/g, '').replace(/\s{2,}/g, ' ').replace(/\b(rm)\s*$/i, '').trim();
}

// One line -> {name, qty, price} or null.
export function parseItemLine(line) {
  let s = scrub(String(line || '')).replace(/\t/g, ' ').trim();
  if (!s) return null;
  const prices = [];
  const stripped = s.replace(MONEY, (m, p) => { prices.push(num(p)); return ' '; });
  let name = cleanName(stripped.replace(/\s[A-Z]{1,2}$/, ' '));
  let qty = 1;
  // "2 x Name", "2x Name", "2 @ Name", "Name 2 x"
  let m = name.match(/^(\d{1,3})\s*[xX@*]\s+(.*)$/) || name.match(/^(\d{1,3})\s+([A-Za-z].*)$/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 99) { qty = Number(m[1]); name = cleanName(m[2]); }
  else { m = name.match(/^(.*?)\s+(\d{1,3})\s*[xX@*]$/); if (m) { qty = Number(m[2]); name = cleanName(m[1]); } }
  if (!/[A-Za-z]{2}/.test(name)) return null;
  if (name.length > 60) name = name.slice(0, 60).trim();
  // The last price is the line total. A unit price before it is only used to check the quantity.
  const price = prices.length ? prices[prices.length - 1] : null;
  if (prices.length >= 2 && qty === 1) {
    const unit = prices[prices.length - 2];
    if (unit > 0 && Math.abs(unit * Math.round(price / unit) - price) < 0.011 && Math.round(price / unit) > 1 && Math.round(price / unit) < 100) qty = Math.round(price / unit);
  }
  return { name, qty, price };
}

export function formatItem(it) {
  const q = it.qty && it.qty > 1 ? `${it.qty} x ` : '';
  const p = it.price == null ? '' : `  ${Number(it.price).toFixed(2)}`;
  return `${q}${it.name}${p}`;
}

// Text lines typed or stored -> items. Lines with no recognisable name are dropped.
export function parseItemLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const it = parseItemLine(line);
    if (it) out.push(it);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

// What is stored on the purchase: scrubbed, one item per line, capped.
export function itemsToText(items) {
  let s = (items || []).slice(0, MAX_ITEMS).map(formatItem).join('\n');
  s = scrub(s);
  return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS).replace(/\n[^\n]*$/, '') : s;
}

export function normaliseItemsText(text) { return itemsToText(parseItemLines(text)); }

export function itemsSum(items) { return r2((items || []).reduce((a, it) => a + (it.price || 0), 0)); }

// Detail receipt text -> { items, total }. Best guess only.
export function parseDetailReceipts(texts) {
  const items = [];
  let total = null;
  const lines = [];
  for (const t of texts || []) for (const l of String(t || '').split(/\r?\n/)) lines.push(l.trim());
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || /^---/.test(l)) continue;
    const money = l.match(MONEY);
    if (TOTAL.test(l) && !/sub\s*-?\s*total/i.test(l) && money) {
      const v = num(money[money.length - 1].replace(/rm\s*/i, ''));
      if (v != null && (total == null || v > total)) total = v;
      continue;
    }
    if (SKIP.test(l)) continue;
    let line = l;
    // Name on one line, price alone on the next.
    if (!money && i + 1 < lines.length && /^(?:rm\s*)?-?\d{1,6}[.,]\d{2}\s*[A-Za-z]?$/i.test(lines[i + 1]) && /[A-Za-z]{2}/.test(l)) { line = `${l} ${lines[i + 1]}`; i++; }
    else if (!money) continue;
    const it = parseItemLine(line);
    if (!it || it.price == null || it.price <= 0) continue;
    items.push(it);
    if (items.length >= MAX_ITEMS) break;
  }
  return { items, total };
}
