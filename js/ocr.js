// On-device receipt reading. Everything loads from this app's own files, so it works offline.
import { mergeReceipts } from './parse.js';
let workerPromise = null;
let progressCb = null;
const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
export const OCR_PSM = '6'; // single uniform block: keeps right-aligned amount columns on their line (PSM 3 and 4 dropped them in testing)

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const mod = await import('../vendor/tesseract/tesseract.esm.min.js');
      const T = mod.default || mod;
      const worker = await T.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE,
        langPath: BASE,
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
        logger: (m) => { if (progressCb && m && m.status) progressCb(m); },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: OCR_PSM,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return worker;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

async function decode(blob) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { /* fall back */ }
    try { return await createImageBitmap(blob); } catch (e) { /* fall back */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

export function planScale(w, h, target = 2000) {
  const long = Math.max(w, h);
  let s = target / long;
  if (s > 3) s = 3; // do not blow up tiny images beyond 3x
  if (long < 700 && s < 2) s = 2;
  return s;
}

// ---------- image clean-up, plain JS so it works the same on every phone ----------
export function toGrey(rgba) {
  const n = rgba.length / 4;
  const g = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) g[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  return g;
}

// Dark screenshots (light text on a dark page) are turned round. A photo of a paper receipt on a dark table is not:
// it has a lot of bright paper in it.
export function looksDark(grey) {
  const n = grey.length;
  let sum = 0, bright = 0;
  for (let i = 0; i < n; i++) { sum += grey[i]; if (grey[i] > 170) bright++; }
  return sum / n < 110 && bright / n < 0.2;
}

// Divide by the local background (grid maximum, then a box blur) so shadows and uneven light disappear.
export function flatten(grey, w, h, cellDiv = 100, blurCells = 4) {
  const long = Math.max(w, h);
  const cell = Math.max(4, Math.round(long / cellDiv));
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
  let grid = new Float32Array(gw * gh);
  for (let cy = 0; cy < gh; cy++) {
    const y1 = Math.min(h, (cy + 1) * cell);
    for (let cx = 0; cx < gw; cx++) {
      const x1 = Math.min(w, (cx + 1) * cell);
      let mx = 0;
      for (let y = cy * cell; y < y1; y++) {
        const row = y * w;
        for (let x = cx * cell; x < x1; x++) if (grey[row + x] > mx) mx = grey[row + x];
      }
      grid[cy * gw + cx] = mx;
    }
  }
  grid = boxBlurF(grid, gw, gh, blurCells);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const bg = (grid[y0 * gw + x0] * (1 - tx) + grid[y0 * gw + x1] * tx) * (1 - ty) + (grid[y1 * gw + x0] * (1 - tx) + grid[y1 * gw + x1] * tx) * ty;
      out[y * w + x] = Math.min(255, (grey[y * w + x] / Math.max(bg, 24)) * 255);
    }
  }
  return out;
}

// separable box blur with edge clamping; radius r
function boxBlurF(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / win;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / win;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// light gaussian-like blur: two box passes. sigma in pixels.
export function blur(grey, w, h, sigma) {
  if (!(sigma > 0.4)) return grey;
  const r = Math.max(1, Math.round((Math.sqrt(12 * sigma * sigma / 2 + 1) - 1) / 2));
  const f = boxBlurF(boxBlurF(Float32Array.from(grey), w, h, r), w, h, r);
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = f[i];
  return out;
}

export function stretch(grey, lo, hi) {
  const span = Math.max(1, hi - lo);
  const out = new Uint8ClampedArray(grey.length);
  for (let i = 0; i < grey.length; i++) out[i] = ((grey[i] - lo) / span) * 255;
  return out;
}

// Text-line angle in degrees (positive: lines run downhill to the right), from a small copy.
// The right angle is the one where rows of ink pile up the most (projection variance).
export function estimateSkew(grey, w, h, { max = 8 } = {}) {
  const long = Math.max(w, h), f = Math.max(1, Math.floor(long / 480));
  const sw = Math.floor(w / f), sh = Math.floor(h / f);
  const ink = [];
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += grey[(y * f + j) * w + x * f + i];
      const v = 255 - s / (f * f);
      if (v > 70) ink.push(x, y, v - 70);
    }
  }
  if (ink.length < 3 * 200) return 0;
  const rows = Math.ceil(Math.hypot(sw, sh)) * 2 + 4;
  const bins = new Float64Array(rows);
  const score = (deg) => {
    const t = Math.tan((deg * Math.PI) / 180), c = 1 / Math.sqrt(1 + t * t);
    bins.fill(0);
    const off = rows / 2;
    for (let k = 0; k < ink.length; k += 3) bins[Math.round((ink[k + 1] - ink[k] * t) * c + off)] += ink[k + 2];
    let s = 0, s2 = 0;
    for (let i = 0; i < rows; i++) { s += bins[i]; s2 += bins[i] * bins[i]; }
    return s2 - (s * s) / rows;
  };
  let best = 0, bestS = score(0);
  const base = bestS;
  for (let a = -max; a <= max; a += 1) { const s = score(a); if (s > bestS) { bestS = s; best = a; } }
  for (let a = best - 0.75; a <= best + 0.75; a += 0.25) { const s = score(a); if (s > bestS) { bestS = s; best = a; } }
  if (Math.abs(best) < 0.4 || bestS < base * 1.03) return 0; // not clearly tilted
  return best;
}

function greyCanvas(grey, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  const id = g.createImageData(w, h);
  for (let i = 0; i < grey.length; i++) { id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = grey[i]; id.data[i * 4 + 3] = 255; }
  g.putImageData(id, 0, 0);
  return c;
}

function rotated(canvas, deg) {
  const w = canvas.width, h = canvas.height, a = (-deg * Math.PI) / 180;
  const nw = Math.ceil(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)));
  const nh = Math.ceil(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
  const c = document.createElement('canvas');
  c.width = nw; c.height = nh;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, nw, nh);
  g.imageSmoothingQuality = 'high';
  g.translate(nw / 2, nh / 2);
  g.rotate(a);
  g.drawImage(canvas, -w / 2, -h / 2);
  return c;
}

// the passes: different size, blur, straightening and page layout, so a misread in one is unlikely in the others
export const PASSES = [
  { size: 2000, blur: 1.2, skew: true, psm: '6' },
  { size: 1600, blur: 1.8, skew: true, psm: '4' },
  { size: 1800, blur: 2.2, skew: false, psm: '6' },
];

const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// A third look when the first two disagree, missed the amount, date or card, or read poorly.
export function needThirdPass(texts, quality, ctx = {}) {
  const m = mergeReceipts(texts, { cards: ctx.cards || [], txns: [], today: ctx.today || localToday(), quality });
  const cardSlip = texts.some((t) => /\b(card|approval|contactless|visa|amex|master\s?card)\b/i.test(t));
  return m.poorRead || m.confidence.amount !== 'high' || m.confidence.date !== 'high' || (cardSlip && !m.last4 && !m.cardId);
}

// A second, narrow look at the card number. On a terminal slip the masked number ("VISA ************4321") is small
// and dotted, so the full-page passes often drop its last digits. This finds the word that names the card network,
// crops the row under it from the same picture with hardly any blur, and reads digits and stars only, several
// crops at several sizes. The last four digits that most readings agree on come back as one "CARD NO" line.
// It only ever feeds the card match against saved cards, and never anything that leaves the phone.
const NET_WORD = /^(visa|master\s?card|mastercard|amex|unionpay)\W*$/i;
export function networkWords(data) {
  const out = [];
  for (const b of (data && data.blocks) || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    for (const w of l.words || []) if (w.bbox && NET_WORD.test(String(w.text || '').trim())) out.push(w.bbox);
  }
  return out.slice(0, 3);
}
export function voteLast4(readings) {
  const count = new Map();
  for (const t of readings) {
    const seen = new Set();
    for (const m of String(t).matchAll(/(?<!\d)(\d{4})(?!\d)/g)) seen.add(m[1]);
    for (const d of seen) count.set(d, (count.get(d) || 0) + 1);
  }
  const ranked = [...count.entries()].sort((x, y) => y[1] - x[1]);
  if (!ranked.length || ranked[0][1] < 2) return '';
  if (ranked[1] && ranked[1][1] === ranked[0][1]) return ''; // a tie is no vote
  return ranked[0][0];
}
const ROW_CROPS = [[0.3, 1.9], [0.1, 2.0], [0.0, 2.4]];
export async function readCardLine(worker, bmp, cfg, data) {
  const { canvas } = renderPass(bmp, { ...cfg, blur: 0.35 });
  const readings = [];
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '0123456789*' });
    for (const bb of networkWords(data)) {
      const h = Math.max(14, bb.y1 - bb.y0), ww = Math.max(40, bb.x1 - bb.x0);
      for (const [a, z] of ROW_CROPS) for (const scale of [2, 3]) {
        const x0 = Math.max(0, Math.round(bb.x0 - ww * 0.3)), x1 = Math.min(canvas.width, Math.round(bb.x0 + ww * 8));
        const y0 = Math.max(0, Math.round(bb.y1 + h * a)), y1 = Math.min(canvas.height, Math.round(bb.y1 + h * z));
        if (x1 - x0 < 40 || y1 - y0 < 8) continue;
        const c = document.createElement('canvas');
        c.width = (x1 - x0) * scale; c.height = (y1 - y0) * scale;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
        const res = await worker.recognize(c, {}, { text: true });
        readings.push(String((res && res.data && res.data.text) || ''));
      }
      if (voteLast4(readings)) break;
    }
  } finally { await worker.setParameters({ tessedit_char_whitelist: '' }); }
  const d = voteLast4(readings);
  return d ? `CARD NO: ************${d}` : '';
}

// A close look at the TOTAL row. The full-page passes blur the page to even out the light, and on a hand-held photo
// that is enough to turn a 0 into a 9 or a 5 into a 6. Here the row to the right of each "TOTAL" word is cut from a
// barely blurred copy, enlarged and read with only digits and a dot allowed, a few ways. The value most of those
// reads agree on comes back with how many agreed (parse.js only trusts it when it is also among the page readings).
const TOTAL_WORD = /^(total|jumlah|amount)\W*$/i;
export function totalWords(data) {
  const out = [];
  for (const b of (data && data.blocks) || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    for (const w of l.words || []) if (w.bbox && TOTAL_WORD.test(String(w.text || '').trim())) out.push(w.bbox);
  }
  return out;
}
export function voteAmount(readings) {
  const count = new Map();
  for (const t of readings) {
    const seen = new Set();
    for (const m of String(t).matchAll(/(?<![\d.])(\d{1,6})\s?\.\s?(\d{2})(?!\d)/g)) seen.add(`${m[1]}.${m[2]}`);
    for (const v of seen) count.set(v, (count.get(v) || 0) + 1);
  }
  const ranked = [...count.entries()].sort((x, y) => y[1] - x[1]);
  if (!ranked.length) return null;
  if (ranked[1] && ranked[1][1] === ranked[0][1]) return { value: null, votes: 0, total: readings.length };
  return { value: parseFloat(ranked[0][0]), votes: ranked[0][1], total: readings.length };
}
const AMT_CROPS = [[-0.35, 0.45], [-0.1, 0.7], [-0.6, 0.25]];
export async function readAmountLook(worker, bmp, cfg, data) {
  const { canvas } = renderPass(bmp, { ...cfg, blur: 0.35 });
  const readings = [];
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '0123456789.' });
    for (const bb of totalWords(data).slice(-3)) {
      const h = Math.max(14, bb.y1 - bb.y0), ww = Math.max(40, bb.x1 - bb.x0);
      for (const [a, z] of AMT_CROPS) for (const scale of [2, 3]) {
        const x0 = Math.min(canvas.width - 40, Math.round(bb.x1 + ww * 0.2)), x1 = Math.min(canvas.width, Math.round(bb.x1 + ww * 7));
        const y0 = Math.max(0, Math.round(bb.y0 + h * a)), y1 = Math.min(canvas.height, Math.round(bb.y1 + h * z));
        if (x1 - x0 < 40 || y1 - y0 < 8) continue;
        const c = document.createElement('canvas');
        c.width = (x1 - x0) * scale; c.height = (y1 - y0) * scale;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
        const res = await worker.recognize(c, {}, { text: true });
        readings.push(String((res && res.data && res.data.text) || ''));
      }
    }
  } finally { await worker.setParameters({ tessedit_char_whitelist: '' }); }
  return { ...(voteAmount(readings) || { value: null, votes: 0, total: 0 }), readings };
}

export function renderPass(bmp, cfg) {
  const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
  const s = planScale(w0, h0, cfg.size);
  const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  let grey = toGrey(g.getImageData(0, 0, w, h).data);
  if (looksDark(grey)) for (let i = 0; i < grey.length; i++) grey[i] = 255 - grey[i];
  grey = flatten(grey, w, h, cfg.flat || 100);
  const angle = cfg.skew ? estimateSkew(grey, w, h) : 0;
  grey = blur(grey, w, h, cfg.blur * (Math.max(w, h) / 2000));
  grey = stretch(grey, 90, 235);
  let out = greyCanvas(grey, w, h);
  if (angle) out = rotated(out, angle);
  // white margin helps the line finder
  const m = 24, padded = document.createElement('canvas');
  padded.width = out.width + m * 2; padded.height = out.height + m * 2;
  const pg = padded.getContext('2d');
  pg.fillStyle = '#fff'; pg.fillRect(0, 0, padded.width, padded.height);
  pg.drawImage(out, m, m);
  return { canvas: padded, angle };
}

// Kept for the old single-image callers and the tests: greyscale, percentile stretch, invert dark screenshots.
export function preprocess(imageData) {
  const d = imageData.data;
  const n = d.length / 4;
  const grey = toGrey(d);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[grey[i] | 0]++;
  const pct = (p) => { let c = 0; const t = n * p; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= t) return v; } return 255; };
  let lo = pct(0.02), hi = pct(0.98);
  if (hi - lo < 40) { lo = Math.max(0, lo - 20); hi = Math.min(255, hi + 20); }
  const invert = looksDark(grey);
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < n; i++) {
    let v = ((grey[i] - lo) / span) * 255;
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    if (invert) v = 255 - v;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
    d[i * 4 + 3] = 255;
  }
  return { inverted: invert };
}

// How cleanly the page was read: mean word confidence (weighted by length) over words of 3+ characters, and the
// share of words that are near-rubbish. Clean screenshots score high; dotted print in a hand-held photo does not.
export function readQuality(data) {
  let sum = 0, wt = 0, bad = 0, n = 0;
  for (const b of (data && data.blocks) || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) {
    const t = String(w.text || '');
    if (t.length < 3) continue;
    n++;
    sum += w.confidence * t.length; wt += t.length;
    if (w.confidence < 60) bad++;
  }
  return { mean: wt ? Math.round(sum / wt) : 0, bad: n ? Math.round((bad / n) * 100) / 100 : 1, words: n, page: Math.round((data && data.confidence) || 0) };
}

// Reads the picture in 2 passes, plus a 3rd when the first two disagree or miss the amount, date or card.
// Returns one text per pass. `opts.needMore(texts)` decides about the third pass; `opts.passes` overrides the list (tests).
export async function readReceiptPasses(fileOrBlob, onProgress, opts = {}) {
  progressCb = null;
  const passes = opts.passes || PASSES;
  const texts = [];
  const timings = [];
  const looks = []; // the prepared picture and word boxes of each pass, for the card-number look
  let bmp = null;
  try {
    if (onProgress) onProgress({ status: 'preparing image', progress: 0 });
    bmp = await decode(fileOrBlob);
    const worker = await getWorker();
    const total = (n) => Math.min(passes.length, n);
    for (let i = 0; i < passes.length; i++) {
      if (i === 2 && !(opts.needMore ? opts.needMore(texts, timings.map((x) => x.quality)) : needThirdPass(texts, timings.map((x) => x.quality), opts.ctx))) break;
      const t0 = performance.now();
      const { canvas, angle } = renderPass(bmp, passes[i]);
      await worker.setParameters({ tessedit_pageseg_mode: passes[i].psm });
      const label = `reading, pass ${i + 1}`;
      progressCb = (m) => { if (onProgress && typeof m.progress === 'number') onProgress({ status: label, progress: (i + (m.status === 'recognizing text' ? m.progress : 0)) / total(i < 2 ? 2 : 3) }); };
      const res = await worker.recognize(canvas, {}, { text: true, blocks: true });
      texts.push(String((res && res.data && res.data.text) || ''));
      looks.push({ cfg: passes[i], data: res && res.data });
      timings.push({ pass: i + 1, seconds: (performance.now() - t0) / 1000, angle, quality: readQuality(res && res.data) });
    }
    // Amount look: only when the page readings are not already all agreed and well read.
    if (!opts.noLook && texts.length) {
      const m0 = mergeReceipts(texts, { cards: (opts.ctx && opts.ctx.cards) || [], txns: [], today: (opts.ctx && opts.ctx.today) || localToday(), quality: timings.map((x) => x.quality) });
      if (m0.confidence.amount !== 'high') {
        for (const lk of looks) {
          let al = null;
          try { al = await readAmountLook(worker, bmp, lk.cfg, lk.data); } catch (e) { al = null; }
          if (al && al.value != null && al.votes >= 3) { texts.amountLook = { value: al.value, votes: al.votes, total: al.total }; break; }
        }
      }
    }
    // Card-number look: only when a card slip was read and no saved card came out of it.
    if (!opts.noCardLook && texts.length) {
      const m = mergeReceipts(texts, { cards: (opts.ctx && opts.ctx.cards) || [], txns: [], today: (opts.ctx && opts.ctx.today) || localToday(), quality: timings.map((x) => x.quality), amountLook: texts.amountLook });
      const slip = texts.some((t) => /\b(visa|amex|master\s?card|contactless|approval|appr\s*code)\b/i.test(t));
      if (slip && !m.cardId) {
        for (const lk of looks) {
          let band = '';
          try { band = await readCardLine(worker, bmp, lk.cfg, lk.data); } catch (e) { band = ''; }
          if (band) { texts[0] = `${texts[0]}\n${band}`; timings.cardLook = band; break; }
        }
      }
    }
    texts.timings = timings;
    return texts;
  } finally {
    progressCb = null;
    if (bmp && bmp.close) bmp.close();
  }
}

export async function readReceipt(fileOrBlob, onProgress) { const t = await readReceiptPasses(fileOrBlob, onProgress, { needMore: () => false }); return t[0]; }

// used while tuning which page segmentation mode reads receipts best
export async function setPsm(mode) { const w = await getWorker(); await w.setParameters({ tessedit_pageseg_mode: String(mode) }); }

export async function warmUp() { try { await getWorker(); return true; } catch (e) { return false; } }
