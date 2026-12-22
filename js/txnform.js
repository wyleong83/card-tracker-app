import { h } from './dom.js';
import { CATEGORIES } from './engine.js';
import { field, input, select, segmented, parseMoney } from './ui.js';
import { scrub } from './safe.js';
import { normaliseItemsText, parseItemLines, itemsSum } from './items.js';

// The card name with the last four digits beside it, so two cards of one bank are easy to tell apart.
export const cardLabel = (c) => { const l4 = (c.last4 || []).filter(Boolean); return l4.length ? `${c.name} \u00b7\u00b7\u00b7\u00b7${l4.join(', ')}` : c.name; };

const CHANNELS = [['store', 'In store'], ['online', 'Online'], ['auto', 'Auto-debit']];

// Shared by Scan (confirm) and Log (edit). `check` marks fields the reader was unsure about.
export function txnForm(ctx, v, { check = {}, idPrefix = 'tf' } = {}) {
  const cards = ctx.live.cards.filter((c) => c.status !== 'archived' || c.id === v.cardId);
  const merchant = input({ id: `${idPrefix}-merchant`, value: v.merchant || '', autocapitalize: 'words', placeholder: 'Shop name' });
  const amount = input({ id: `${idPrefix}-amount`, inputmode: 'decimal', value: v.amount == null ? '' : Number(v.amount).toFixed(2), placeholder: '0.00' });
  const date = input({ id: `${idPrefix}-date`, type: 'date', value: v.date || (v.id ? '' : ctx.today()) });
  const card = select([['', 'Choose a card'], ...cards.map((c) => [c.id, c.status === 'archived' ? `${cardLabel(c)} (archived)` : c.status === 'paused' ? `${cardLabel(c)} (paused)` : cardLabel(c)])], v.cardId || '', { id: `${idPrefix}-card` });
  const cat = select(CATEGORIES, v.category || 'Other', { id: `${idPrefix}-category` });
  const chan = segmented('How you paid', CHANNELS, v.channel || 'store');
  const note = input({ id: `${idPrefix}-note`, value: v.note || '', placeholder: 'Optional', autocapitalize: 'sentences' });
  const items = h('textarea', { class: 'inp', id: `${idPrefix}-items`, rows: 4, autocapitalize: 'off', spellcheck: 'false', placeholder: 'One item per line, e.g. 2 x Teh Tarik 10.00', 'aria-label': 'Items' });
  items.value = v.items || '';
  const itemsNote = h('p', { class: 'muted small', id: `${idPrefix}-items-note`, hidden: true });
  const paintItems = () => {
    const list = parseItemLines(items.value);
    const sum = itemsSum(list);
    const amt = parseMoney(amount.value);
    itemsNote.hidden = !list.length;
    itemsNote.textContent = list.length ? `${list.length} item${list.length === 1 ? '' : 's'}, adding up to RM ${sum.toFixed(2)}${amt > 0 && Math.abs(amt - sum) > 0.05 ? ` (the amount above is RM ${amt.toFixed(2)}; tax, service charge or a missed line can explain the gap)` : ''}.` : '';
  };
  items.addEventListener('input', paintItems); amount.addEventListener('input', paintItems);
  paintItems();
  const errs = h('p', { class: 'error', role: 'alert', id: `${idPrefix}-err`, hidden: true });
  const el = h('div', { class: 'stack form' },
    field('Shop', merchant, { check: check.merchant }),
    h('div', { class: 'grid2' }, field('Amount (RM)', amount, { check: check.amount }), field('Date', date, { check: check.date || (v.id && !v.date) })),
    field('Card', card, { check: check.cardId }),
    field('Category', cat, { check: check.category }),
    h('div', { class: 'field' + (check.channel ? ' needs-check' : '') }, h('span', { class: 'lbl' }, 'Paid ', check.channel ? h('span', { class: 'check-tag' }, 'Check') : null), chan),
    field('Items', items, { hint: v.items ? 'Best guess from the detailed receipt. Fix anything that is wrong.' : 'Optional. Add a detailed receipt photo to fill this in.' }),
    itemsNote,
    field('Note', note),
    errs);
  const api = {
    el,
    elements: { merchant, amount, date, card, cat, chan, note, items },
    values() {
      return { merchant: scrub(merchant.value).trim(), amount: parseMoney(amount.value), date: date.value, cardId: card.value, category: cat.value, channel: chan.get(), note: scrub(note.value).trim(), items: normaliseItemsText(items.value) };
    },
    validate() {
      const x = api.values();
      let msg = '';
      if (!(x.amount > 0)) msg = 'Enter the amount, more than zero.';
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date)) msg = 'Choose the date of the purchase.';
      else if (!x.cardId) msg = 'Choose which card you used.';
      errs.textContent = msg;
      errs.hidden = !msg;
      return msg ? null : x;
    },
  };
  return api;
}
