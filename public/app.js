// Voice Khata — shopkeeper app. Plain ES modules, no framework, no build step.
// All user/server text is inserted with textContent (via h()), never innerHTML.

import { rupeesToPaise, paiseToInput, formatPaise, niceName, newKey, shortDate, portionPaise, spokenRupees, yesNo, spokenDigits, isStop } from './lib.js';
import { makeT } from './i18n.js';
import { startRecording } from './recorder.js';
import { pinInfo, setPin, clearPin, checkPin, validPin } from './pin.js';

const LS = { token: 'vk.token', lang: 'vk.lang', queue: 'vk.queue', speak: 'vk.speak', lockAfter: 'vk.lockAfter', handsFree: 'vk.handsFree', pace: 'vk.pace' };
const state = {
  token: localStorage.getItem(LS.token),
  lang: localStorage.getItem(LS.lang) || (navigator.language?.startsWith('ta') ? 'ta' : 'en'),
  shop: null,
  customers: [],
  detail: null,          // { customer, entries } for the open customer
  queue: JSON.parse(localStorage.getItem(LS.queue) || '[]'), // confirmed entries waiting for network
  listening: false, busy: false, live: '', micMsg: '',
  serverSpeech: false,   // true: record audio and transcribe on our server (Sarvam or IndicConformer)
  demo: null,            // the public demo shop's key, when this server seeds one (GET /api/demo)
  demoAsked: false,      // asked for it once; no demo on a real shopkeeper's own install
  sheet: null,           // the draft being confirmed
  speakAnswers: localStorage.getItem(LS.speak) === '1', // read answers aloud (shopkeeper's choice)
  handsFree: localStorage.getItem(LS.handsFree) !== '0', // after a mic entry is read back, listen for sari / venda (on unless turned off)
  voiceMode: false,
  pace: Number(localStorage.getItem(LS.pace)) || 0.8, // how fast replies are spoken (0.8 = slow and clear)      // end-to-end voice: after every turn the mic opens again by itself, until "போதும்"
  locked: !!pinInfo(),   // PIN lock: locked when the app opens, and after being left alone
  lockAfter: Number(localStorage.getItem(LS.lockAfter)) || 5, // minutes
  pinForm: null,         // Settings: 'set' | 'change' | 'remove'
};
const t = makeT(() => state.lang);
const $app = document.getElementById('app');
/** Append children to the app, skipping null/false (native append would print "null"). */
const mount = (...kids) => $app.append(...kids.filter((k) => k != null && k !== false));

// ---------- tiny DOM helper ----------

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

// ---------- API ----------

class NetError extends Error {}

/** Download a file that needs the shop key (so a plain link won't do): fetch it, then save it. */
async function download(path) {
  try {
    const res = await fetch(path, { headers: { authorization: `Bearer ${state.token}` } });
    if (!res.ok) throw new Error(res.statusText);
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'voice-khata';
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast(t('downloaded', { name }));
  } catch (e) {
    toast(t('error', { msg: e.message || t('offline') }));
  }
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(state.token ? { authorization: `Bearer ${state.token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new NetError(t('offline'));
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(json.error?.message || res.statusText);
    e.status = res.status;
    e.code = json.error?.code;
    e.customerIds = json.error?.customerIds;
    throw e;
  }
  return json;
}
const retryable = (e) => e instanceof NetError || e.status >= 500;

// ---------- data ----------

async function refresh() {
  if (!state.token) return render();
  try {
    const [s, c] = await Promise.all([api('GET', '/api/shop'), api('GET', '/api/customers')]);
    state.shop = s.shop;
    state.serverSpeech = !!s.features?.serverSpeech;
    state.serverVoice = !!s.features?.serverVoice;
    state.smartReplies = !!s.features?.smartReplies;
    state.customers = c.customers;
    const m = /^#\/c\/(\d+)$/.exec(location.hash);
    state.detail = m ? await api('GET', `/api/customers/${m[1]}`) : null;
  } catch (e) {
    if (e.status === 401) return logout(false);
    if (!(e instanceof NetError)) toast(t('error', { msg: e.message }));
  }
  render();
}

function saveQueue() { localStorage.setItem(LS.queue, JSON.stringify(state.queue)); }

let flushing = false;
async function flushQueue() {
  if (flushing || !state.queue.length || !state.token) return;
  flushing = true;
  let changed = false;
  try {
    for (const item of [...state.queue]) {
      const { customerName, ...body } = item;
      try {
        await api('POST', '/api/entries', body); // same idempotencyKey: safe to resend any number of times
      } catch (e) {
        if (retryable(e)) break;
        toast(t('error', { msg: `${customerName} ${formatPaise(body.amountPaise)}: ${e.message}` }));
      }
      state.queue = state.queue.filter((q) => q.idempotencyKey !== item.idempotencyKey);
      saveQueue();
      changed = true;
    }
  } finally {
    flushing = false;
  }
  if (changed) refresh();
}

// ---------- navigation ----------

const go = (path) => { location.hash = '#' + path; };
window.addEventListener('hashchange', () => { state.detail = null; render(); refresh(); });

function render() {
  document.documentElement.lang = state.lang;
  $app.replaceChildren();
  if (!state.token) return renderSetup();
  const route = location.hash.slice(1) || '/';
  const m = /^\/c\/(\d+)$/.exec(route);
  if (m) renderCustomer(Number(m[1]));
  else if (route === '/settings') renderSettings();
  else renderHome();
  if (route !== '/settings') renderDock();
  if (state.locked) showLock();
}

function header(title, back = false) {
  return h('header', { class: 'top' },
    back && h('button', { class: 'icon-btn', 'aria-label': t('back'), onclick: () => history.length > 1 ? history.back() : go('/') }, '←'),
    h('h1', {}, title),
    // Both languages shown; the one in use is highlighted. Tap the one you want.
    h('div', { class: 'lang-switch', role: 'group', 'aria-label': 'Language / மொழி' },
      [['ta', 'தமிழ்'], ['en', 'English']].map(([code, label]) =>
        h('button', { class: state.lang === code ? 'on' : '', 'aria-pressed': state.lang === code ? 'true' : 'false', lang: code,
          onclick: () => setLang(code) }, label))),
    state.token && !back && h('button', { class: 'icon-btn', 'aria-label': t('settings'), onclick: () => go('/settings') }, '⚙'));
}

function setLang(code) {
  if (state.lang === code) return;
  state.lang = code;
  localStorage.setItem(LS.lang, state.lang);
  render();
  if (state.sheet) renderSheet();
}

function balanceAmt(p) {
  if (p === 0) return h('span', { class: 'amt zero' }, t('settled'));
  return h('span', { class: 'amt ' + (p > 0 ? 'due' : 'paid') }, formatPaise(Math.abs(p)) + (p < 0 ? ` ${t('advance')}` : ''));
}

function pendingBanner() {
  return state.queue.length ? h('div', { class: 'pending' }, t('pending', { n: state.queue.length })) : null;
}

// ---------- screens ----------

function renderHome() {
  const total = state.customers.reduce((a, c) => a + Math.max(0, c.balancePaise), 0);
  mount(
    header(state.shop?.name ?? 'Voice Khata'),
    h('div', { class: 'summary' }, h('div', { class: 'label' }, t('totalDue')), h('div', { class: 'big' }, formatPaise(total))),
    pendingBanner(),
    h('h2', {}, t('customers')),
    state.customers.length
      ? h('ul', { class: 'list' }, state.customers.map((c) => h('li', {},
          h('button', { class: 'row', onclick: () => go(`/c/${c.id}`) },
            h('span', { class: 'name' }, c.name,
              (c.phone || c.lastEntryAt) && h('span', { class: 'sub' }, [showMobile(c.phone), c.lastEntryAt && shortDate(c.lastEntryAt, state.lang)].filter(Boolean).join(' · '))),
            balanceAmt(c.balancePaise)))))
      : h('p', { class: 'empty' }, t('noCustomers')),
  );
}

function renderCustomer(id) {
  const d = state.detail;
  if (!d || d.customer.id !== id) { mount(header('…', true)); return; }
  const c = d.customer;
  const byId = new Map(d.entries.map((e) => [e.id, e]));
  const delta = (e) => {
    if (e.kind === 'credit') return e.amountPaise;
    if (e.kind === 'payment') return -e.amountPaise;
    return byId.get(e.reversesEntryId)?.kind === 'payment' ? e.amountPaise : -e.amountPaise;
  };
  mount(
    header(c.name, true),
    h('div', { class: 'addr' }, c.phone ? h('a', { href: 'tel:' + c.phone }, '📞 ' + showMobile(c.phone)) : '',
      h('button', { class: 'link-btn', onclick: () => editPhone(c) }, c.phone ? t('editPhone') : t('addPhone'))),
    h('div', { class: 'summary' }, h('div', { class: 'label' }, t('balance')), h('div', { class: 'big' }, formatPaise(c.balancePaise))),
    pendingBanner(),
    h('div', { class: 'actions' },
      h('button', { class: 'btn credit grow', onclick: () => openManual(c, 'credit') }, t('addCredit')),
      h('button', { class: 'btn payment grow', onclick: () => openManual(c, 'payment') }, t('addPayment'))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn grow', onclick: () => openCustomerBill(c) }, '🧾 ', t('sendBill')),
      h('button', { class: 'btn grow', onclick: () => shareCustomer(c) }, '↗ ', t('share'))),
    h('h2', {}, t('history')),
    d.entries.length
      ? h('ul', { class: 'list' }, d.entries.map((e) => {
          const dlt = delta(e);
          const label = e.kind === 'reversal' ? t('correction') : t(e.kind);
          return h('li', { class: 'entry' + (e.reversed ? ' struck' : '') },
            h('span', { class: 'what' }, label, e.note ? ` · ${e.note}` : '',
              e.appliesToEntryId && byId.get(e.appliesToEntryId) && !e.note ? ` · ${t('lineFor', { item: itemOr(byId.get(e.appliesToEntryId).note), amount: formatPaise(byId.get(e.appliesToEntryId).amountPaise) })}` : '',
              e.reversed && h('span', { class: 'tag' }, t('corrected'))),
            h('span', { class: 'amt ' + (dlt > 0 ? 'due' : 'paid') }, (dlt > 0 ? '+' : '−') + formatPaise(Math.abs(dlt))),
            h('span', { class: 'when' }, shortDate(e.createdAt, state.lang)),
            h('span', { class: 'run' }, `${t('balance')} ${formatPaise(e.runningBalancePaise)}`),
            e.kind !== 'reversal' && !e.reversed && h('button', { class: 'link-btn', onclick: () => confirmUndo(e) }, t('undo')));
        }))
      : h('p', { class: 'empty' }, t('noEntries')),
  );
}

function renderSettings() {
  mount(
    header(t('settings'), true),
    h('div', { class: 'card' },
      h('h2', {}, state.shop?.name ?? ''),
      state.shop?.upiVpa && h('p', {}, `UPI: ${state.shop.upiVpa}`),
      h('p', {}, t('yourKey')),
      h('div', { class: 'key' }, state.token),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: async (ev) => { await navigator.clipboard?.writeText(state.token); ev.target.textContent = t('copied'); } }, t('copy')))),
    h('div', { class: 'card' },
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: state.speakAnswers || undefined, onchange: (ev) => {
          state.speakAnswers = ev.target.checked;
          localStorage.setItem(LS.speak, state.speakAnswers ? '1' : '0');
        } }),
        ' ', t('speakSetting')),
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: state.handsFree || undefined, onchange: (ev) => {
          state.handsFree = ev.target.checked;
          localStorage.setItem(LS.handsFree, state.handsFree ? '1' : '0');
        } }),
        ' ', t('handsFreeSetting')),
      h('div', { class: 'field' },
        h('div', { class: 'label' }, t('voiceSpeed')),
        h('div', { class: 'chips' }, [[0.7, 'speedSlower'], [0.8, 'speedSlow'], [0.9, 'speedMedium'], [1, 'speedNormal']].map(([v, k]) =>
          h('button', { class: 'chip' + (state.pace === v ? ' sel' : ''), type: 'button', 'data-voice': '1', onclick: () => {
            state.pace = v;
            localStorage.setItem(LS.pace, String(v));
            render();
            speak(t('speedSample'));
          } }, t(k)))))),
    pinCard(),
    // Keep a copy of the records anywhere (phone, Google Drive, email), or open them in Excel.
    h('div', { class: 'card' },
      h('h2', {}, t('yourRecords')),
      h('p', { class: 'hint' }, t('recordsHint')),
      h('div', { class: 'actions wrap' },
        h('button', { class: 'btn primary', onclick: () => download('/api/export/backup.json') }, '⬇ ', t('downloadBackup')),
        h('button', { class: 'btn', onclick: () => download('/api/export/customers.csv') }, '⬇ ', t('excelCustomers')),
        h('button', { class: 'btn', onclick: () => download('/api/export/entries.csv') }, '⬇ ', t('excelEntries')))),
    h('div', { class: 'actions' }, h('button', { class: 'btn credit grow', onclick: () => logout(true) }, t('logout'))),
  );
}

// ---------- PIN lock ----------

let lastActive = Date.now();
let hiddenAt = 0;
for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, () => { lastActive = Date.now(); }, { capture: true, passive: true });
const lockDue = (since) => !!pinInfo() && !!state.token && !state.locked && Date.now() - since > state.lockAfter * 60_000;
setInterval(() => { if (lockDue(lastActive)) lock(); }, 15_000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && lockDue(hiddenAt)) lock();
});

function lock() {
  state.locked = true;
  state.voiceMode = false;
  if (state.listening) rec?.stop();
  if (recording) toggleServerMic();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  showLock();
}

/** Full-screen keypad over everything (an open card stays underneath, untouched, for after unlocking). */
function showLock() {
  document.getElementById('lock')?.remove();
  const info = pinInfo();
  if (!state.locked || !state.token || !info) { state.locked = false; return; }
  let typed = '', busy = false;
  const dots = h('div', { class: 'pin-dots', 'aria-hidden': 'true' });
  const msg = h('p', { class: 'pin-msg', role: 'alert' });
  const draw = () => dots.replaceChildren(...Array.from({ length: info.length }, (_, i) => h('span', { class: i < typed.length ? 'on' : '' })));
  const press = async (d) => {
    if (busy) return;
    if (d === 'del') typed = typed.slice(0, -1);
    else if (typed.length < info.length) typed += d;
    draw();
    if (typed.length < info.length) return;
    busy = true;
    const r = await checkPin(typed);
    busy = false;
    typed = '';
    draw();
    if (r.ok) {
      state.locked = false;
      lastActive = Date.now();
      el.remove();
      document.removeEventListener('keydown', onKey, true);
      return;
    }
    msg.textContent = r.waitMs > 0 ? t('pinWait', { sec: Math.ceil(r.waitMs / 1000) }) : t('pinWrong');
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
  };
  const onKey = (ev) => {
    if (!document.getElementById('lock')) return;
    ev.stopPropagation();
    if (/^\d$/.test(ev.key)) { ev.preventDefault(); press(ev.key); }
    else if (ev.key === 'Backspace') { ev.preventDefault(); press('del'); }
  };
  document.addEventListener('keydown', onKey, true);
  const key = (label, d, aria) => h('button', { class: 'pin-key', type: 'button', 'aria-label': aria ?? label, onclick: () => press(d) }, label);
  const el = h('div', { id: 'lock', class: 'lock', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('pinEnter') },
    h('div', { class: 'lock-inner' },
      h('div', { class: 'lock-shop' }, '🔒 ', state.shop?.name ?? 'Voice Khata'),
      h('h2', {}, t('pinEnter')),
      dots, msg,
      h('div', { class: 'pin-pad' },
        ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, d)),
        h('button', { class: 'pin-key small', type: 'button', onclick: () => {
          if (confirm(t('pinForgot'))) { document.removeEventListener('keydown', onKey, true); logout(false); }
        } }, t('pinForgotBtn')),
        key('0', '0'),
        key('⌫', 'del', t('pinDelete')))));
  draw();
  document.body.append(el);
}

function pinCard() {
  const info = pinInfo();
  const f = state.pinForm;
  const input = (name, label) => h('label', {}, label,
    h('input', { name, type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 6, pattern: '\\d{4,6}', required: true }));
  const form = f && h('form', {
    class: 'pin-form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const v = (n) => ev.target.elements[n]?.value ?? '';
      const say = (m) => { ev.target.querySelector('.hint').textContent = m; };
      if (f !== 'set') {
        const r = await checkPin(v('current'));
        if (!r.ok) return say(r.waitMs > 0 ? t('pinWait', { sec: Math.ceil(r.waitMs / 1000) }) : t('pinWrong'));
      }
      if (f === 'remove') { clearPin(); toast(t('pinRemoved')); }
      else {
        if (!validPin(v('pin'))) return say(t('pinRule'));
        if (v('pin') !== v('again')) return say(t('pinMismatch'));
        await setPin(v('pin'));
        toast(t('pinSaved'));
      }
      state.pinForm = null;
      render();
    },
  },
    f !== 'set' && input('current', t('pinCurrent')),
    f !== 'remove' && input('pin', t('pinNew')),
    f !== 'remove' && input('again', t('pinAgain')),
    h('p', { class: 'hint' }),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => { state.pinForm = null; render(); } }, t('cancel')),
      h('button', { class: 'btn primary grow', type: 'submit' }, f === 'remove' ? t('pinRemove') : t('pinSave'))));
  return h('div', { class: 'card' },
    h('h2', {}, '🔒 ', t('pinTitle')),
    h('p', { class: 'hint' }, info ? t('pinOnHint', { min: state.lockAfter }) : t('pinOffHint')),
    form || h('div', { class: 'actions wrap' },
      info
        ? [h('button', { class: 'btn', onclick: () => { state.pinForm = 'change'; render(); } }, t('pinChange')),
           h('button', { class: 'btn', onclick: () => { state.pinForm = 'remove'; render(); } }, t('pinRemove')),
           h('button', { class: 'btn', onclick: () => lock() }, t('pinLockNow'))]
        : h('button', { class: 'btn primary', onclick: () => { state.pinForm = 'set'; render(); } }, t('pinSet'))),
    info && !f && h('label', {}, t('pinAfter'), ' ',
      h('select', { onchange: (ev) => { state.lockAfter = Number(ev.target.value); localStorage.setItem(LS.lockAfter, String(state.lockAfter)); render(); } },
        [1, 2, 5, 15, 30].map((m) => h('option', { value: m, selected: m === state.lockAfter || undefined }, t('pinMinutes', { min: m }))))));
}

function renderSetup() {
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', {}, label, input), hint && h('div', { class: 'hint' }, hint));
  // Is this the public demo server? Asked once; if it is, offer the ready-made shop.
  if (!state.demoAsked) {
    state.demoAsked = true;
    fetch('/api/demo')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.token) { state.demo = d.token; render(); } })
      .catch(() => {});
  }
  mount(
    header('Voice Khata'),
    h('form', {
      class: 'card',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const f = ev.target.elements;
        try {
          const r = await api('POST', '/api/shops', { name: f.shop.value.trim(), upiVpa: f.upi.value.trim() || null });
          login(r.token);
        } catch (e) { toast(t('error', { msg: e.message })); }
      },
    },
      h('h2', {}, t('setupTitle')),
      field(t('shopName'), h('input', { name: 'shop', required: true, maxlength: 100, autocomplete: 'organization' })),
      field(t('upiId'), h('input', { name: 'upi', maxlength: 100, autocapitalize: 'off', inputmode: 'email' }), t('upiHelp')),
      h('button', { class: 'btn primary grow', type: 'submit' }, t('start'))),
    state.demo && h('div', { class: 'card demo-offer' },
      h('h2', {}, t('demoTitle')),
      h('p', { class: 'sub' }, t('demoHelp')),
      h('button', { class: 'btn primary grow', type: 'button', onclick: () => login(state.demo) }, t('demoStart'))),
    h('details', { class: 'card' },
      h('summary', {}, t('haveKey')),
      h('form', {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const v = ev.target.elements.key.value.trim();
          state.token = v;
          try { await api('GET', '/api/shop'); login(v); }
          catch (e) { state.token = null; toast(t('error', { msg: e.message })); }
        },
      },
        field(t('shopKey'), h('input', { name: 'key', required: true, autocapitalize: 'off', autocomplete: 'off' })),
        h('button', { class: 'btn primary', type: 'submit' }, t('useKey')))),
  );
}

function login(token) {
  state.token = token;
  localStorage.setItem(LS.token, token);
  location.hash = '#/';
  refresh();
}

function logout(ask) {
  if (ask && !confirm(t('logoutConfirm'))) return;
  localStorage.removeItem(LS.token);
  clearPin(); // the next person logs in with the shop key and can set their own PIN
  document.getElementById('lock')?.remove();
  Object.assign(state, { token: null, shop: null, customers: [], detail: null, locked: false });
  location.hash = '#/';
  render();
}

// ---------- voice ----------

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
/** Where the next thing heard goes: normally a new draft; the card's own mic sets it to "pick by phone number". */
let voiceTarget = null;
function onHeard(text) {
  misses = 0;
  const target = voiceTarget;
  if (state.voiceMode && isStop(text)) { if (target) { voiceTarget = null; clearListeningFlags(); } stopVoiceMode(); return; }
  if (target) target(text); else makeDraft(text, true);
}

// ---------- touching the screen means "I'm using my hands": stop talking and listening ----------

let touchedAt = 0;
document.addEventListener('pointerdown', (ev) => {
  if (ev.target.closest?.('[data-voice]')) return; // mic, voice mode, read aloud, say again
  if (!speaking && !state.listening && !recording && !voiceTarget) return;
  touchedAt = Date.now();
  hush();
  const inCard = !!ev.target.closest?.('.sheet');
  if (state.sheet && inCard) state.sheet.fromMic = false; // this card is finished by hand, silently
  if (!inCard && state.voiceMode) stopVoiceMode(true);
  // Stop the mic and throw away what it heard.
  voiceTarget = () => { voiceTarget = null; };
  if (recording) recording.stop();
  else if (state.listening) rec?.abort();
  else if (!state.busy) voiceTarget = null;
  clearListeningFlags();
}, { capture: true });

// ---------- voice mode: the whole job by voice, no taps ----------

let misses = 0; // listens in a row that heard nothing

function startVoiceMode() {
  state.voiceMode = true;
  misses = 0;
  updateDock();
  speak(t('sayListening'), cue(() => { if (canListen()) toggleMic(); }));
}

function stopVoiceMode(silent = false) {
  state.voiceMode = false;
  updateDock();
  if (!silent) speak(t('sayVoiceOff'));
}

/** Free to open the mic: nothing listening, transcribing or waiting already, and the app is on screen. */
const canListen = () => !state.listening && !recording && !state.busy && !voiceTarget && !document.hidden && !state.locked;

/** A short beep, then fn: so the shopkeeper knows the mic is open now. The beep ends before recording starts. */
function cue(fn) {
  return () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.08, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.12);
      setTimeout(() => { ctx.close(); fn(); }, 250);
    } catch { fn(); }
  };
}

/** A turn is over (saved, cancelled, answered): in voice mode, say it, then listen for the next one. */
function endTurn(say) {
  if (!state.voiceMode) { if (say) speak(say); return; }
  const next = cue(() => { if (state.voiceMode && canListen()) toggleMic(); });
  if (say) speak(say, next); else next();
}

function clearListeningFlags() {
  const s = state.sheet;
  if (s) { s.listeningForPhone = false; s.listeningForNew = false; s.listeningYesNo = false; s.listeningFor = null; renderSheet(); }
}

/** Speak replies when the shopkeeper used the mic (hands busy, eyes elsewhere), or always if they turned that on. */
const talk = (fromMic) => state.speakAnswers || !!fromMic;

/** Read the card back: who, what, how much — or the one thing still missing. */
function speakDraft(s) {
  if (!talk(s?.fromMic)) return;
  const name = s.customerName ?? s.spokenName ?? '';
  if (!s.customerId) {
    if (s.candidates?.length) askThen(s, t('sayWhich', { name }), listenForPhone);
    else if (name) askThen(s, t('sayNewCustomer', { name }), listenForNewPhone);
    else askThen(s, t('sayWhose'), () => listenFor(s, 'name'));
    return;
  }
  const paise = rupeesToPaise(s.amountInput);
  if (!paise) { askThen(s, t('sayHowMuch', { name }), () => listenFor(s, 'amount')); return; }
  const amount = spokenRupees(paise);
  askToConfirm(s, s.kind === 'payment'
    ? t('sayDraftPayment', { name, amount }) + (s.appliesTo ? ' ' + t('sayFor', { item: itemOr(s.appliesTo.note) }) : '') + '. ' + t('sayConfirm')
    : t('sayDraftCredit', { name, amount, item: itemOr(s.item.trim()) }) + '. ' + t('sayConfirm'));
}
/** The mic stopped without hearing anything: whatever was waiting for an answer stops waiting. */
function voiceEnded() {
  const was = voiceTarget;
  voiceTarget = null;
  if (was) clearListeningFlags();
  if (!state.voiceMode || Date.now() - touchedAt < 3000) return;
  // Voice mode: nobody answered. Ask again once; twice in a row, switch voice mode off (saves battery and credit).
  if (++misses >= 2) { stopVoiceMode(); return; }
  const s = state.sheet;
  if (s && !s.customerId) speakDraft(s);
  else if (s && canSave(s)) askToConfirm(s, t('sayConfirm'));
  else if (s) speakDraft(s);
  else endTurn(null);
}

// ---------- hands-free: "Is this right?" -> "sari" saves, "venda" cancels ----------

/** The card can be saved as it stands (same rule as the Confirm button). */
const canSave = (s) => !!(s && s.customerId && rupeesToPaise(s.amountInput) && !s.saving);

/** Speak the read-back; when it ends, listen for sari / venda (only for mic entries, and only if it can be saved). */
function askToConfirm(s, text) {
  if (!handsFreeFor(s) || !canSave(s)) { speak(text); return; }
  speak(text, cue(() => listenYesNo(s, 1)));
}

/** Answers are listened for by themselves: voice mode, or a mic entry with hands-free on. */
const handsFreeFor = (s) => !!s?.fromMic && (state.voiceMode || state.handsFree);

function listenYesNo(s, tries) {
  yesNoThen(s, tries, {
    ready: () => canSave(s),
    yes: confirmSheet,
    no: () => { closeSheet(); endTurn(t('sayNotSaved')); },
    // Neither: maybe a correction ("illa, 90 rupees", "100"): change the amount and read it back.
    other: async (text) => {
      const amt = await amountIn(text);
      if (!amt || state.sheet !== s) return false;
      Object.assign(s, { amountInput: paiseToInput(amt.paise), draftPaise: amt.paise, amountText: amt.text, amountTouched: true });
      renderSheet();
      speakDraft(s);
      return true;
    },
  });
}

/** The one money amount in what was said, or null. */
async function amountIn(text) {
  try { return (await api('POST', '/api/amounts', { text: text.slice(0, 300) })).amount; } catch { return null; }
}

/** The card is missing the customer or the amount: listen for just that. */
function listenFor(s, what, tries = 1) {
  if (!micFree(s)) return;
  s.listeningFor = what;
  voiceTarget = async (text) => {
    s.listeningFor = null; voiceTarget = null;
    if (state.sheet !== s) return;
    if (what === 'amount') {
      const amt = await amountIn(text);
      if (state.sheet !== s) return;
      if (amt) {
        Object.assign(s, { amountInput: paiseToInput(amt.paise), draftPaise: amt.paise, amountText: amt.text, amountTouched: true });
        recompute(s); renderSheet(); speakDraft(s);
      } else if (tries < 2) askThen(s, t('sayHowMuch', { name: s.customerName ?? '' }), () => listenFor(s, 'amount', tries + 1));
      else renderSheet();
      return;
    }
    // A name: draft again from the name plus what was said before, so nothing already heard is lost.
    const s2 = s;
    closeSheet();
    makeDraft(`${text} ${s2.transcript ?? ''}`.trim(), true);
  };
  renderSheet();
  toggleMic();
}

/** Mic free and the card still waiting: nothing else is listening, and the shopkeeper hasn't moved on. */
const micFree = (s) => state.sheet === s && !state.listening && !recording && !state.busy && !voiceTarget && !document.hidden;

/** Hands-free: say a question, then run next() (which listens for the answer). */
function askThen(s, text, next) {
  if (!handsFreeFor(s)) { speak(text); return; }
  speak(text, cue(() => { if (micFree(s)) next(); }));
}

/** Listen for sari / venda and run yes() or no(); an unclear answer is asked once more. */
function yesNoThen(s, tries, { ready, yes, no, other }) {
  // The shopkeeper may have tapped something, closed the card, or started the mic themselves meanwhile.
  if (!micFree(s) || !ready()) return;
  s.listeningYesNo = true;
  voiceTarget = async (text) => {
    s.listeningYesNo = false; voiceTarget = null;
    if (state.sheet !== s) return;
    const a = yesNo(text);
    if (a === 'yes' && ready()) { yes(); return; }
    if (a !== 'yes' && other && await other(text)) return; // a correction was understood
    if (state.sheet !== s) return;
    if (a === 'no') { no(); return; }
    renderSheet();
    // Heard something else: ask once more, then leave the buttons to them.
    if (tries < 2) speak(t('sayYesOrNo'), cue(() => yesNoThen(s, tries + 1, { ready, yes, no, other })));
  };
  renderSheet();
  toggleMic({ maxMs: 5000 });
}

/** Stop the mic without using what it heard (the card it was listening for is gone). */
function dropListening() {
  if (!voiceTarget) return;
  voiceTarget = () => { voiceTarget = null; };
  if (recording) recording.stop();
  else if (state.listening) rec?.abort();
  else if (!state.busy) voiceTarget = null; // nothing in flight that could still answer
}

function renderDock() {
  mount(h('div', { class: 'dock' }, h('div', { class: 'dock-inner' },
    h('div', { class: 'live', id: 'live' }),
    h('button', { class: 'mic', id: 'mic', 'data-voice': '1', 'aria-label': t('tapToSpeak'), onclick: toggleMic }, '🎤'),
    h('div', { class: 'mic-label', id: 'micLabel' }),
    h('button', { class: 'btn voice-mode', id: 'voiceModeBtn', type: 'button', 'data-voice': '1', onclick: () => state.voiceMode ? stopVoiceMode() : startVoiceMode() }),
    h('form', {
      class: 'typebar',
      onsubmit: (ev) => {
        ev.preventDefault();
        const v = ev.target.elements.q.value.trim();
        if (v) { ev.target.reset(); makeDraft(v, false); }
      },
    },
      h('input', { name: 'q', placeholder: t('typePlaceholder'), 'aria-label': t('typeInstead'), autocomplete: 'off', enterkeyhint: 'send', maxlength: 500 }),
      h('button', { class: 'btn primary', type: 'submit' }, t('go'))))));
  updateDock();
}

/** Patch the dock in place (re-rendering would wipe what the user is typing). */
function updateDock() {
  const mic = document.getElementById('mic');
  if (!mic) return;
  mic.classList.toggle('on', state.listening);
  mic.disabled = state.busy;
  document.getElementById('live').textContent = state.live;
  document.getElementById('micLabel').textContent =
    state.busy ? t('thinking') : state.listening ? t('listening') : state.micMsg || t('tapToSpeak');
  document.getElementById('sheetMic')?.classList.toggle('on', state.listening);
  const vm = document.getElementById('voiceModeBtn');
  if (vm) {
    vm.classList.toggle('on', state.voiceMode);
    vm.setAttribute('aria-pressed', String(state.voiceMode));
    vm.textContent = state.voiceMode ? t('voiceModeOn') : t('voiceModeStart');
  }
}

// Server speech: record WAV here, our server turns it into text (Sarvam or IndicConformer).
let recording = null;

async function toggleServerMic(opts = {}) {
  if (recording) { recording.stop(); return; }
  try {
    recording = await startRecording({ maxMs: opts.maxMs ?? 15000, quietMs: opts.quietMs ?? 1200 });
  } catch {
    state.micMsg = t('micDenied');
    updateDock();
    document.querySelector('.typebar input')?.focus();
    return;
  }
  // Open the server's line to the speech service while they talk (saves the connection setup afterwards).
  fetch('/api/transcribe/warm', { method: 'POST', headers: { authorization: `Bearer ${state.token}` } }).catch(() => {});
  state.listening = true;
  state.micMsg = '';
  state.live = t('tapToStop');
  updateDock();
  const wav = await recording.finished;
  recording = null;
  state.listening = false;
  state.live = '';
  state.busy = true;
  updateDock();
  let transcript = '';
  try {
    // forPhone: no customer names as hints, so digits aren't bent into names
    const res = await fetch('/api/transcribe' + (opts.forPhone ? '?for=phone' : ''), {
      method: 'POST', body: wav,
      headers: { 'content-type': 'audio/wav', authorization: `Bearer ${state.token}` },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error?.message || res.statusText), { status: res.status, code: json.error?.code });
    transcript = json.transcript;
  } catch (e) {
    state.busy = false;
    // Service down: fall back to the browser's own recognition (if any) for next time, and let them type now.
    if (e.code === 'STT_UNAVAILABLE' || e instanceof TypeError) state.serverSpeech = false;
    state.micMsg = e.code === 'BAD_AUDIO' ? t('heardNothing') : t('voiceOffline');
    updateDock();
    voiceEnded();
    document.querySelector('.typebar input')?.focus();
    return;
  }
  state.busy = false;
  updateDock();
  if (transcript) onHeard(transcript);
  else { state.micMsg = t('heardNothing'); updateDock(); voiceEnded(); }
}

function toggleMic(opts = {}) {
  hush(); // don't record our own voice
  if (state.serverSpeech || recording) { toggleServerMic(opts); return; }
  if (state.listening) { rec?.stop(); return; }
  if (!SR) {
    state.micMsg = t('noSpeech');
    updateDock();
    document.querySelector('.typebar input')?.focus();
    return;
  }
  rec = new SR();
  rec.lang = state.lang === 'ta' ? 'ta-IN' : 'en-IN';
  rec.interimResults = true;
  // Phone numbers are said in groups with pauses: keep listening until all 10 digits are in (or it times out).
  rec.continuous = !!opts.forPhone;
  const thisRec = rec;
  if (opts.forPhone) setTimeout(() => { if (rec === thisRec && state.listening) thisRec.stop(); }, opts.maxMs ?? 20000);
  rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    state.live = `${finalText} ${interim}`.trim();
    updateDock();
    if (opts.forPhone && mobile(spokenDigits(finalText))) rec.stop();
  };
  rec.onerror = (ev) => {
    if (ev.error === 'aborted') return; // we stopped it ourselves
    state.micMsg = ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? t('micDenied')
      : ev.error === 'no-speech' ? t('heardNothing')
      : ev.error === 'network' ? t('voiceOffline')
      : t('error', { msg: ev.error });
    if (ev.error === 'network' || ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      document.querySelector('.typebar input')?.focus();
    }
  };
  rec.onend = () => {
    state.listening = false;
    const text = (finalText || state.live).trim();
    state.live = '';
    updateDock();
    if (text) onHeard(text);
    else { if (!state.micMsg) { state.micMsg = t('heardNothing'); updateDock(); } voiceEnded(); }
  };
  state.listening = true;
  state.micMsg = '';
  state.live = '';
  updateDock();
  try { rec.start(); } catch { state.listening = false; updateDock(); }
}

async function makeDraft(text, fromMic = false) {
  state.busy = true;
  updateDock();
  try {
    const { draft, answer } = await api('POST', '/api/drafts', { transcript: text });
    // A "question" with no customer and not about the whole shop: usually chatter the AI took for a question.
    if (answer && answer.status === 'no_name' && !answer.shop) askAgain(text, fromMic);
    else if (answer) { asked = 0; openAnswer(answer, fromMic); }
    else if (heardNothingUseful(draft)) askAgain(text, fromMic);
    else { asked = 0; openFromDraft(draft, fromMic); }
  } catch (e) {
    if (retryable(e)) openManual(null, 'credit', text); // offline: let them fill it in by hand
    else toast(t('error', { msg: e.message }));
  } finally {
    state.busy = false;
    updateDock();
  }
}

// ---------- "didn't understand, say it again" ----------

let asked = 0; // times in a row we asked them to say it again

/** No customer, no number, no amount, not a question: the speech wasn't a khata entry (noise, chatter, wrong words). */
const heardNothingUseful = (d) => d.intent === 'entry' && !d.customer.match && !d.customer.candidates.length
  && !d.customer.spokenName && !d.customer.spokenPhone && d.amountPaise == null && !d.amountOptions.length && !d.wholeBalance;

function askAgain(text, fromMic) {
  toast(t('notUnderstood', { text }));
  // Hands-free: listen once more by itself; after a second miss, wait for them to tap the mic.
  if (state.voiceMode) {
    // Three misunderstood sentences in a row (chatter, TV): stop listening rather than loop.
    if (++asked >= 3) { asked = 0; stopVoiceMode(); return; }
    endTurn(t('sayAgain'));
    return;
  }
  const again = fromMic && state.handsFree && asked < 1;
  asked = again ? asked + 1 : 0;
  if (!talk(fromMic)) return;
  speak(t('sayAgain'), cue(() => { if (again && !state.sheet && canListen()) toggleMic(); }));
}

// ---------- answer sheet: "Ravi paid ah?" / "Ravi anna bill anuppu" ----------

const portionWord = (p) => p ? t(`portion_${p.num}_${p.den}`) : '';
const itemOr = (note) => note || t('goods');
const who = (c) => c.phone ? `${c.name} · ${showMobile(c.phone)}` : c.name;

/** Bill lines as short sentences: what was taken, what was paid and towards what. All numbers from the ledger. */
function billLines(bill) {
  const when = (iso) => shortDate(iso, state.lang);
  const out = [];
  if (bill.openingPaise < 0) out.push(t('openingAdvance', { amount: formatPaise(-bill.openingPaise) }));
  for (const l of bill.lines) {
    if (l.kind === 'credit') {
      let s = t('lineTook', { when: when(l.createdAt), item: itemOr(l.note), amount: formatPaise(l.amountPaise) });
      if (l.paidTowardsPaise > 0) s += ' ' + t('linePart', { paid: formatPaise(l.paidTowardsPaise), left: formatPaise(Math.max(0, l.amountPaise - l.paidTowardsPaise)) });
      out.push(s);
    } else {
      let s = t('linePaid', { when: when(l.createdAt), amount: formatPaise(l.amountPaise) });
      // The note usually says it already ("அரிசி ₹500-க்கு பாதி கொடுத்தார்"); otherwise say what it was for.
      if (l.note) s += ` — ${l.note}`;
      else if (l.appliesTo) s += ' ' + t('lineFor', { item: itemOr(l.appliesTo.note), amount: formatPaise(l.appliesTo.amountPaise) });
      out.push(s);
    }
  }
  return out;
}

function billMessage(customer, bill) {
  const lines = [t('billHead', { shop: state.shop?.name ?? '', name: who(customer) }), ''];
  lines.push(...billLines(bill).map((l) => '• ' + l));
  lines.push('', bill.balancePaise > 0 ? t('totalToPay', { amount: formatPaise(bill.balancePaise) }) : t('nothingDue'));
  if (customer.shareUrl && bill.balancePaise > 0) lines.push(t('billPay', { url: customer.shareUrl }));
  return lines.join('\n');
}

async function sendText(text, phone) {
  if (navigator.share) {
    try { await navigator.share({ text }); } catch { /* cancelled */ }
    return;
  }
  const digits = (phone ?? '').replace(/\D/g, '');
  const to = digits.length === 10 ? '91' + digits : digits;
  window.open(`https://wa.me/${to}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

// ---------- captions: what the voice is saying, on screen (with "say again") ----------

let captionTimer = 0;
let lastSaid = '';

function showCaption(text) {
  lastSaid = text;
  let el = document.getElementById('caption');
  if (!el) {
    el = h('div', { id: 'caption', role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'caption-icon', 'aria-hidden': 'true' }, '🔊'),
      h('span', { class: 'caption-text' }),
      h('button', { type: 'button', class: 'caption-again', 'data-voice': '1', 'aria-label': t('sayAgainBtn'), onclick: () => speak(lastSaid) }, '🔁'));
    document.body.append(el);
  }
  clearTimeout(captionTimer);
  el.querySelector('.caption-text').textContent = text;
  el.querySelector('.caption-again').setAttribute('aria-label', t('sayAgainBtn'));
  el.classList.add('speaking');
  el.hidden = false;
}

/** Keep the words up for a few seconds after the voice stops, so they can be read (or replayed). */
function captionDone() {
  const el = document.getElementById('caption');
  if (!el) return;
  el.classList.remove('speaking');
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// What is being said now: a token, so a reply that arrives after hush() or a newer speak() stays silent.
let speaking = null;
let player = null; // <audio> playing the server voice

/**
 * Say text aloud; onEnd runs when it finishes by itself (not when cut off by hush() or another speak()).
 * Uses the clear Sarvam voice from our server when it's set up, else the phone's own voice.
 */
function speak(text, onEnd) {
  hush();
  const me = {};
  speaking = me;
  showCaption(text);
  const done = () => { if (speaking === me) { speaking = null; captionDone(); onEnd?.(); } };
  if (state.serverVoice) serverSpeak(text, me, done).catch(() => { if (speaking === me) deviceSpeak(text, me, done); });
  else deviceSpeak(text, me, done);
}

async function serverSpeak(text, me, done) {
  const res = await fetch('/api/speak', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
    body: JSON.stringify({ text: text.slice(0, 1000), lang: state.lang === 'ta' ? 'ta' : 'en', pace: state.pace }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const url = URL.createObjectURL(await res.blob());
  if (speaking !== me) { URL.revokeObjectURL(url); return; }
  const a = new Audio(url);
  player = a;
  a.onended = () => { URL.revokeObjectURL(url); if (player === a) player = null; done(); };
  await a.play(); // a failure here (e.g. autoplay blocked) falls back to the phone's voice
}

function deviceSpeak(text, me, done) {
  if (!('speechSynthesis' in window)) { toast(t('noVoiceOut')); done(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = state.lang === 'ta' ? 'ta-IN' : 'en-IN';
  u.rate = state.pace;
  u.onend = done; // done() ignores it if this was cut off
  me.u = u; // keep it referenced so Chrome still fires 'end'
  speechSynthesis.speak(u);
}

function hush() {
  if (speaking) captionDone();
  speaking = null;
  if (player) { player.pause(); player = null; }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

/** What to read aloud: the total, then each open item. */
function spokenBill(name, bill) {
  if (bill.balancePaise <= 0) return t('sayNothingDue', { name });
  const parts = [t('sayOwes', { name, amount: spokenRupees(bill.balancePaise) })];
  for (const l of bill.lines.slice(-8)) {
    parts.push(l.kind === 'credit'
      ? t('sayTook', { item: itemOr(l.note), amount: spokenRupees(l.amountPaise) })
      : t('sayPaid', { amount: spokenRupees(l.amountPaise) }) + (l.appliesTo ? ' ' + t('sayFor', { item: itemOr(l.appliesTo.note) }) : ''));
  }
  return parts.join('. ');
}

/** One sentence for the screen and for the voice: amounts as {paise} show "₹250" and say "250 ரூபாய்"; dates as {date}. */
const rs = (paise) => ({ paise });
const dt = (iso) => ({ date: iso });
function twoWay(key, vars) {
  const pick = (aloud) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k,
    v && typeof v === 'object' && 'paise' in v ? (aloud ? `${spokenRupees(v.paise)} ${t('rupeesWord')}` : formatPaise(v.paise))
    : v && typeof v === 'object' && 'date' in v ? new Date(v.date).toLocaleDateString(state.lang === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: aloud ? 'long' : 'short' })
    : v]));
  return { text: t(key, pick(false)), say: t(key, pick(true)) };
}
const joinTwo = (...parts) => ({ text: parts.filter(Boolean).map((p) => p.text).join(' '), say: parts.filter(Boolean).map((p) => p.say).join(' ') });
const balanceTwo = (name, p) => p > 0 ? twoWay('doneBalance', { name, amount: rs(p) }) : p < 0 ? twoWay('doneAdvance', { name, amount: rs(-p) }) : twoWay('doneNothing', { name });

/** The answer to the menu question for one customer (null for the plain balance question). */
function askedTwo(a, acc) {
  const name = acc.customer.name, x = acc.asked;
  if (!x) return null;
  if (a.ask === 'last_payment') {
    const l = x.lastPayment;
    return l ? twoWay(l.appliesToNote ? 'askLastPaidFor' : 'askLastPaid', { name, amount: rs(l.amountPaise), date: dt(l.at), item: l.appliesToNote ?? '' })
      : twoWay('askNeverPaid', { name });
  }
  if (a.ask === 'last_purchase') {
    const l = x.lastPurchase;
    return l ? twoWay('askLastBought', { name, item: itemOr(l.note), amount: rs(l.amountPaise), date: dt(l.at) })
      : twoWay('askNeverBought', { name, item: x.item || t('goods') });
  }
  if (a.ask === 'period') return twoWay('askPeriod', { name, period: t('period_' + x.period), taken: rs(x.takenPaise), paid: rs(x.paidPaise) });
  return null;
}

/** Shop-wide answers: who owes most, money collected. */
function shopCard(a) {
  const x = a.shop;
  if (a.ask === 'top_debtors') {
    const sum = x.top.length ? twoWay('askTopSummary', { count: String(x.count), total: rs(x.totalPaise) }) : twoWay('askTopNone', {});
    const first = x.top[0] && twoWay('askTopFirst', { name: x.top[0].customer.name, amount: rs(x.top[0].balancePaise) });
    return { say: joinTwo(first, sum).say, node: h('div', { class: 'card answer' },
      h('h2', {}, t('askTopTitle')),
      x.top.length > 0 && h('ul', { class: 'answer-lines' }, x.top.map((d) => h('li', {},
        h('button', { class: 'link-btn', type: 'button', onclick: () => { closeSheet(); go('/c/' + d.customer.id); } }, who(d.customer)), ' — ', h('strong', {}, formatPaise(d.balancePaise))))),
      h('p', { class: 'total' }, sum.text)) };
  }
  const line = twoWay('askCollection', { period: t('period_' + x.period), paid: rs(x.paidPaise), count: String(x.payments), taken: rs(x.takenPaise) });
  return { say: line.say, node: h('div', { class: 'card answer' },
    h('h2', {}, t('askCollectionTitle', { period: t('period_' + x.period) })),
    h('p', { class: 'total' }, line.text),
    x.lines.length > 0 && h('ul', { class: 'answer-lines' }, x.lines.map((l) => h('li', {}, `${l.customerName} — ${formatPaise(l.amountPaise)} · ${shortDate(l.at, state.lang)}`)))) };
}

function openAnswer(a, fromMic = false) {
  hideToast();
  closeSheet();
  // Ask the AI to word the reply (numbers still come from the ledger). Slow on a local model,
  // so the fixed reply is shown at once and the AI's replaces it when it arrives.
  const shopWide = !!a.shop;
  const smart = state.smartReplies && (shopWide || (a.status === 'matched' && a.accounts.length === 1));
  const say = { text: null }; // what 🔊 reads: the AI's reply once it has arrived
  const acc = a.accounts[0];
  const asked = acc && a.status === 'matched' ? askedTwo(a, acc) : null;
  const shop = shopWide ? shopCard(a) : null;
  const fixedSay = shop ? shop.say
    : asked ? joinTwo(asked, balanceTwo(acc.customer.name, acc.bill.balancePaise)).say
    : acc ? spokenBill(acc.customer.name, acc.bill) : null;
  const accountCard = (acc) => {
    const b = acc.bill;
    const lines = billLines(b);
    const mine = a.status === 'matched' ? askedTwo(a, acc) : null;
    return h('div', { class: 'card answer' },
      h('div', { class: 'row' }, h('strong', {}, who(acc.customer)), balanceAmt(acc.balancePaise)),
      smart && h('p', { class: 'smart', id: 'smartReply' }, t('smartWait')),
      mine && h('p', { class: 'why asked' }, mine.text),
      b.balancePaise > 0
        ? h('p', { class: 'why' }, t('why', { amount: formatPaise(b.balancePaise) }))
        : h('p', { class: 'why' }, t('nothingDue')),
      lines.length > 0 && h('ul', { class: 'answer-lines' }, lines.map((l) => h('li', {}, l))),
      b.balancePaise > 0 && h('p', { class: 'total' }, t('totalToPay', { amount: formatPaise(b.balancePaise) })),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', 'data-voice': '1', onclick: () => speak(say.text ?? (mine ? joinTwo(mine, balanceTwo(acc.customer.name, b.balancePaise)).say : spokenBill(acc.customer.name, b))) }, t('readAloud')),
        h('button', { class: 'btn' + (a.mode === 'bill' ? ' primary' : ''), type: 'button', onclick: () => sendText(billMessage(acc.customer, b), acc.customer.phone) }, t('sendBill')),
        h('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); go('/c/' + acc.customer.id); } }, t('ansOpen'))));
  };
  const name = a.spokenName ?? '';
  const head = shopWide ? null : a.status === 'uncertain' ? t('ansWhich', { name })
    : a.status === 'not_found' ? t('ansNotFound', { name })
    : a.status === 'no_name' ? t('ansNoName') : null;
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'heard' }, `“${a.transcript}”`),
    a.mode === 'bill' && h('h2', {}, t('billTitle')),
    head && h('p', {}, head),
    shop && smart && h('p', { class: 'smart', id: 'smartReply' }, t('smartWait')),
    shop?.node,
    a.accounts.map(accountCard),
    h('div', { class: 'actions' },
      shop && h('button', { class: 'btn', type: 'button', 'data-voice': '1', onclick: () => speak(say.text ?? shop.say) }, t('readAloud')),
      h('button', { class: 'btn primary grow', type: 'button', onclick: closeSheet }, t('ansDone'))));
  const backdrop = h('div', { class: 'backdrop', onclick: (ev) => { if (ev.target === backdrop) closeSheet(); } }, sheet);
  document.body.append(backdrop);
  const voice = talk(fromMic);
  // The plain balance question: say the total now and the AI's explanation when it arrives.
  // Other questions: the fixed answer already is the answer, so it is spoken at once; the AI's wording is shown (🔊 reads it).
  const plainBalance = !shopWide && !asked;
  if (state.voiceMode) {
    // Voice mode: say the fixed answer now (the AI wording would arrive while we're already listening), then listen.
    endTurn(fixedSay && (shopWide || a.status === 'matched') ? fixedSay : head);
  } else if (voice) {
    if (smart && plainBalance) speak(balanceTwo(acc.customer.name, acc.bill.balancePaise).say);
    else if (fixedSay && (shopWide || a.status === 'matched')) speak(fixedSay);
    else if (head) speak(head);
  }
  if (smart) loadSmartReply(a, acc, sheet, say, voice && plainBalance && !state.voiceMode, fixedSay);
}

async function loadSmartReply(a, acc, sheet, say, speakIt, fallbackSay) {
  const el = () => sheet.isConnected ? sheet.querySelector('#smartReply') : null;
  let reply = null;
  try {
    reply = (await api('POST', '/api/replies', {
      customerId: a.shop ? null : acc.customer.id, transcript: a.transcript, lang: state.lang === 'ta' ? 'ta' : 'en',
      ask: a.ask ?? 'balance', period: a.period ?? a.shop?.period ?? null, item: a.item ?? null,
    })).reply;
  } catch { /* offline or busy: the fixed reply stays */ }
  const p = el();
  if (!p) return; // sheet closed meanwhile
  if (!reply) {
    p.remove();
    if (speakIt && fallbackSay) speak(fallbackSay); // fall back to reading the fixed answer
    return;
  }
  p.textContent = '✨ ' + reply.text;
  say.text = reply.speech;
  if (speakIt) speak(reply.speech);
}

async function openCustomerBill(c) {
  try {
    const { customer, bill } = await api('GET', `/api/customers/${c.id}/bill`);
    openAnswer({ mode: 'bill', transcript: t('billFor', { name: who(customer) }), status: 'matched', spokenName: customer.name,
      accounts: [{ customer, bill, balancePaise: bill.balancePaise }] });
  } catch (e) { toast(t('error', { msg: e.message })); }
}

// ---------- draft sheet ----------

function blankSheet() {
  return {
    mode: 'manual', transcript: null, issues: [],
    customerId: null, customerName: null, customerPhone: null,
    candidates: [], spokenName: null, spokenPhone: null, picking: false, search: '',
    newName: '', newPhone: '', phoneQuery: '', pickMsg: null, pickBusy: false,
    kind: 'credit', amountInput: '', amountTouched: false, draftPaise: null, amountText: null, amountOptions: [], item: '', noteTouched: false,
    portion: null, appliesTo: null, appliesOptions: [], recent: null, serverRepeat: null,
    wholeBalance: null, bill: null, balancePaise: null,
    key: newKey(), saving: false, error: null,
  };
}

function openFromDraft(d, fromMic = false) {
  hideToast();
  const m = d.customer.match;
  state.sheet = Object.assign(blankSheet(), {
    mode: 'voice', transcript: d.transcript, issues: d.issues,
    customerId: m?.id ?? null, customerName: m?.name ?? null, customerPhone: m?.phone ?? null,
    candidates: d.customer.candidates, spokenName: d.customer.spokenName, spokenPhone: d.customer.spokenPhone,
    newName: d.customer.spokenName ?? '', newPhone: d.customer.spokenPhone ?? '',
    kind: d.kind, amountInput: d.amountPaise ? paiseToInput(d.amountPaise) : '', draftPaise: d.amountPaise,
    amountText: d.amountText, amountOptions: d.amountOptions, item: d.item ?? '',
    portion: d.portion, appliesTo: d.appliesTo, appliesOptions: d.appliesOptions,
    wholeBalance: d.wholeBalance, bill: d.bill ?? null, balancePaise: d.balancePaise ?? null,
    serverRepeat: d.repeatOf, key: d.idempotencyKey, fromMic,
  });
  if (d.portion && d.appliesTo) autoNote(state.sheet);
  if (d.wholeBalance) autoNote(state.sheet);
  renderSheet();
  if (state.sheet.customerId && (!d.appliesOptions.length || (d.wholeBalance && !d.bill))) loadRecent();
  else if (d.wholeBalance && d.bill && talk(fromMic)) speakSettle(state.sheet);
  if (!d.wholeBalance) speakDraft(state.sheet);
}

function openManual(c, kind, transcript = null) {
  hideToast();
  state.sheet = Object.assign(blankSheet(), {
    transcript, kind, customerId: c?.id ?? null, customerName: c?.name ?? null, customerPhone: c?.phone ?? null,
  });
  renderSheet();
  if (c) loadRecent();
}

function closeSheet() {
  if (state.sheet?.listeningForPhone || state.sheet?.listeningForNew || state.sheet?.listeningYesNo || state.sheet?.listeningFor) dropListening();
  state.sheet = null;
  document.querySelector('.backdrop')?.remove();
}

/** After a customer is chosen: their credits (for "paid towards") and anything saved minutes ago (repeat warning). */
async function loadRecent() {
  const s = state.sheet;
  if (!s?.customerId) return;
  const id = s.customerId;
  try {
    const r = await api('GET', `/api/customers/${id}/recent`);
    if (state.sheet !== s || s.customerId !== id) return;
    s.recent = r.recent;
    s.appliesOptions = r.credits.slice(0, 8);
    s.bill = r.bill;
    s.balancePaise = r.balancePaise;
    if (s.wholeBalance) { recompute(s); renderSheet(); if (talk(s.fromMic)) speakSettle(s); return; }
    if (s.kind === 'payment' && s.portion && !s.appliesTo && r.credits.length) {
      s.appliesTo = r.credits.find((c) => c.remainingPaise > 0) ?? r.credits[0];
    }
    recompute(s);
    renderSheet();
  } catch { /* offline: the card still works without these extras */ }
}

/** Amount for "paid half of it" and the auto note, from the chosen credit. */
function recompute(s) {
  // "Paid everything": the amount is the balance from the ledger.
  if (s.kind === 'payment' && s.wholeBalance && s.balancePaise !== null && !s.amountTouched) {
    if (s.balancePaise > 0) {
      s.amountInput = paiseToInput(s.balancePaise);
      s.draftPaise = s.balancePaise;
      s.amountText = s.wholeBalance.text;
    }
    autoNote(s);
    return;
  }
  if (s.kind === 'payment' && s.portion && s.appliesTo && !s.amountTouched) {
    const { num, den } = s.portion;
    const p = num === den ? (s.appliesTo.remainingPaise || s.appliesTo.amountPaise) : portionPaise(s.appliesTo.amountPaise, num, den);
    s.amountInput = paiseToInput(p);
    s.draftPaise = p;
    s.amountText = s.portion.text;
  }
  autoNote(s);
}

function autoNote(s) {
  if (s.noteTouched || s.kind !== 'payment') return;
  if (s.wholeBalance) { s.item = t('settleNote'); return; }
  if (!s.appliesTo) return;
  const vars = { item: itemOr(s.appliesTo.note), amount: formatPaise(s.appliesTo.amountPaise), portion: portionWord(s.portion) };
  s.item = s.portion ? t('portionNote', vars) : t('towardsNote', vars);
}

function repeatOf(s, paise) {
  if (!paise || !s.customerId) return null;
  if (s.recent) return s.recent.find((e) => e.kind === s.kind && e.amountPaise === paise) ?? null;
  return s.serverRepeat;
}

function minutesAgo(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? t('justNow') : t('minAgo', { n: m });
}

const AMOUNT_ISSUES = ['AMOUNT_MISSING', 'AMOUNT_NOT_IN_SPEECH', 'AMOUNT_UNCLEAR'];
const CUSTOMER_ISSUES = ['CUSTOMER_MISSING', 'CUSTOMER_UNCERTAIN', 'CUSTOMER_NOT_FOUND', 'PHONE_NEEDED', 'PHONE_DIFFERS'];
const LIVE_ISSUES = ['POSSIBLE_REPEAT', 'MORE_THAN_DUE', 'NOTHING_DUE', 'NOT_FULL_BALANCE']; // recomputed here as the card changes

/** Read the bill a full payment clears, and ask to confirm. */
function speakSettle(s) {
  if (!s.bill || !s.customerName) return;
  askToConfirm(s, spokenBill(s.customerName, s.bill) + '. ' + t('sayConfirm'));
}

/** After a full payment is saved: the cleared bill, marked paid, to hear and send. */
function openReceipt(customer, bill, paidPaise, fromMic = false) {
  hideToast();
  closeSheet();
  const lines = billLines(bill);
  const text = [t('receiptHead', { shop: state.shop?.name ?? '', name: who(customer) }), '', ...lines.map((l) => '• ' + l), '',
    t('receiptPaid', { amount: formatPaise(paidPaise) }), t('receiptSettled')].join('\n');
  const say = t('saySettled', { name: customer.name, amount: spokenRupees(paidPaise) });
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
    h('h2', { class: 'settled' }, '✓ ', t('settledTitle', { name: who(customer) })),
    h('div', { class: 'card answer' },
      lines.length > 0 && h('ul', { class: 'answer-lines' }, lines.map((l) => h('li', {}, l))),
      h('p', { class: 'total' }, t('receiptPaid', { amount: formatPaise(paidPaise) })),
      h('p', {}, t('receiptSettled'))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', 'data-voice': '1', onclick: () => speak(say) }, t('readAloud')),
      h('button', { class: 'btn', type: 'button', onclick: () => sendText(text, customer.phone) }, t('sendReceipt')),
      h('button', { class: 'btn primary grow', type: 'button', onclick: closeSheet }, t('ansDone'))));
  const backdrop = h('div', { class: 'backdrop', onclick: (ev) => { if (ev.target === backdrop) closeSheet(); } }, sheet);
  document.body.append(backdrop);
  if (talk(fromMic) || state.voiceMode) endTurn(say);
}

function renderSheet() {
  document.querySelector('.backdrop')?.remove();
  const s = state.sheet;
  if (!s) return;
  const paise = rupeesToPaise(s.amountInput);
  const issues = s.issues.filter((i) =>
    !LIVE_ISSUES.includes(i) && !(AMOUNT_ISSUES.includes(i) && paise) && !(CUSTOMER_ISSUES.includes(i) && s.customerId));
  const rep = repeatOf(s, paise);
  const full = s.kind === 'payment' && s.wholeBalance && s.customerId;
  const nothingDue = full && s.balancePaise !== null && s.balancePaise <= 0;
  const notFull = full && s.balancePaise > 0 && paise && paise !== s.balancePaise;
  const over = s.kind === 'payment' && s.appliesTo && paise && s.appliesTo.remainingPaise > 0 && paise > s.appliesTo.remainingPaise;
  const issueText = (i) => t('issue_' + i, { name: s.spokenName ?? '' });

  const pick = (c) => {
    Object.assign(s, { customerId: c.id, customerName: c.name, customerPhone: c.phone ?? null, picking: false, pickMsg: null, recent: null, appliesTo: null, appliesOptions: [] });
    renderSheet();
    loadRecent();
  };
  const chip = (c, cls) => h('button', { class: 'chip ' + cls, type: 'button', onclick: () => pick(c) }, who(c));

  // customer field
  let customerField;
  if (s.customerId && !s.picking) {
    customerField = h('div', { class: 'chosen' }, who({ name: s.customerName, phone: s.customerPhone }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { s.picking = true; renderSheet(); } }, t('change')));
  } else {
    const q = s.search.trim().toLowerCase();
    const others = state.customers.filter((c) => !s.candidates.some((x) => x.id === c.id)
      && (!q || c.name.toLowerCase().includes(q) || (/\d{3,}/.test(q) && (c.phone ?? '').includes(q.replace(/\D/g, ''))))).slice(0, 12);
    const sameName = s.issues.includes('PHONE_NEEDED') && s.candidates.length > 1;
    customerField = h('div', {},
      sameName
        ? h('div', { class: 'label' }, t('whichPhone', { name: s.spokenName ?? s.candidates[0].name }))
        : h('div', { class: 'label' }, t('whichCustomer')),
      h('div', { class: 'chips' }, s.candidates.map((c) => chip(c, 'suggest'))),
      // Say or type their number (or its last 4 digits) to pick among same-name customers.
      sameName && h('form', { class: 'inline', onsubmit: (ev) => { ev.preventDefault(); pickByPhone(s.phoneQuery); } },
        h('input', { value: s.phoneQuery, type: 'tel', inputmode: 'numeric', autocomplete: 'off', placeholder: t('phoneDigitsPlaceholder'), 'aria-label': t('phoneLabel'), oninput: (ev) => { s.phoneQuery = ev.target.value; } }),
        h('button', { class: 'btn', type: 'submit', disabled: s.pickBusy }, t('find')),
        h('button', { class: 'btn mic-sm' + (s.listeningForPhone ? ' on' : ''), type: 'button', id: 'sheetMic', 'data-voice': '1', 'aria-label': t('sayPhone'), onclick: listenForPhone }, '🎤')),
      s.pickMsg && h('p', { class: 'hint' }, s.pickMsg),
      !sameName && h('div', { class: 'chips' }, others.map((c) => chip(c, ''))),
      !sameName && h('div', { class: 'field' },
        h('input', {
          value: s.search, placeholder: t('searchCustomers'), 'aria-label': t('searchCustomers'),
          oninput: (ev) => { s.search = ev.target.value; const pos = ev.target.selectionStart; renderSheet(); const el = document.querySelector('.sheet input'); el?.focus(); el?.setSelectionRange(pos, pos); },
        })),
      // New customer: name + mobile number (the number tells customers apart), prefilled from what was said.
      h('details', { class: 'new-customer', open: s.issues.includes('CUSTOMER_NOT_FOUND') || s.issues.includes('PHONE_DIFFERS') || s.pickMsgNew || undefined },
        h('summary', {}, t('addNew')),
        h('label', {}, t('newCustomerName'), h('input', { value: s.newName, maxlength: 100, oninput: (ev) => { s.newName = ev.target.value; } })),
        h('div', { class: 'phone-row' },
          h('label', {}, t('phoneLabel'), h('input', { type: 'tel', inputmode: 'numeric', autocomplete: 'off', value: s.newPhone, maxlength: 16, placeholder: t('phonePlaceholder'), oninput: (ev) => { s.newPhone = ev.target.value; s.phoneSoFar = ''; } })),
          h('button', { class: 'btn mic-sm' + (s.listeningForNew ? ' on' : ''), type: 'button', 'data-voice': '1', 'aria-label': t('sayPhone'), onclick: listenForNewPhone }, '🎤')),
        h('p', { class: 'hint' }, t('phoneHint')),
        h('button', { class: 'btn', type: 'button', onclick: () => addCustomer(s.newName, s.newPhone) }, t('addCustomerBtn'))));
  }

  // payment towards a purchase ("paid half for the rice")
  let towardsField = null;
  if (s.kind === 'payment' && s.customerId && s.appliesOptions.length && !full) {
    const choose = (c) => { s.appliesTo = c; if (!c) { s.portion = null; } recompute(s); renderSheet(); };
    towardsField = h('div', { class: 'field' },
      h('div', { class: 'label' }, t('towards')),
      h('div', { class: 'chips' },
        s.appliesOptions.map((c) => h('button', { class: 'chip' + (s.appliesTo?.id === c.id ? ' sel' : ''), type: 'button', onclick: () => choose(c) },
          `${itemOr(c.note)} ${formatPaise(c.amountPaise)} · ${shortDate(c.createdAt, state.lang)}`,
          c.remainingPaise < c.amountPaise ? h('small', {}, ' ' + t('left', { amount: formatPaise(c.remainingPaise) })) : null)),
        h('button', { class: 'chip' + (!s.appliesTo ? ' sel' : ''), type: 'button', onclick: () => choose(null) }, t('towardsNone'))));
  }

  const confirmBtn = h('button', {
    class: 'btn primary grow', id: 'confirmBtn',
    disabled: !(s.customerId && paise) || s.saving, onclick: confirmSheet,
  }, rep ? t('saveAgain') : t('confirm'));

  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
    s.transcript && h('div', { class: 'heard' }, `“${s.transcript}”`),
    (issues.length > 0 || rep || over || nothingDue || notFull) && h('ul', { class: 'issues' },
      nothingDue && h('li', {}, t('issue_NOTHING_DUE', { name: s.customerName })),
      notFull && h('li', {}, t('issue_NOT_FULL_BALANCE', { balance: formatPaise(s.balancePaise), amount: formatPaise(paise) }),
        ' ', h('button', { class: 'link-btn', type: 'button', onclick: () => { s.amountInput = paiseToInput(s.balancePaise); s.draftPaise = s.balancePaise; s.amountText = s.wholeBalance.text; s.amountTouched = true; renderSheet(); } },
          t('useBalance', { balance: formatPaise(s.balancePaise) }))),
      // "Which Ravi?" is asked right at the customer field, so don't say it twice.
      issues.filter((i) => !(i === 'PHONE_NEEDED' && s.candidates.length > 1)).map((i) => h('li', {}, issueText(i))),
      rep && h('li', { class: 'warn' }, t('issue_POSSIBLE_REPEAT', { ago: minutesAgo(rep.createdAt) })),
      over && h('li', {}, t('issue_MORE_THAN_DUE'))),
    h('div', { class: 'field' }, h('div', { class: 'label' }, t('customer')), customerField),
    h('div', { class: 'field' }, h('div', { class: 'seg' },
      h('button', { type: 'button', class: 'credit' + (s.kind === 'credit' ? ' sel' : ''), 'aria-pressed': String(s.kind === 'credit'), onclick: () => { s.kind = 'credit'; renderSheet(); } },
        t('credit'), h('small', {}, t('creditHint'))),
      h('button', { type: 'button', class: 'payment' + (s.kind === 'payment' ? ' sel' : ''), 'aria-pressed': String(s.kind === 'payment'), onclick: () => { s.kind = 'payment'; recompute(s); renderSheet(); } },
        t('payment'), h('small', {}, t('paymentHint'))))),
    towardsField,
    // "Paid everything": the bill this payment clears, from the ledger.
    full && s.bill && s.bill.lines.length > 0 && h('div', { class: 'field' },
      h('div', { class: 'label' }, t('clears')),
      h('div', { class: 'card answer' },
        h('ul', { class: 'answer-lines' }, billLines(s.bill).map((l) => h('li', {}, l))),
        h('p', { class: 'total' }, t('totalToPay', { amount: formatPaise(s.bill.balancePaise) })),
        h('button', { class: 'btn', type: 'button', 'data-voice': '1', onclick: () => speakSettle(s) }, t('readAloud')))),
    h('div', { class: 'field' },
      h('label', {}, t('amount'),
        h('input', {
          class: 'money', inputmode: 'decimal', value: s.amountInput, placeholder: '₹', autocomplete: 'off',
          oninput: (ev) => {
            s.amountInput = ev.target.value;
            s.amountTouched = true;
            const ok = rupeesToPaise(s.amountInput);
            document.getElementById('confirmBtn').disabled = !(s.customerId && ok) || s.saving;
            document.getElementById('amtErr').textContent = s.amountInput && !ok ? t('invalidAmount') : '';
          },
          onchange: () => renderSheet(), // refresh repeat / over-payment warnings
        })),
      full && s.balancePaise > 0 && paise === s.balancePaise
        ? h('div', { class: 'hint' }, t('fullBalanceHint', { text: s.wholeBalance.text }))
        : s.portion && s.appliesTo && paise === s.draftPaise
        ? h('div', { class: 'hint' }, t('portionOf', { portion: portionWord(s.portion), amount: formatPaise(s.appliesTo.amountPaise), item: itemOr(s.appliesTo.note) }))
        : s.amountText && paise === s.draftPaise && h('div', { class: 'hint' }, t('heardAs', { text: s.amountText })),
      h('div', { class: 'err', id: 'amtErr' }),
      s.amountOptions.length > 1 || (!paise && s.amountOptions.length)
        ? h('div', {}, h('div', { class: 'hint' }, t('whichAmount')), h('div', { class: 'chips' },
            s.amountOptions.map((o) => h('button', {
              class: 'chip' + (paise === o.paise ? ' sel' : ''), type: 'button',
              onclick: () => { s.amountInput = paiseToInput(o.paise); s.draftPaise = o.paise; s.amountText = o.text; s.amountTouched = true; renderSheet(); },
            }, `${formatPaise(o.paise)}  “${o.text}”`))))
        : null),
    h('div', { class: 'field' },
      h('label', {}, t('item'), h('input', { value: s.item, maxlength: 200, oninput: (ev) => { s.item = ev.target.value; s.noteTouched = true; } }))),
    s.error && h('div', { class: 'err' }, s.error),
    s.listeningYesNo && h('p', { class: 'yesno', role: 'status' }, t('yesNoListening')),
    s.listeningFor && h('p', { class: 'yesno', role: 'status' }, t(s.listeningFor === 'amount' ? 'listeningAmount' : 'listeningName')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: closeSheet }, t('cancel')),
      confirmBtn));

  const backdrop = h('div', { class: 'backdrop', onclick: (ev) => { if (ev.target === backdrop) closeSheet(); } }, sheet);
  document.body.append(backdrop);
}

/** "Which Ravi?" -> their mobile number, or its last 4+ digits, said or typed. */
async function pickByPhone(text) {
  const s = state.sheet;
  if (!s || !text?.trim()) return;
  s.phoneQuery = text.trim();
  s.pickBusy = true;
  s.pickMsg = null;
  renderSheet();
  try {
    const r = await api('POST', '/api/customers/pick', { candidateIds: s.candidates.map((c) => c.id), spoken: s.phoneQuery });
    if (state.sheet !== s) return;
    if (r.status === 'matched') {
      Object.assign(s, { customerId: r.customer.id, customerName: r.customer.name, customerPhone: r.customer.phone, picking: false });
      loadRecent();
      if (!s.wholeBalance) speakDraft(s);
    } else if (r.status === 'uncertain') {
      s.candidates = r.candidates;
      s.pickMsg = t('pickStillUnsure');
      if (talk(s.fromMic)) speak(s.pickMsg);
    } else {
      s.pickMsg = t('noOneWithNumber', { name: s.spokenName ?? s.candidates[0]?.name ?? '' });
      const full = mobile(s.phoneQuery);
      if (full) { s.newPhone = full; s.pickMsgNew = true; }
      if (talk(s.fromMic)) speak(s.pickMsg);
    }
  } catch (e) {
    s.pickMsg = t('error', { msg: e.message });
  }
  s.pickBusy = false;
  renderSheet();
}

/** New customer: say the mobile number and it fills the box. */
/** Mic settings for a phone number: people pause between digit groups, so wait 2.5 s of quiet before stopping. */
const PHONE_MIC = { maxMs: 20000, quietMs: 2500, forPhone: true };

/** "9876543210" -> "9 8 7 6 5, 4 3 2 1 0": read one digit at a time, with a breath in the middle. */
const spaced = (d) => d.length === 10 ? `${d.slice(0, 5).split('').join(' ')}, ${d.slice(5).split('').join(' ')}` : d.split('').join(' ');

/**
 * New customer: say the mobile number and it fills the box. Digits may come as numbers or words
 * (Tamil, Tanglish, English, "double 5"); if only part of it is heard, that part is kept and the rest asked for.
 */
function listenForNewPhone() {
  const s = state.sheet;
  if (!s) return;
  if (s.listeningForNew) { toggleMic(); return; }
  s.listeningForNew = true;
  voiceTarget = (text) => {
    s.listeningForNew = false; voiceTarget = null;
    if (state.sheet !== s) return;
    const heard = spokenDigits(text);
    const digits = (s.phoneSoFar ?? '') + heard;
    const ph = mobile(digits) ?? mobile(heard) ?? findMobileIn(text);
    if (ph) {
      Object.assign(s, { phoneSoFar: '', phoneTries: 0, newPhone: ph, error: null });
      renderSheet();
      // Read it back; hands-free, "sari" adds the customer, "venda" asks for the number again.
      askThen(s, `${t('phoneLabel')} ${spaced(ph)}. ${t('sayConfirm')}`, () => yesNoThen(s, 1, {
        ready: () => !s.customerId && !!mobile(s.newPhone),
        yes: () => addCustomer(s.newName, s.newPhone),
        no: () => { s.newPhone = ''; renderSheet(); askThen(s, t('sayPhoneAgainShort'), listenForNewPhone); },
      }));
      return;
    }
    if (heard && digits.length < 10 && (s.phoneTries ?? 0) < 2) {
      // Part of the number (they paused, or the mic stopped early): keep it, ask for the rest.
      Object.assign(s, { phoneSoFar: digits, newPhone: digits, phoneTries: (s.phoneTries ?? 0) + 1, error: null });
      renderSheet();
      askThen(s, t('sayRestOfPhone', { digits: spaced(digits), left: 10 - digits.length }), listenForNewPhone);
      return;
    }
    Object.assign(s, { phoneSoFar: '', phoneTries: 0 });
    if (heard) { s.newPhone = digits; s.error = t('badPhone', { name: s.newName }); }
    renderSheet();
    speak(heard ? t('sayPhoneAgain', { digits: spaced(digits) }) : t('needPhone', { name: s.newName }));
  };
  renderSheet();
  toggleMic(PHONE_MIC);
}

/** The sheet's own mic: the next thing heard is a phone number (to pick among same-name customers), not a new entry. */
function listenForPhone() {
  const s = state.sheet;
  if (!s) return;
  if (s.listeningForPhone) { toggleMic(); return; }
  s.listeningForPhone = true;
  voiceTarget = (text) => { s.listeningForPhone = false; voiceTarget = null; pickByPhone(spokenDigits(text) || text); };
  renderSheet();
  toggleMic(PHONE_MIC);
}

/** "98765 43210", "+91 98765-43210", "098765 43210" -> "9876543210"; null if not a mobile number (the server checks again). */
function mobile(raw) {
  let d = (raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
/** A mobile number said inside other words ("his number 98765 43210") -> "9876543210", or null. */
function findMobileIn(text) {
  for (const m of (text ?? '').matchAll(/(?:\+?91[\s-]*|0)?[6-9](?:[\s-]*\d){9}(?!\d)/g)) {
    const phone = mobile(m[0]);
    if (phone) return phone;
  }
  return mobile(spokenDigits(text)); // said in words: "nine eight seven…", "ஒன்பது எட்டு…"
}

/** "9876543210" -> "98765 43210". */
function showMobile(n) {
  return n && /^\d{10}$/.test(n) ? `${n.slice(0, 5)} ${n.slice(5)}` : (n ?? '');
}

async function addCustomer(name, phone) {
  const s = state.sheet;
  const nm = niceName(name);
  if (!nm) { s.error = t('needName'); renderSheet(); return; }
  const ph = mobile(phone);
  if (!ph) { s.error = t(phone?.trim() ? 'badPhone' : 'needPhone', { name: nm }); renderSheet(); return; }
  s.error = null;
  try {
    const { customer } = await api('POST', '/api/customers', { name: nm, phone: ph });
    state.customers.push(customer);
    Object.assign(s, { customerId: customer.id, customerName: customer.name, customerPhone: customer.phone, picking: false, search: '', pickMsg: null });
    loadRecent();
    if (s.fromMic && !s.wholeBalance) { renderSheet(); speakDraft(s); } // carry on: read the entry back
  } catch (e) {
    const ids = e.customerIds ?? [];
    const found = state.customers.filter((c) => ids.includes(c.id));
    if (e.code === 'PHONE_TAKEN' && found.length === 1) {
      // That number is already a customer: it's the same person (or the number was typed wrong).
      Object.assign(s, { customerId: found[0].id, customerName: found[0].name, customerPhone: found[0].phone, picking: false });
      toast(t('numberIsTheirs', { name: who(found[0]) }));
      loadRecent();
    } else if (e.code === 'PHONE_REQUIRED' || e.code === 'PHONE_INVALID') {
      s.error = t('badPhone', { name: nm });
    } else {
      s.error = t('error', { msg: e.message });
    }
  }
  renderSheet();
}

/**
 * The "done" reply after saving, from the ledger's numbers:
 *   "Done! Milk ₹50 fully paid. Ravi anna still has to pay ₹260 in all."
 *   "Done. ₹30 towards rice; ₹220 left on rice. …"
 */
function doneMessage(s, paise, balancePaise) {
  const name = s.customerName;
  const parts = []; // [screen, spoken]
  const amt = (p) => [formatPaise(p), spokenRupees(p) + ' ' + t('rupeesWord')];
  if (s.kind === 'payment' && s.appliesTo) {
    const item = itemOr(s.appliesTo.note);
    const left = s.appliesTo.remainingPaise - paise;
    if (left <= 0) parts.push(['doneItemPaid', { item, amount: amt(paise) }]);
    else parts.push(['doneItemPart', { item, amount: amt(paise), left: amt(left) }]);
  } else if (s.kind === 'payment') {
    parts.push(['donePaid', { name, amount: amt(paise) }]);
  } else {
    parts.push(['doneCredit', { name, item: itemOr(s.item.trim()), amount: amt(paise) }]);
  }
  parts.push(balancePaise > 0 ? ['doneBalance', { name, amount: amt(balancePaise) }]
    : balancePaise < 0 ? ['doneAdvance', { name, amount: amt(-balancePaise) }] : ['doneNothing', { name }]);
  const render = (which) => parts.map(([key, v]) => t(key, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x[which] : x])))).join(' ');
  return { text: render(0), say: render(1) };
}

async function confirmSheet() {
  const s = state.sheet;
  const paise = rupeesToPaise(s.amountInput);
  if (!s.customerId || !paise || s.saving) return;
  const body = {
    customerId: s.customerId,
    kind: s.kind,
    amountPaise: paise,
    note: s.item.trim() || null,
    // "voice" only if the amount is exactly what the speech said (or its fraction); any hand edit is "manual"
    source: s.mode === 'voice' && paise === s.draftPaise ? 'voice' : 'manual',
    transcript: s.transcript,
    idempotencyKey: s.key,
    appliesToEntryId: s.kind === 'payment' && s.appliesTo ? s.appliesTo.id : null,
  };
  s.saving = true;
  document.getElementById('confirmBtn').disabled = true;
  try {
    const r = await api('POST', '/api/entries', body);
    closeSheet();
    if (s.kind === 'payment' && s.wholeBalance && s.bill && r.balancePaise <= 0) {
      const c = state.customers.find((x) => x.id === s.customerId) ?? { id: s.customerId, name: s.customerName, phone: s.customerPhone };
      openReceipt(c, s.bill, paise, s.fromMic);
    } else {
      const done = doneMessage(s, paise, r.balancePaise);
      toast('✓ ' + done.text, { label: t('undo'), fn: () => undoEntry(r.entry.id) });
      if (talk(s.fromMic) || state.voiceMode) endTurn(done.say);
    }
    refresh();
  } catch (e) {
    if (retryable(e)) {
      state.queue.push({ ...body, customerName: s.customerName });
      saveQueue();
      closeSheet();
      toast(t('savedOffline'), { label: t('undo'), fn: () => { state.queue = state.queue.filter((q) => q.idempotencyKey !== body.idempotencyKey); saveQueue(); render(); } });
      if (talk(s.fromMic) || state.voiceMode) endTurn(t('savedOffline'));
      render();
    } else {
      s.saving = false;
      s.error = t('error', { msg: e.message });
      renderSheet();
    }
  }
}

function confirmUndo(e) {
  if (confirm(`${t('undoEntry')}\n${t(e.kind)} ${formatPaise(e.amountPaise)}${e.note ? ' · ' + e.note : ''}`)) undoEntry(e.id);
}

async function undoEntry(entryId) {
  try {
    await api('POST', `/api/entries/${entryId}/reverse`, { idempotencyKey: newKey() });
    toast(t('undone'));
  } catch (e) {
    toast(t('error', { msg: e.message }));
  }
  refresh();
}

// ---------- share ----------

async function shareCustomer(c) {
  await sendText(t('shareMsg', { shop: state.shop?.name ?? '', balance: formatPaise(c.balancePaise), url: c.shareUrl }), c.phone);
}

async function editPhone(c) {
  const v = prompt(t('phoneLabel'), c.phone ?? '');
  if (v === null) return;
  if (!mobile(v)) { toast(t('badPhone', { name: c.name })); return; }
  try {
    await api('PATCH', `/api/customers/${c.id}`, { phone: mobile(v) });
  } catch (e) {
    const owner = state.customers.find((x) => (e.customerIds ?? []).includes(x.id));
    toast(e.code === 'PHONE_TAKEN' && owner ? t('numberTaken', { name: owner.name }) : t('error', { msg: e.message }));
  }
  refresh();
}

// ---------- toast ----------

let toastTimer;
function hideToast() { clearTimeout(toastTimer); document.getElementById('toast').hidden = true; }
function toast(msg, action) {
  const el = document.getElementById('toast');
  el.replaceChildren(h('span', {}, msg));
  if (action) el.append(h('button', { onclick: () => { el.hidden = true; action.fn(); } }, action.label));
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 7000 : 3500);
}

// ---------- start ----------

document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && state.sheet && !state.locked) closeSheet(); });
window.addEventListener('online', flushQueue);
setInterval(flushQueue, 30_000);
render();
refresh().then(flushQueue);
