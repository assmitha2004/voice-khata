// PIN lock for the shop phone: keeps staff, children and customers at the counter out of the notebook.
// The PIN never leaves the phone and is stored only as a salted PBKDF2 hash.
// (It guards the screen; the records themselves are protected on the server by the shop key.)

const KEY = 'vk.pin';
const FAILS = 'vk.pinFails';
const ITER = 150_000;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((x) => parseInt(x, 16)));

async function derive(pin, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}

/** 4 to 6 digits. */
export const validPin = (pin) => /^\d{4,6}$/.test(pin ?? '');

export function pinInfo(store = localStorage) {
  try {
    const v = JSON.parse(store.getItem(KEY) || 'null');
    return v && v.hash ? { length: v.length } : null;
  } catch { return null; }
}

export async function setPin(pin, store = localStorage) {
  if (!validPin(pin)) throw new Error('PIN must be 4 to 6 digits');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  store.setItem(KEY, JSON.stringify({ v: 1, salt: hex(salt), iter: ITER, length: pin.length, hash: await derive(pin, salt, ITER) }));
  store.removeItem(FAILS);
}

export function clearPin(store = localStorage) {
  store.removeItem(KEY);
  store.removeItem(FAILS);
}

/** Wrong tries: after 5 the phone waits 30 s, then twice as long each time (max 15 min). */
export function lockedOutFor(now = Date.now(), store = localStorage) {
  const f = JSON.parse(store.getItem(FAILS) || '{"count":0,"until":0}');
  return Math.max(0, (f.until || 0) - now);
}

/** Check a PIN. Returns { ok } or { ok:false, waitMs } when too many wrong tries. */
export async function checkPin(pin, now = Date.now(), store = localStorage) {
  const wait = lockedOutFor(now, store);
  if (wait > 0) return { ok: false, waitMs: wait };
  const v = JSON.parse(store.getItem(KEY) || 'null');
  if (!v) return { ok: true };
  const ok = (await derive(pin, unhex(v.salt), v.iter)) === v.hash;
  if (ok) { store.removeItem(FAILS); return { ok: true }; }
  const f = JSON.parse(store.getItem(FAILS) || '{"count":0,"until":0}');
  f.count += 1;
  if (f.count >= 5) f.until = now + Math.min(15 * 60_000, 30_000 * 2 ** (f.count - 5));
  store.setItem(FAILS, JSON.stringify(f));
  return { ok: false, waitMs: Math.max(0, (f.until || 0) - now), tries: f.count };
}
