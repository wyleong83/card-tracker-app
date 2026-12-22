import { h, clear, icon, fmtDate } from '../dom.js';
import { recommend, capStatus, fmtRM, round2, addDays, usedFirstReason } from '../engine.js';
import { mergeReceipts, maskDigits } from '../parse.js';
import { readReceiptPasses } from '../ocr.js';
import { parseDetailReceipts, itemsToText } from '../items.js';
import { txnForm, cardLabel } from '../txnform.js';
import { button, field, select, empty, sheet } from '../ui.js';

export const title = 'Scan';
export const volatile = true;
const MAX_PHOTOS = 4;
const sc = { phase: 'idle', text: '', parsed: null, form: null, error: '', result: null, dup: false, saving: false, photo: '', file: null, files: [], urls: [], detailText: '' };

// The photo is only shown while checking the fields. It is held as a temporary address in memory and let go as
// soon as the scan ends; it is never stored or sent.
function dropPhoto() {
  for (const u of sc.urls) { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }
  sc.urls = []; sc.photo = '';
}
export function resetScan() { dropPhoto(); Object.assign(sc, { phase: 'idle', text: '', parsed: null, form: null, error: '', result: null, dup: false, saving: false, photo: '', file: null, files: [], urls: [], detailText: '' }); }

function blankParsed(ctx) {
  const act = ctx.live.cards.filter((c) => c.status === 'active');
  return { merchant: '', amount: null, date: ctx.today(), last4: '', cardId: act.length === 1 ? act[0].id : '', category: 'Other', channel: 'store', confidence: {} };
}

// Step 1: one or more photos were taken or picked. The first is the main receipt (card, total, date, shop).
// Any others are the detailed receipt, read only for what was bought. Nothing is read until you choose.
function addFiles(ctx, list, rerender) {
  const add = Array.from(list || []).filter(Boolean);
  if (!add.length) return;
  if (!sc.files.length) { dropPhoto(); sc.files = []; }
  for (const f of add) {
    if (sc.files.length >= MAX_PHOTOS) break;
    sc.files.push(f);
    let u = '';
    try { u = URL.createObjectURL(f); } catch (e) { u = ''; }
    sc.urls.push(u);
  }
  sc.file = sc.files[0] || null; sc.photo = sc.urls[0] || '';
  sc.error = ''; sc.phase = 'choose';
  rerender();
}
const handleFile = (ctx, file, rerender) => addFiles(ctx, [file], rerender);

function moveToFront(i) {
  if (i <= 0 || i >= sc.files.length) return;
  const [f] = sc.files.splice(i, 1); const [u] = sc.urls.splice(i, 1);
  sc.files.unshift(f); sc.urls.unshift(u);
  sc.file = sc.files[0]; sc.photo = sc.urls[0];
}
function removePhoto(i) {
  if (i < 0 || i >= sc.files.length) return;
  try { if (sc.urls[i]) URL.revokeObjectURL(sc.urls[i]); } catch (e) { /* ignore */ }
  sc.files.splice(i, 1); sc.urls.splice(i, 1);
  sc.file = sc.files[0] || null; sc.photo = sc.urls[0] || '';
}

// Step 2a: read it here with the built-in reader.
async function runOcr(ctx, rerender) {
  const files = sc.files.slice();
  if (!files.length) { resetScan(); rerender(); return; }
  sc.phase = 'reading'; sc.error = '';
  rerender();
  const bar = () => document.getElementById('ocr-bar');
  const label = () => document.getElementById('ocr-label');
  const tag = (i) => (files.length > 1 ? `Photo ${i + 1} of ${files.length}: ` : '');
  try {
    // Main receipt: all the usual passes.
    const texts = await readReceiptPasses(files[0], (m) => {
      const b = bar(), l = label();
      if (b && typeof m.progress === 'number') b.style.setProperty('--w', Math.max(5, Math.round(m.progress * 100 / files.length)) + '%');
      if (l && m.status) l.textContent = tag(0) + m.status.charAt(0).toUpperCase() + m.status.slice(1);
    }, { ctx: { cards: ctx.live.cards, today: ctx.today() } });
    sc.text = texts.map((t, i) => (texts.length > 1 ? `--- read ${i + 1} ---\n` : '') + t).join('\n');
    sc.parsed = mergeReceipts(texts, { cards: ctx.live.cards, txns: ctx.live.txns, today: ctx.today(), quality: (texts.timings || []).map((x) => x.quality), amountLook: texts.amountLook });
    // Detail photos: one good read each, only to guess what was bought.
    const detail = [];
    for (let i = 1; i < files.length; i++) {
      try {
        const t = await readReceiptPasses(files[i], (m) => {
          const b = bar(), l = label();
          if (b && typeof m.progress === 'number') b.style.setProperty('--w', Math.max(5, Math.round(((i + m.progress) / files.length) * 100)) + '%');
          if (l && m.status) l.textContent = tag(i) + m.status.charAt(0).toUpperCase() + m.status.slice(1);
        }, { needMore: () => false, noLook: true, noCardLook: true });
        const q = (t.timings || []).map((x) => x.quality);
        let best = 0; q.forEach((v, k) => { if (v > (q[best] || 0)) best = k; });
        detail.push(t[best] || t[0] || '');
      } catch (e) { /* one unreadable detail photo should not lose the rest */ }
    }
    applyDetail(sc.parsed, detail);
    sc.detailText = detail.join('\n--- next photo ---\n');
    sc.form = null;
    sc.file = null;
    sc.phase = 'confirm';
  } catch (e) {
    dropPhoto();
    sc.phase = 'error';
    sc.error = 'Could not read that image. ' + (e && e.message ? e.message : '');
  }
  rerender();
}

// Best guess from the detailed receipt. If the main receipt gave no total, the detail's total is offered (marked low).
function applyDetail(parsed, detailTexts) {
  if (!parsed || !detailTexts.length) return;
  const { items, total } = parseDetailReceipts(detailTexts);
  parsed.items = itemsToText(items);
  if (total != null && (parsed.amount == null || parsed.amount === '')) {
    parsed.amount = total;
    parsed.confidence = { ...(parsed.confidence || {}), amount: 'low' };
  } else if (total != null && Math.abs(Number(parsed.amount) - total) > 0.005) {
    const c = (parsed.candidates = parsed.candidates || {});
    c.amount = Array.from(new Set([...(c.amount || []), Number(parsed.amount), total]));
    parsed.confidence = { ...(parsed.confidence || {}), amount: 'low' };
  }
}

function idle(ctx, rerender) {
  const take = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', id: 'file-camera', tabindex: '-1', 'aria-hidden': 'true' });
  const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'visually-hidden', id: 'file-pick', tabindex: '-1', 'aria-hidden': 'true' });
  for (const i of [take, pick]) i.addEventListener('change', () => { const fs = Array.from(i.files || []); if (fs.length) addFiles(ctx, fs, rerender); i.value = ''; });
  return h('div', { class: 'stack' },
    h('p', { class: 'lead' }, 'Photograph a receipt or pick a screenshot. You can add the detailed receipt as a second photo. You choose how it is read, and the images are never saved or sent anywhere.'),
    h('button', { type: 'button', class: 'big-btn primary', id: 'btn-camera', onclick: () => take.click() }, icon('camera', 30), h('span', {}, 'Take photo')),
    h('button', { type: 'button', class: 'big-btn', id: 'btn-choose', onclick: () => pick.click() }, icon('image', 30), h('span', {}, 'Choose image or images')),
    take, pick,
    button('Enter by hand', { kind: 'ghost', id: 'btn-hand', onclick: () => { sc.parsed = blankParsed(ctx); sc.text = ''; sc.phase = 'confirm'; sc.form = null; rerender(); } }));
}

function photoButton() {
  return sc.photo ? h('button', { type: 'button', class: 'photo-btn', id: 'sc-photo', 'aria-label': 'Receipt photo. Tap to enlarge.',
    onclick: () => sheet('Receipt photo', () => h('div', { class: 'photo-zoom' }, h('img', { src: sc.photo, alt: 'The receipt you took' }))) },
    h('img', { src: sc.photo, alt: '' }), h('span', { class: 'photo-hint' }, 'Tap to enlarge')) : null;
}

function photoStrip(rerender, editable) {
  if (sc.files.length < 1) return null;
  return h('div', { class: 'photo-strip', id: 'photo-strip' }, ...sc.files.map((f, i) => h('div', { class: 'photo-card' },
    sc.urls[i] ? h('img', { src: sc.urls[i], alt: i === 0 ? 'Main receipt' : `Detail photo ${i}` }) : null,
    h('span', { class: 'small' }, i === 0 ? 'Main receipt' : `Detail ${i}`),
    editable ? h('div', { class: 'row-end' },
      i > 0 ? h('button', { type: 'button', class: 'chip', id: `photo-main-${i}`, onclick: () => { moveToFront(i); rerender(); } }, 'Make main') : null,
      h('button', { type: 'button', class: 'chip', id: `photo-remove-${i}`, 'aria-label': `Remove photo ${i + 1}`, onclick: () => { removePhoto(i); if (!sc.files.length) resetScan(); rerender(); } }, 'Remove')) : null)));
}

function choose(ctx, rerender) {
  const addCam = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', id: 'file-add-camera', tabindex: '-1', 'aria-hidden': 'true' });
  const addPick = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'visually-hidden', id: 'file-add-pick', tabindex: '-1', 'aria-hidden': 'true' });
  for (const i of [addCam, addPick]) i.addEventListener('change', () => { const fs = Array.from(i.files || []); if (fs.length) addFiles(ctx, fs, rerender); i.value = ''; });
  const more = sc.files.length < MAX_PHOTOS;
  return h('div', { class: 'stack', id: 'choose-panel' },
    h('p', { class: 'lead' }, sc.files.length > 1 ? `Got ${sc.files.length} photos. Read the text now?` : 'Got the photo. Read the text now?'),
    sc.files.length > 1 ? photoStrip(rerender, true) : photoButton(),
    sc.files.length > 1 ? h('p', { class: 'muted small' }, 'The main receipt gives the shop, card, date and total. The other photos are read for what was bought.') : null,
    h('button', { type: 'button', class: 'big-btn primary', id: 'btn-scan-now', onclick: () => runOcr(ctx, rerender) }, icon('camera', 30), h('span', {}, sc.files.length > 1 ? 'Scan all photos now' : 'Scan text now')),
    more ? h('div', { class: 'row-wrap', id: 'add-more' },
      button('Add detail photo', { id: 'btn-add-camera', onclick: () => addCam.click() }),
      button('Add from photos', { id: 'btn-add-pick', onclick: () => addPick.click() })) : null,
    addCam, addPick,
    h('button', { type: 'button', class: 'big-btn', id: 'btn-iphone-ocr', onclick: () => { sc.phase = 'paste'; rerender(); } }, icon('image', 30), h('span', {}, 'Use iPhone text reader (more accurate)')),
    button('Cancel', { kind: 'ghost', id: 'btn-choose-cancel', onclick: () => { resetScan(); rerender(); } }));
}

// Step 2b: the iPhone's own reader puts the text in a box; the app then fills in the fields from it.
function paste(ctx, rerender) {
  const box = h('textarea', { class: 'inp', id: 'paste-text', rows: 7, 'aria-label': 'Receipt text', placeholder: 'Receipt text appears here', autocapitalize: 'off', spellcheck: 'false' });
  const detailBox = h('textarea', { class: 'inp', id: 'paste-detail', rows: 4, 'aria-label': 'Detailed receipt text (optional)', placeholder: 'Detailed receipt text (optional)', autocapitalize: 'off', spellcheck: 'false' });
  const err = h('p', { class: 'error', role: 'alert', id: 'paste-err', hidden: true });
  return h('div', { class: 'stack', id: 'paste-panel' },
    h('p', { class: 'lead' }, 'Let the iPhone read it'),
    photoButton(),
    h('ol', { class: 'small' },
      h('li', {}, 'Tap the box below, then tap Scan Text in the menu (or the camera icon above the keyboard). Point the camera at the slip and tap Insert.'),
      h('li', {}, 'Or touch and hold the text in the photo above, choose Select All, then Copy, and paste it here.')),
    box,
    h('p', { class: 'small' }, 'Optional: paste the detailed receipt text here to fill in what was bought.'),
    detailBox, err,
    button('Read this text', { kind: 'primary', id: 'btn-read-text', onclick: () => {
      const text = box.value.trim();
      if (text.length < 8) { err.textContent = 'Put the receipt text in the box first.'; err.hidden = false; return; }
      sc.text = text;
      sc.parsed = mergeReceipts([text], { cards: ctx.live.cards, txns: ctx.live.txns, today: ctx.today() });
      if (detailBox.value.trim().length >= 8) applyDetail(sc.parsed, [detailBox.value]);
      sc.form = null; sc.file = null; sc.phase = 'confirm'; rerender();
    } }),
    button('Scan with the built-in reader instead', { kind: 'ghost', id: 'btn-back-choose', onclick: () => { sc.phase = 'choose'; rerender(); } }),
    button('Cancel', { kind: 'ghost', id: 'btn-paste-cancel', onclick: () => { resetScan(); rerender(); } }));
}

function reading() {
  return h('div', { class: 'stack center', 'aria-live': 'polite' },
    h('p', { class: 'lead', id: 'ocr-label' }, 'Reading receipt'),
    h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Reading progress' }, h('div', { class: 'fill', id: 'ocr-bar', vars: { '--w': '5%' } })),
    h('p', { class: 'muted' }, 'This happens on your phone. The first read takes a few seconds longer.'));
}

function confirm(ctx, rerender) {
  const p = sc.parsed;
  const conf = p.confidence || {};
  const low = (k) => conf[k] === 'low' || conf[k] === 'none';
  const initial = sc.form || { merchant: p.merchant, amount: p.amount, date: p.date, cardId: p.cardId, category: p.category, channel: p.channel, note: '', items: p.items || '' };
  const form = txnForm(ctx, initial, { check: { merchant: low('merchant'), amount: low('amount'), date: low('date'), cardId: conf.cardId === 'low' || (low('cardId') && !initial.cardId), category: low('category'), channel: false }, idPrefix: 'sc' });
  form.el.addEventListener('input', () => { sc.form = form.values(); sc.dup = false; });
  form.el.addEventListener('change', () => { sc.form = form.values(); });
  const out = h('div', { class: 'stack' });
  if (sc.text) {
    out.append(h('p', { class: 'lead' }, 'Check what was read, then save.'));
  } else out.append(h('p', { class: 'lead' }, 'Fill in the purchase.'));
  if (sc.photo) {
    out.append(h('button', { type: 'button', class: 'photo-btn', id: 'sc-photo', 'aria-label': 'Receipt photo. Tap to enlarge.',
      onclick: () => sheet('Receipt photo', () => h('div', { class: 'photo-zoom' }, h('img', { src: sc.photo, alt: 'The receipt you took' }))) },
      h('img', { src: sc.photo, alt: '' }), h('span', { class: 'photo-hint' }, 'Tap to enlarge')));
  }
  if (p.shopMatched) {
    out.append(h('p', { class: 'small', id: 'shop-matched' }, p.rawMerchant ? `Shop matched to your saved "${p.merchant}". The receipt read as "${p.rawMerchant}".` : `Shop matches your saved "${p.merchant}".`));
  } else if ((p.shopOptions || []).length) {
    out.append(h('div', { class: 'cand', id: 'shop-cands' },
      h('p', { class: 'small' }, 'Is it one of your saved shops?'),
      h('div', { class: 'chips wrap', role: 'group', 'aria-label': 'Saved shops that look similar' },
        ...p.shopOptions.map((n, i) => h('button', { type: 'button', class: 'chip', id: `shop-cand-${i}`, onclick: () => {
          form.elements.merchant.value = n;
          form.el.dispatchEvent(new Event('input', { bubbles: true }));
        } }, n)))));
  }
  const cands = (p.candidates && p.candidates.amount) || [];
  // Shown when the amount needs a check, and also when it was trusted but the sen digits were read two ways.
  if ((conf.amount === 'low' && cands.length) || (cands.length > 1 && p.amount != null)) {
    const row = h('div', { class: 'cand', id: 'amt-cands' },
      h('p', { class: 'small' }, conf.amount === 'low' ? (cands.length > 1 ? 'The amount was read more than one way. Check against the photo.' : 'Check against the photo.') : 'The last digits were read two ways. The first is used. Tap the other if it matches the photo.'),
      h('div', { class: 'chips wrap', role: 'group', 'aria-label': 'Amounts that were read' },
        ...cands.map((v, i) => h('button', { type: 'button', class: 'chip', id: `amt-cand-${i}`, onclick: () => {
          form.elements.amount.value = v.toFixed(2);
          form.el.dispatchEvent(new Event('input', { bubbles: true }));
        } }, fmtRM(v)))));
    out.append(row);
  }

  if (p.cardNote === 'twin' && p.cardId) {
    const mine = ctx.live.cards.find((c) => c.id === p.cardId);
    const twin = ctx.live.cards.find((c) => c.id !== p.cardId && (c.last4 || []).some((x) => x.length === 4 && [...x].filter((ch, i) => ch !== p.last4[i]).length === 1));
    if (mine && twin) out.append(h('p', { class: 'small', id: 'twin-note' }, `Read as ${cardLabel(mine)}. ${cardLabel(twin)} differs by one digit, so check the card.`));
  }

  // digits found that match no card
  if (p.last4 && !p.cardId) {
    const cards = ctx.live.cards.filter((c) => c.status !== 'archived');
    const pickCard = select([['', 'Choose a card'], ...cards.map((c) => [c.id, cardLabel(c)])], '', { id: 'l4-card' });
    out.append(h('div', { class: 'panel inset', id: 'l4-panel' },
      h('p', {}, `The receipt shows a card ending ${p.last4}. It is not saved on any card yet.`),
      field('Save it to', pickCard),
      button(`Save ${p.last4} to a card`, { id: 'l4-save', kind: 'primary', onclick: async () => {
        if (!pickCard.value) { pickCard.focus(); return; }
        const c = ctx.state.cards.find((x) => x.id === pickCard.value);
        const last4 = Array.from(new Set([...(c.last4 || []), p.last4]));
        sc.form = { ...form.values(), cardId: c.id };
        sc.parsed = { ...p, cardId: c.id, confidence: { ...conf, cardId: 'high' } };
        await ctx.save('cards', { ...c, last4 });
        ctx.toast(`Saved ${p.last4} to ${c.name}.`);
      } })));
  }
  out.append(form.el);
  if (sc.text) {
    out.append(h('details', { class: 'raw' }, h('summary', {}, 'What was read'), h('pre', { text: maskDigits(sc.text) })));
  }
  const dupBox = h('div', { class: 'panel inset warn-box', id: 'dup-box', hidden: !sc.dup, role: 'alert' });
  const doSave = async (x) => {
    if (sc.saving) return;
    sc.saving = true;
    const before = recommend(ctx.state, { amount: x.amount, category: x.category, channel: x.channel, date: x.date });
    dropPhoto();
    const row = await ctx.db.save('txns', { ...x });
    await ctx.load();
    const earned = ctx.ledger.byTxn.get(row.id) || { reward: 0, estimated: false, splits: [] };
    const caps = capStatus(ctx.state, x.date).filter((c) => c.card.id === x.cardId);
    const best = before[0];
    sc.result = {
      row, earned: round2(earned.reward), estimated: earned.estimated, unknown: earned.unknown, caps,
      better: best && best.card.id !== x.cardId && (best.reward - earned.reward >= 0.01 || best.usedFirst)
        ? { name: best.card.name, gain: round2(best.reward - earned.reward), estimated: best.estimated, reason: best.usedFirst ? usedFirstReason(best.usedFirst) : '' } : null,
    };
    sc.phase = 'saved'; sc.saving = false; sc.dup = false; sc.form = null;
    rerender();
    ctx.requestSync();
  };
  const save = () => {
    const x = form.validate();
    if (!x) return;
    sc.form = x;
    const dup = ctx.live.txns.find((t) => t.date === x.date && t.cardId === x.cardId && Math.abs(t.amount - x.amount) < 0.005);
    if (dup && !sc.dup) {
      sc.dup = true;
      clear(dupBox);
      dupBox.hidden = false;
      dupBox.append(h('p', {}, h('strong', {}, 'Possible duplicate. '), `You already saved ${fmtRM(dup.amount)} on this card for ${fmtDate(dup.date)}${dup.merchant ? ' (' + dup.merchant + ')' : ''}.`),
        h('div', { class: 'row-end' }, button('Cancel', { kind: 'ghost', onclick: () => { sc.dup = false; dupBox.hidden = true; } }),
          button('Save anyway', { kind: 'primary', id: 'dup-confirm', onclick: () => doSave(x) })));
      dupBox.scrollIntoView({ block: 'center' });
      return;
    }
    doSave(x);
  };
  out.append(dupBox,
    h('div', { class: 'row-end' },
      button('Start over', { kind: 'ghost', id: 'sc-reset', onclick: () => { resetScan(); rerender(); } }),
      button('Save purchase', { kind: 'primary', id: 'sc-save', onclick: save })));
  return out;
}

function saved(ctx, rerender) {
  const r = sc.result;
  const row = r.row;
  return h('div', { class: 'stack', id: 'saved-panel', role: 'status' },
    h('div', { class: 'saved-head' }, icon('check', 28), h('h2', {}, 'Saved')),
    h('p', {}, `${row.merchant || 'Purchase'}, ${fmtRM(row.amount)} on ${ctx.cardName(row.cardId)}, ${fmtDate(row.date)}.`),
    h('div', { class: 'panel inset' },
      h('p', { class: 'big-line' }, 'Earned ', h('strong', { id: 'earned', text: fmtRM(r.earned) }), r.estimated ? ' (estimate)' : '', r.unknown ? ' (rate not set)' : ''),
      ...r.caps.map((c) => h('p', { class: 'muted cap-line' }, c.full ? `${c.label}: cap full, back ${fmtDate(addDays(c.end, 1))}.` : `${c.label}: ${fmtRM(c.used)} of ${fmtRM(c.cap)} ${c.unit === 'reward' ? 'reward' : 'spend'} used.`))),
    r.better ? h('div', { class: 'panel inset better', id: 'better' }, h('strong', {}, `A better card was ${r.better.name}`), h('span', {}, r.better.gain >= 0.01 ? ` (+${fmtRM(r.better.gain)}${r.better.estimated ? ', estimate' : ''}).` : '.'), r.better.reason ? h('p', { class: 'muted small', text: r.better.reason }) : null) : null,
    h('div', { class: 'row-end' },
      button('Done', { kind: 'ghost', id: 'sc-done', onclick: () => { resetScan(); ctx.go('now'); } }),
      button('Scan another', { kind: 'primary', id: 'sc-another', onclick: () => { resetScan(); rerender(); } })));
}

export function render(ctx) {
  if (sc.phase === 'saved' || sc.phase === 'error') resetScan(); // coming back to Scan starts fresh
  const el = h('div', { class: 'stack page' });
  const rerender = () => { clear(el); build(); };
  const build = () => {
    if (!ctx.live.cards.length && sc.phase === 'idle') {
      el.append(empty('Add a card first', 'Purchases are saved against a card. Add one, then scan.', button('Add a card', { kind: 'primary', onclick: () => { location.hash = '#/cards/new'; } })),
        idle(ctx, rerender));
      return;
    }
    if (sc.phase === 'idle') el.append(idle(ctx, rerender));
    else if (sc.phase === 'choose') el.append(choose(ctx, rerender));
    else if (sc.phase === 'paste') el.append(paste(ctx, rerender));
    else if (sc.phase === 'reading') el.append(reading());
    else if (sc.phase === 'confirm') el.append(confirm(ctx, rerender));
    else if (sc.phase === 'saved') el.append(saved(ctx, rerender));
    else if (sc.phase === 'error') el.append(h('div', { class: 'stack' }, h('p', { class: 'error', role: 'alert' }, sc.error),
      h('div', { class: 'row-end' }, button('Enter by hand', { onclick: () => { sc.parsed = blankParsed(ctx); sc.phase = 'confirm'; sc.form = null; rerender(); } }), button('Try again', { kind: 'primary', onclick: () => { resetScan(); rerender(); } }))));
  };
  build();
  return { el, title };
}
