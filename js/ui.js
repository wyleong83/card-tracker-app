// Shared widgets. All text goes through h() so it is never parsed as HTML.
import { h, icon, fmtDate } from './dom.js';
import { fmtRM, addDays } from './engine.js';

let uid = 0;
export const nextId = (p = 'f') => `${p}${++uid}`;

export function field(label, input, { hint, check, id } = {}) {
  const fid = id || nextId();
  if (input.id === '') input.id = fid;
  const lab = h('label', { class: 'lbl', for: input.id }, label, check ? h('span', { class: 'check-tag' }, 'Check') : null);
  const wrap = h('div', { class: 'field' + (check ? ' needs-check' : '') }, lab, input);
  if (hint) {
    const hid = nextId('hint');
    wrap.append(h('p', { class: 'hint', id: hid }, hint));
    input.setAttribute('aria-describedby', hid);
  }
  return wrap;
}

export function input(props = {}) { return h('input', { class: 'inp', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...props }); }
export function select(options, value, props = {}) {
  const s = h('select', { class: 'inp', ...props });
  for (const o of options) {
    const [v, text] = Array.isArray(o) ? o : [o, o];
    s.append(h('option', { value: v, selected: v === value }, text));
  }
  if (value !== undefined) s.value = value;
  return s;
}

// segmented control: radio group look
export function segmented(label, options, value, onChange) {
  const name = nextId('seg');
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const state = { value };
  const paint = () => wrap.querySelectorAll('button').forEach((b) => {
    const on = b.dataset.v === state.value;
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.classList.toggle('on', on);
  });
  for (const [v, text] of options) {
    wrap.append(h('button', {
      type: 'button', role: 'radio', 'data-v': v, name, class: 'seg-b',
      onclick: () => { state.value = v; paint(); onChange && onChange(v); },
    }, text));
  }
  paint();
  wrap.get = () => state.value;
  wrap.set = (v) => { state.value = v; paint(); };
  return wrap;
}

export function chips(label, options, value, onChange) {
  const wrap = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': label });
  const state = { value };
  const paint = () => wrap.querySelectorAll('button').forEach((b) => {
    const on = b.dataset.v === state.value;
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.classList.toggle('on', on);
  });
  for (const o of options) {
    wrap.append(h('button', { type: 'button', role: 'radio', class: 'chip', 'data-v': o,
      onclick: () => { state.value = o; paint(); onChange && onChange(o); } }, o));
  }
  paint();
  wrap.get = () => state.value;
  wrap.set = (v) => { state.value = v; paint(); const b = wrap.querySelector('[aria-checked="true"]'); if (b) b.scrollIntoView({ block: 'nearest', inline: 'center' }); };
  return wrap;
}

export function pill(text, kind = '') { return h('span', { class: 'pill ' + kind }, text); }
export function button(text, { kind = '', icon: ic, class: extra = '', ...rest } = {}) {
  if (typeof rest.onclick === 'function') { // a second tap while the first is still working does nothing
    const run = rest.onclick; let busy = false;
    rest.onclick = (e) => {
      if (busy) return;
      const r = run(e);
      if (r && typeof r.then === 'function') { busy = true; const free = () => { busy = false; }; r.then(free, (err) => { free(); throw err; }); }
    };
  }
  return h('button', { type: 'button', class: ['btn', kind, extra].filter(Boolean).join(' '), ...rest }, ic ? icon(ic, 20) : null, text);
}

export function empty(title, body, action) {
  return h('div', { class: 'empty' }, h('h3', { text: title }), body ? h('p', { text: body }) : null, action || null);
}

// Cap gauge: the signature element. State is words and icon as well as colour.
export function gauge(cap, opts = {}) {
  const pct = Math.max(0, Math.min(1, cap.pct));
  const state = cap.locked ? 'locked' : cap.full ? 'full' : pct >= 0.8 ? 'near' : 'ok';
  const unitText = cap.unit === 'reward' ? 'reward' : 'spend';
  const tag = cap.locked ? ['Locked', 'locked'] : cap.full ? ['Full', 'full'] : pct >= 0.8 ? ['Near cap', 'near'] : null;
  const g = h('div', { class: `gauge ${state}`, role: 'group', 'aria-label': `${cap.card.name}, ${cap.label}` },
    h('div', { class: 'gauge-head' },
      h('div', { class: 'gauge-title' }, opts.hideCard ? h('strong', { text: cap.label }) : h('strong', { text: cap.card.name }), opts.hideCard ? null : h('span', { class: 'muted', text: cap.label })),
      h('div', { class: 'gauge-tags' },
        tag ? h('span', { class: 'pill ' + tag[1] }, tag[1] === 'full' ? icon('x', 14) : tag[1] === 'near' ? icon('warn', 14) : null, tag[0]) : null,
        cap.estimated ? pill('estimate', 'est') : null)),
    h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': cap.cap, 'aria-valuenow': Math.min(cap.used, cap.cap),
      'aria-valuetext': `${fmtRM(cap.used)} of ${fmtRM(cap.cap)} ${unitText}${cap.full ? ', full' : ''}` },
    h('div', { class: 'fill', vars: { '--w': `${Math.round(pct * 100)}%` } })),
    h('div', { class: 'gauge-foot' },
      h('span', { text: `${fmtRM(cap.used)} of ${fmtRM(cap.cap)} ${unitText}` }),
      h('span', { class: 'muted', text: cap.noDay ? (cap.locked ? `Spend ${fmtRM(cap.toGo)} more to unlock. Statement day not set` : 'Statement day not set, so the reset date is unknown') : cap.locked ? `Spend ${fmtRM(cap.toGo)} more by ${fmtDate(cap.end)} to unlock` : cap.full ? `Back ${fmtDate(addDays(cap.end, 1))}` : cap.spendLeft != null ? `${fmtRM(cap.spendLeft)} spend left · resets ${fmtDate(addDays(cap.end, 1))}` : `Resets ${fmtDate(addDays(cap.end, 1))}` })));
  return g;
}

export function bars(rows, { max, format = (v) => fmtRM(v) } = {}) {
  const top = max || Math.max(1, ...rows.map((r) => r.value));
  return h('ul', { class: 'bars' }, rows.map((r) => h('li', {},
    h('div', { class: 'bars-top' }, h('span', { text: r.label }), h('span', { class: 'num', text: format(r.value) })),
    h('div', { class: 'bar thin', 'aria-hidden': 'true' }, h('div', { class: 'fill', vars: { '--w': `${Math.round((r.value / top) * 100)}%`, '--c': r.color || '' } })))));
}

// Modal sheet using <dialog>. build(close) returns the body element(s).
export function sheet(title, build, { onClose } = {}) {
  const dlg = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' });
  const close = (result) => { dlg.dataset.result = result === undefined ? '' : String(result); dlg.close(); };
  const head = h('div', { class: 'sheet-head' },
    h('h2', { id: 'sheet-title', text: title }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x')));
  dlg.append(head, h('div', { class: 'sheet-body' }, build(close)));
  dlg.addEventListener('close', () => { dlg.remove(); document.body.classList.remove('modal-open'); onClose && onClose(dlg.dataset.result); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  document.body.classList.add('modal-open');
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  return { close, el: dlg };
}

export function confirmSheet({ title, body, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    sheet(title, (close) => h('div', { class: 'stack' },
      ...[].concat(body).map((p) => h('p', { text: p })),
      h('div', { class: 'row-end' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => close('no') }, cancel),
        h('button', { type: 'button', class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { answered = true; close('yes'); } }, ok))),
    { onClose: () => resolve(answered) });
  });
}

export function parseMoney(s) {
  const t = String(s == null ? '' : s).replace(/[^\d.,-]/g, '').replace(/,/g, '');
  if (t === '' || t === '-' || t === '.') return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}
export const fmtInput = (n) => (n == null ? '' : String(Math.round(n * 1e6) / 1e6));
