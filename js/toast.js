import { h, clear } from './dom.js';

// One toast at a time, with an optional action such as Undo.
export const toastHost = {
  el: h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' }),
  timer: null,
  show(message, { label, onAction, ms = 6000 } = {}) {
    clearTimeout(this.timer);
    clear(this.el);
    const t = h('div', { class: 'toast' }, h('span', { text: message }),
      label ? h('button', { type: 'button', class: 'toast-act', onclick: () => { this.hide(); onAction && onAction(); } }, label) : null);
    this.el.append(t);
    this.timer = setTimeout(() => this.hide(), ms);
  },
  hide() { clearTimeout(this.timer); clear(this.el); },
};
