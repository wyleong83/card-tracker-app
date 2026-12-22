// Removes card numbers, expiry dates and security codes from any text before it is saved or sent to Gemini.
// Pure function, no DOM. A copy of the same rules lives in apps-script/Code.gs (scrub_).
const MASK = '*#•·●✱';
export function scrub(text) {
  let s = String(text == null ? '' : text);
  // security codes: the word, then 3 or 4 digits
  s = s.replace(/\b(cvv2?|cvc2?|cid|csc|security\s*(?:code|number)|kod\s*keselamatan)\b\s*[:=#-]?\s*(?:is|no\.?|number|ialah|adalah)?\s*[:=#-]?\s*\d{3,4}\b/gi, '[security code]');
  // expiry: the word, then a date-like value
  s = s.replace(/\b(exp(?:iry|iration)?(?:\s*date)?|valid\s*(?:thru|through|until)|tamat)\b\s*[:=#-]?\s*\d{1,2}\s*[/-]\s*\d{2,4}\b/gi, '[expiry]');
  // a bare MM/YY or MM/YYYY (not part of a longer date)
  s = s.replace(/(?<![\d/.-])(0[1-9]|1[0-2])\s*\/\s*(\d{2}|20\d{2})(?![\d/.-])/g, '[expiry]');
  // masked numbers such as **** **** **** 1234 or ***1 451
  s = s.replace(new RegExp(`[${MASK}](?:[\\s-]*[${MASK}\\d]){3,}`, 'g'), '[card number]');
  // x-masked numbers such as XXXX XXXX XXXX 1234
  s = s.replace(/(?<![A-Za-z])[xX]{3,}(?![A-Za-z])(?:[\s-]*(?:[xX]{1,}|\d+|[*#•·●✱]+))*/g, '[card number]');
  // long digit runs (13 to 19 digits, with spaces or dashes), and 12-digit runs
  s = s.replace(/(?<!\d)\d(?:[ -]?\d){11,18}(?!\d)/g, '[card number]');
  // dots or slashes count only in a card's own grouping (4-4-4-4 or 4-6-5), so dates and prices are left alone
  s = s.replace(/(?<![\d.])(?:\d{4}([.\/])\d{4}\1\d{4}\1\d{4}|\d{4}([.\/])\d{6}\2\d{5})(?![\d]|\.\d)/g, '[card number]');
  return s;
}

// For text that leaves the phone: also expiry dates written other ways (1228, 12.2028, Dec 2028).
// Not used when saving, so it can never damage a note or an item line.
export const scrubOut = (text) => scrub(text).replace(/\b(exp(?:iry|iration)?\.?(?:\s*date)?|valid\s*(?:thru|through|until)|tamat)(?![a-z])\s*(?:is|on)?\s*[:=#-]?\s*(?:\d{1,2}\s*[\/.-]\s*\d{2,4}\b|(?:0[1-9]|1[0-2])(?:20)?(?:2[4-9]|3\d|4\d)\b|(?:jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogos|sep|oct|okt|nov|dec|dis)[a-z]*\.?\s*'?\d{2,4}\b)/gi, '[expiry]');

const CARDISH = 'card|kad|ending|ends?|visa|master\\s?card|amex|unionpay|no|number|nombor|last|digits?';
// Hides the saved card endings themselves in outgoing text. A ringgit amount or part of a full date is left alone.
// An ending that also looks like a year or a round amount is hidden only beside a card word or a card's own name.
export function hideEndings(v, endings, names = []) {
  const list = [...new Set((endings || []).filter((x) => /^\d{3,6}$/.test(x)))];
  if (!list.length) return v;
  const own = [...new Set(names.flatMap((n) => String(n || '').toLowerCase().split(/[^a-z]+/)).filter((w) => w.length >= 3))];
  const near = [CARDISH, ...own].join('|');
  const before = new RegExp(`(?:\\b(?:${near})\\b[^a-z0-9]*(?:in|with|is|dengan)?[^a-z0-9]*|[*#\\u2022\\u00b7\\u25cf]\\s*)$`, 'i');
  const after = new RegExp(`^[^a-z0-9]*(?:${near})\\b`, 'i');
  const re = new RegExp(`(?<!\\d)(?:${list.join('|')})(?!\\d)`, 'g');
  const hide = (x) => x.replace(re, (m, at) => {
    const b = x.slice(0, at), a = x.slice(at + m.length);
    if (/(?:rm|myr)\s?$/i.test(b) || /^\.\d{2}(?!\d)/.test(a) || /\d\.$/.test(b) || /^\s?(?:ringgit|rm)\b(?!\s?\d)/i.test(a)) return m;
    if (/^-\d{1,2}(?:-\d{1,2})?(?!\d)/.test(a) || /(?<!\d)\d{1,2}[/.-]\d{1,2}[/.-]$/.test(b)) return m;
    if ((/^(?:19|20)\d\d$/.test(m) || /00$/.test(m)) && !before.test(b) && !after.test(a)) return m;
    return '[card ending]';
  });
  const walk = (x) => (typeof x === 'string' ? hide(x) : Array.isArray(x) ? x.map(walk)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x);
  return walk(v);
}

export function scrubDeep(v, one = scrub) {
  if (typeof v === 'string') return one(v);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, one));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = scrubDeep(v[k], one); return o; }
  return v;
}
