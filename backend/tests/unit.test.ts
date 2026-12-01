import { describe, expect, it } from 'vitest';
import { formatRupees, rupeesToPaise } from '../src/lib/money.js';
import { coreName, matchCustomer, nameKey } from '../src/lib/names.js';
import { normalizePhone } from '../src/modules/auth/auth.js';
import { upiLink } from '../src/modules/public/public.routes.js';

describe('money', () => {
  it('parses rupees to paise without floating point', () => {
    expect(rupeesToPaise('250')).toBe(25000);
    expect(rupeesToPaise('250.5')).toBe(25050);
    expect(rupeesToPaise('0.10')).toBe(10);
    expect(rupeesToPaise('₹1,250.75')).toBe(125075);
    expect(rupeesToPaise(19.99)).toBe(1999);
    expect(rupeesToPaise('1.005')).toBeNull();
    for (const bad of ['0', '-5', 'abc', '', '12.3.4', '1e3']) expect(rupeesToPaise(bad)).toBeNull();
  });
  it('formats with Indian grouping', () => {
    expect(formatRupees(125075)).toBe('₹1,250.75');
    expect(formatRupees(1000000000)).toBe('₹1,00,00,000');
    expect(formatRupees(25000)).toBe('₹250');
  });
});

describe('names', () => {
  const customers = [
    { id: '1', name: 'Ravi', note: 'Gandhi Street' },
    { id: '2', name: 'Lakshmi', note: null },
    { id: '3', name: 'Ravikumar', note: null },
    { id: '4', name: 'Selvam', note: null },
  ];
  it('strips honorifics for matching', () => {
    expect(nameKey('  Ravi   Anna ')).toBe('ravi anna');
    expect(coreName('Ravi anna')).toBe('ravi');
    expect(coreName('Selvam bro')).toBe('selvam');
  });
  it('matches the way shopkeepers say names', () => {
    expect(matchCustomer('Ravi anna', customers)).toMatchObject({ kind: 'exact', customer: { id: '1' } });
    expect(matchCustomer('lakshmi akka', customers)).toMatchObject({ kind: 'exact', customer: { id: '2' } });
    expect(matchCustomer('Selvan', customers)).toMatchObject({ kind: 'suggest', options: [{ id: '4' }] });
    expect(matchCustomer('Murugesan', customers)).toEqual({ kind: 'none' });
  });
  it('matches names heard in Tamil script', () => {
    expect(matchCustomer('ரவி', customers)).toMatchObject({ kind: 'exact', customer: { id: '1' } });
    expect(matchCustomer('செல்வம்', customers)).toMatchObject({ kind: 'exact', customer: { id: '4' } });
    expect(matchCustomer('லக்ஷ்மி அக்கா', customers)).toMatchObject({ customer: { id: '2' } });
  });
  it('asks which one when two customers share a name', () => {
    const two = [...customers, { id: '5', name: 'Ravi', note: 'milkman' }];
    const m = matchCustomer('Ravi', two);
    expect(m.kind).toBe('ambiguous');
    expect(m.kind === 'ambiguous' && m.options.map((o) => o.id).sort()).toEqual(['1', '5']);
  });
});

describe('phone and UPI', () => {
  it('normalises Indian mobile numbers', () => {
    expect(normalizePhone('98400 12345')).toBe('+919840012345');
    expect(normalizePhone('+91-98400-12345')).toBe('+919840012345');
    expect(normalizePhone('098400 12345')).toBe('+919840012345');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('5840012345')).toBeNull();
  });
  it('builds a standard UPI link', () => {
    const link = upiLink('murugan@okaxis', 'Murugan Stores', 25050, 'Khata Ravi');
    expect(link).toBe('upi://pay?pa=murugan%40okaxis&pn=Murugan+Stores&am=250.50&cu=INR&tn=Khata+Ravi');
  });
});

describe('CORS origins', async () => {
  const { isAllowedOrigin } = await import('../src/config.js');
  it('allows the app on Vercel and the configured origin, not other sites', () => {
    expect(isAllowedOrigin('https://voice-khata.vercel.app')).toBe(true);
    expect(isAllowedOrigin('https://voice-khata-git-main-asmitha.vercel.app')).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('https://evil.example.com')).toBe(false);
    expect(isAllowedOrigin('https://vercel.app.evil.com')).toBe(false);
    expect(isAllowedOrigin(undefined)).toBe(true);
  });
});
