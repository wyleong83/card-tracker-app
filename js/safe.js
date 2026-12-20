// Removes card numbers, expiry dates and security codes from any text before it is saved or sent to Gemini.
// Pure function, no DOM. A copy of the same rules lives in apps-script/Code.gs (scrub_).
const MASK = '*#•·●✱';
export function scrub(text) {
  let s = String(text == null ? '' : text);
  // security codes: the word, then 3 or 4 digits
  s = s.replace(/\b(cvv2?|cvc2?|cid|csc|security\s*code|kod\s*keselamatan)\b\s*[:=#-]?\s*\d{3,4}\b/gi, '[security code]');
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
  return s;
}

export function scrubDeep(v) {
  if (typeof v === 'string') return scrub(v);
  if (Array.isArray(v)) return v.map(scrubDeep);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = scrubDeep(v[k]); return o; }
  return v;
}
