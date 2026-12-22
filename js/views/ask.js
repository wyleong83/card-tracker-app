import { h, clear, fmtDate } from '../dom.js';
import { answerLocal, answerFor, buildContext, buildRecordsContext, buildResearchContext } from '../localask.js';
import { fmtRM } from '../engine.js';
import { localFacts, isPlainPick } from '../facts.js';
import { parseQuestion } from '../parse.js';
import { button, pill, input } from '../ui.js';

export const title = 'Ask';
export const volatile = true;
const msgs = [];
let repaint = () => {}; // always the conversation now on screen, so a late reply lands there
let busy = false;

const SUGGEST = ['RM300 shoes on Shopee tomorrow', 'When are my statements and bills due?', 'Where should I spend this month?', 'How much cap is left?', 'What rebate did I miss?', 'What are the perks and annual fees of my cards?', 'Research the best cashback card in Malaysia'];

function verdictBubble(v, label) {
  const best = v.best;
  return h('div', { class: 'bubble bot verdict' },
    h('div', { class: 'bubble-label' }, pill(label, label === 'Offline answer' ? 'off' : 'ok')),
    h('p', { class: 'verdict-head', text: v.headline }),
    v.detail ? h('p', { text: v.detail }) : null,
    v.reason ? h('p', { class: 'muted small', text: v.reason }) : null,
    h('p', { class: 'muted small', text: `For ${v.parsed.category.toLowerCase()}, ${{ store: 'in store', online: 'online', auto: 'by auto-debit' }[v.parsed.channel]}, ${fmtDate(v.parsed.date, true)}.` }),
    v.ranking.length > 1 ? h('ul', { class: 'list tight' }, v.ranking.slice(1, 3).map((r) => h('li', { class: 'row' }, h('span', { class: 'grow', text: r.card.name }), h('span', { class: 'num', text: fmtRM(r.reward) + (r.estimated ? ' est.' : '') })))) : null,
    v.skip.length ? h('p', { class: 'muted small', text: `Cap full: ${v.skip.join(', ')}.` }) : null,
    best && best.unknown ? h('p', { class: 'muted small' }, 'A rate is missing for this card.') : null);
}

export function render(ctx) {
  const el = h('div', { class: 'ask-page' });
  const log = h('div', { class: 'chat', id: 'chat', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  const paint = () => {
    clear(log);
    if (!msgs.length) {
      log.append(h('div', { class: 'chat-empty' },
        h('p', { class: 'lead' }, 'Ask which card to use, or about caps, due dates, fees and spending. Common questions are answered on your phone at once. Gemini takes the rest.'),
        ctx.configured() && ctx.online ? null : h('p', { class: 'muted' }, 'Gemini is not reachable now. Answers come from your saved rules.'),
        h('div', { class: 'chips wrap' }, SUGGEST.map((s) => h('button', { type: 'button', class: 'chip', onclick: () => send(s) }, s)))));
    }
    for (const m of msgs) {
      if (m.role === 'user') log.append(h('div', { class: 'bubble user', text: m.text }));
      else if (m.kind === 'verdict') log.append(verdictBubble(m.verdict, m.label));
      else log.append(h('div', { class: 'bubble bot' + (m.error ? ' err' : '') }, m.label ? h('div', { class: 'bubble-label' }, pill(m.label, m.error ? 'err' : 'ok')) : null, h('p', { text: m.text }), (m.sources && m.sources.length) ? h('ul', { class: 'sources small', 'aria-label': 'Sources' }, m.sources.map((x) => h('li', {}, h('a', { href: x.uri, target: '_blank', rel: 'noopener noreferrer', text: x.title })))) : null));
      if (m.more && !busy && ctx.configured() && ctx.online) log.append(h('button', { type: 'button', class: 'chip ask-more', onclick: () => { const q = m.more; m.more = ''; send(q, true); } }, 'Ask Gemini too'));
    }
    if (busy) log.append(h('div', { class: 'bubble bot' }, h('p', { class: 'muted', id: 'thinking' }, 'Thinking')));
    log.scrollTop = log.scrollHeight;
  };
  const field = input({ id: 'ask-input', placeholder: 'e.g. RM250 groceries on Saturday', 'aria-label': 'Your question', enterkeyhint: 'send', autocapitalize: 'sentences' });

  repaint = paint;

  async function send(text, gemini = false) {
    text = String(text || '').trim();
    if (!text || busy) return;
    field.value = '';
    const today = ctx.today();
    if (!gemini) {
      msgs.push({ role: 'user', text });
      // Settled on the phone when it can be: instant, works offline, and leaves the free Gemini quota alone.
      const fact = localFacts(ctx.state, text, today);
      if (fact) { msgs.push({ role: 'bot', kind: 'text', label: 'From your phone', text: fact.text, more: text }); repaint(); return; }
      const guess = parseQuestion(text, today);
      if (isPlainPick(text, guess) && ctx.live.cards.some((c) => c.status === 'active')) {
        msgs.push({ role: 'bot', kind: 'verdict', verdict: answerFor(ctx.state, guess), label: 'From your rules', more: text }); repaint(); return;
      }
    }
    busy = true; repaint();
    const local = (note) => {
      if (!isPlainPick(text, parseQuestion(text, today))) {
        msgs.push({ role: 'bot', kind: 'text', label: 'Offline answer', text: `${note ? note + ' ' : ''}This question needs Gemini. On the phone I can tell you which card to use, your caps, due dates, fees, and what you spent this month or last month.` });
        return;
      }
      const v = answerLocal(ctx.state, text, today);
      msgs.push({ role: 'bot', kind: 'verdict', verdict: v, label: 'Offline answer' });
      if (note) msgs.push({ role: 'bot', kind: 'text', text: note });
    };
    try {
      if (!ctx.configured()) local('Connect your sheet in Settings to also ask Gemini.');
      else if (!navigator.onLine) local();
      else {
        let parsed; let scope = '';
        try {
          const p = await ctx.sync.ask('parse', text, { today }); scope = p.scope;
          if (p.scope === 'records') {
            const a = await ctx.sync.ask('records', text, buildRecordsContext(ctx.state, today));
            msgs.push({ role: 'bot', kind: 'text', label: a.provider === 'claude' ? 'Claude Haiku' : 'Gemini', text: a.text });
            busy = false; repaint(); return;
          }
          if (p.scope === 'research') {
            // Only card names and banks leave the phone for a web search. No purchases, no amounts.
            const a = await ctx.sync.ask('research', text, buildResearchContext(ctx.state, today));
            msgs.push({ role: 'bot', kind: 'text', label: `${a.provider === 'claude' ? 'Claude Haiku' : 'Gemini'}${a.general ? ', not live' : ' web search'}`, text: a.text, sources: a.sources || [] });
            busy = false; repaint(); return;
          }
          if (p.scope === 'other') { msgs.push({ role: 'bot', kind: 'text', label: 'Gemini', text: p.refusal }); busy = false; repaint(); return; }
          parsed = { amount: p.amount, category: p.category, channel: p.channel, date: p.date };
        } catch (e) {
          if (scope === 'research' || scope === 'records') msgs.push({ role: 'bot', kind: 'text', error: true, label: 'AI unavailable', text: `${e.message} This question needs an AI answer, so there is no offline one. Add a Claude backup key under Card app > Set Claude key (backup) to keep answering when Gemini is busy.` });
          else local(`Gemini was not available: ${e.message}`);
          busy = false; repaint(); return;
        }
        const v = answerFor(ctx.state, parsed);
        msgs.push({ role: 'bot', kind: 'verdict', verdict: v, label: 'From your rules' });
        repaint();
        try {
          const a = await ctx.sync.ask('answer', text, buildContext(ctx.state, parsed, today));
          msgs.push({ role: 'bot', kind: 'text', label: 'Gemini', text: a.text });
        } catch (e) {
          msgs.push({ role: 'bot', kind: 'text', label: 'Gemini unavailable', error: true, text: `${e.message} The answer above is from your own rules.` });
        }
      }
    } catch (e) {
      msgs.push({ role: 'bot', kind: 'text', error: true, label: 'Error', text: e.message || 'Something went wrong.' });
    }
    busy = false; repaint();
  }

  const form = h('form', { class: 'ask-form', onsubmit: (e) => { e.preventDefault(); send(field.value); } },
    h('label', { class: 'visually-hidden', for: 'ask-input' }, 'Your question'), field,
    h('button', { type: 'submit', class: 'btn primary', id: 'ask-send', 'aria-label': 'Send' }, 'Send'));
  el.append(log, form);
  paint();
  void button;
  return { el, title };
}
