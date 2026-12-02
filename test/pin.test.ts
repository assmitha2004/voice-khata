// PIN lock: stored only as a salted hash; wrong tries slow down; removing it needs nothing on the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setPin, checkPin, pinInfo, clearPin, validPin, lockedOutFor } from '../public/pin.js';

type FakeStorage = Storage & { m: Map<string, string> };
const store = (): FakeStorage => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m } as unknown as FakeStorage;
};

test('PIN: 4-6 digits, saved as a salted hash, right and wrong PINs', async () => {
  assert.ok(validPin('1234') && validPin('123456'));
  assert.ok(!validPin('123') && !validPin('1234567') && !validPin('12a4'));
  const s = store();
  assert.equal(pinInfo(s), null);
  await setPin('4821', s);
  assert.deepEqual(pinInfo(s), { length: 4 });
  assert.ok(![...s.m.values()].some((v) => v.includes('4821')), 'the PIN itself is never stored');
  assert.equal((await checkPin('4821', Date.now(), s)).ok, true);
  assert.equal((await checkPin('0000', Date.now(), s)).ok, false);
  await setPin('4821', s);
  const a = JSON.parse(s.m.get('vk.pin')!).hash;
  await setPin('4821', s);
  assert.notEqual(JSON.parse(s.m.get('vk.pin')!).hash, a, 'new salt each time');
  clearPin(s);
  assert.equal(pinInfo(s), null);
});

test('PIN: after 5 wrong tries the phone makes you wait, longer each time', async () => {
  const s = store();
  await setPin('4821', s);
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) assert.equal((await checkPin('1111', t0, s)).waitMs, 0);
  const fifth = await checkPin('1111', t0, s);
  assert.equal(fifth.waitMs, 30_000);
  // Even the right PIN is refused while waiting.
  assert.equal((await checkPin('4821', t0 + 1000, s)).ok, false);
  assert.equal(lockedOutFor(t0 + 31_000, s), 0);
  assert.equal((await checkPin('1111', t0 + 31_000, s)).waitMs, 60_000);
  assert.equal((await checkPin('4821', t0 + 100_000, s)).ok, true, 'right PIN after the wait');
  assert.equal(lockedOutFor(t0 + 100_000, s), 0, 'counter reset');
});
