import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rupeesToPaise, formatPaise, paiseToUpiAmount, MoneyError, MAX_ENTRY_PAISE } from '../src/money.ts';

test('rupeesToPaise parses common spoken/typed forms exactly', () => {
  assert.equal(rupeesToPaise('250'), 25000);
  assert.equal(rupeesToPaise('250.5'), 25050);
  assert.equal(rupeesToPaise('250.05'), 25005);
  assert.equal(rupeesToPaise('₹1,250.75'), 125075);
  assert.equal(rupeesToPaise('Rs. 40'), 4000);
  assert.equal(rupeesToPaise(' 0.10 '), 10);
  // classic float trap: 0.1 + 0.2 style errors cannot happen
  assert.equal(rupeesToPaise('19.99'), 1999);
});

test('rupeesToPaise rejects bad input', () => {
  for (const bad of ['', 'abc', '-5', '0', '0.00', '1.234', '1e3', '12.', '.5', '250 rupees', '10000001']) {
    assert.throws(() => rupeesToPaise(bad), MoneyError, bad);
  }
});

test('max entry cap catches mis-heard extra zeros', () => {
  assert.equal(rupeesToPaise('1000000'), MAX_ENTRY_PAISE);
  assert.throws(() => rupeesToPaise('1000000.01'), MoneyError);
});

test('formatPaise uses Indian grouping and hides .00', () => {
  assert.equal(formatPaise(25000), '₹250');
  assert.equal(formatPaise(25050), '₹250.50');
  assert.equal(formatPaise(12500005), '₹1,25,000.05');
  assert.equal(formatPaise(-4000), '-₹40');
  assert.equal(formatPaise(0), '₹0');
});

test('paiseToUpiAmount always has two decimals', () => {
  assert.equal(paiseToUpiAmount(25000), '250.00');
  assert.equal(paiseToUpiAmount(5), '0.05');
});
