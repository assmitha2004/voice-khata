// The customer's private page (/c/<token>): balance, history and a Pay by UPI button. No login: the token in the URL is the access.
import { makeT } from './i18n.js';
import { formatPaise, shortDate } from './lib.js';

const LANG_KEY = 'vk.lang';
let lang = 'en';
try { lang = localStorage.getItem(LANG_KEY) || (navigator.language?.startsWith('ta') ? 'ta' : 'en'); } catch { lang = navigator.language?.startsWith('ta') ? 'ta' : 'en'; }
const t = makeT(() => lang);
const token = location.pathname.split('/')[2] ?? '';
const app = document.getElementById('app');
let data = null;
let failure = null; // 'bad' | 'offline' | null

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid !== false && kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el; // text only ever goes in as text nodes: shop and customer names can't inject markup
}

function setLang(code) {
  lang = code;
  try { localStorage.setItem(LANG_KEY, code); } catch { /* private mode */ }
  render();
}

function langSwitch() {
  return h('div', { class: 'lang-switch', role: 'group', 'aria-label': 'Language / மொழி' },
    [['en', 'English'], ['ta', 'தமிழ்']].map(([code, label]) =>
      h('button', { type: 'button', class: lang === code ? 'on' : '', 'aria-pressed': lang === code ? 'true' : 'false', lang: code, onclick: () => setLang(code) }, label)));
}

/** Each entry's effect on the balance, from consecutive running balances (credits add, payments subtract, corrections undo). */
function withDeltas(entries) {
  let prev = 0;
  return [...entries].sort((a, b) => a.id - b.id).map((e) => { const delta = e.runningBalancePaise - prev; prev = e.runningBalancePaise; return { ...e, delta }; });
}

function renderBalance() {
  const due = data.balancePaise;
  const shop = data.shop.name;
  return h('div', { class: 'summary' },
    h('div', { class: 'label' }, due > 0 ? t('custYouOwe', { shop }) : shop),
    h('div', { class: 'big' }, due > 0 ? formatPaise(due) : formatPaise(Math.abs(due))),
    due === 0 && h('div', { class: 'label' }, t('custAllClear')),
    due < 0 && h('div', { class: 'label' }, t('custAdvance', { amount: formatPaise(-due), shop })));
}

function renderPay() {
  if (data.balancePaise <= 0) return null;
  return data.upiLink
    ? h('div', { class: 'card' },
        h('a', { class: 'btn primary pay-btn', href: data.upiLink }, t('custPayBtn', { amount: formatPaise(data.balancePaise) })),
        h('p', { class: 'empty' }, t('custPayHint')))
    : h('div', { class: 'card' }, h('p', { class: 'empty' }, t('custNoUpi')));
}

function renderHistory() {
  const rows = withDeltas(data.entries).reverse(); // newest first
  return [
    h('h2', {}, t('history')),
    rows.length
      ? h('ul', { class: 'list' }, rows.map((e) => {
          const label = e.kind === 'reversal' ? t('correction') : t(e.kind);
          return h('li', { class: 'entry' + (e.reversed ? ' struck' : '') },
            h('span', { class: 'what' }, label, e.note ? ` · ${e.note}` : '', e.reversed && h('span', { class: 'tag' }, t('corrected'))),
            h('span', { class: 'amt ' + (e.delta > 0 ? 'due' : 'paid') }, (e.delta >= 0 ? '+' : '−') + formatPaise(Math.abs(e.delta))),
            h('span', { class: 'when' }, shortDate(e.createdAt, lang)),
            h('span', { class: 'run' }, `${t('balance')} ${formatPaise(e.runningBalancePaise)}`));
        }))
      : h('p', { class: 'empty' }, t('noEntries')),
  ];
}

function render() {
  document.documentElement.lang = lang;
  const top = h('div', { class: 'top' }, h('h1', {}, data ? data.customer.name : 'Khata'), langSwitch());
  let body;
  if (failure === 'bad') body = h('p', { class: 'empty' }, t('custBadLink'));
  else if (failure === 'offline') body = [h('p', { class: 'empty' }, t('custOffline')), h('button', { class: 'btn', type: 'button', onclick: load }, t('custRetry'))];
  else if (!data) body = h('p', { class: 'empty' }, t('custLoading'));
  else body = [renderBalance(), renderPay(), renderHistory(), h('p', { class: 'empty' }, t('custPrivate'))];
  app.replaceChildren(top, ...[body].flat().flat().filter(Boolean));
  document.title = data ? `${data.shop.name} · Khata` : 'Khata';
}

async function load() {
  failure = null;
  render();
  try {
    const res = await fetch(`/api/public/${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (res.status === 404 || res.status === 400) failure = 'bad';
    else if (!res.ok) failure = 'offline';
    else data = await res.json();
  } catch { failure = 'offline'; }
  render();
}

load();
