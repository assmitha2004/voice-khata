export const TOKEN_KEY = 'vk_token';

const base = import.meta.env.VITE_API_URL ?? '/api';

function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(t: string | null) {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
}

export class ApiError extends Error {
  status: number;
  details?: { path: string; message: string }[];
  constructor(status: number, message: string, details?: { path: string; message: string }[]) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

let onUnauthorized: () => void = () => {};
export const setOnUnauthorized = (fn: () => void) => { onUnauthorized = fn; };

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token && init.auth !== false) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  } catch {
    throw new ApiError(0, 'No internet connection. Please try again.');
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && init.auth !== false && token) onUnauthorized();
    const details = data?.error?.details;
    const first = Array.isArray(details) && details[0]?.message;
    throw new ApiError(res.status, first || data?.error?.message || `Request failed (${res.status})`, details);
  }
  return data as T;
}

/** A fresh key per user action, so retries of the same action are never recorded twice. */
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** 125075 -> "₹1,250.75" */
export function rupees(paise: number): string {
  const abs = Math.abs(paise);
  const r = Math.floor(abs / 100).toLocaleString('en-IN');
  const p = abs % 100;
  return `${paise < 0 ? '-' : ''}₹${r}${p ? `.${String(p).padStart(2, '0')}` : ''}`;
}

export function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' }) + `, ${time}`;
}

export function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}

// ---------- types ----------
export interface Shop { id: string; name: string; ownerName: string; phone: string; upiId: string | null; language: 'ta' | 'en' }
export interface Customer { id: string; name: string; note: string | null; phone: string | null; balancePaise: number; publicToken: string; lastEntryAt: string | null; oldestUnpaidAt: string | null }
export type EntryType = 'CREDIT' | 'PAYMENT' | 'REVERSAL';
export interface Entry { id: string; customerId: string; type: EntryType; amountPaise: number; deltaPaise: number; items: string[]; note: string | null; source: string; transcript?: string | null; voiceMediaId?: string | null; photoMediaId?: string | null; reversesId: string | null; reversedBy?: string | null; occurredAt: string; customerName?: string }
export interface Summary { date: string; givenOnCreditPaise: number; collectedPaise: number; entryCount: number; outstandingPaise: number; customersOwing: number; customerCount: number; topOwing: { id: string; name: string; note: string | null; balancePaise: number }[] }
export interface PublicKhata { customerName: string; shopName: string; language: string; balancePaise: number; upiLink: string | null; pendingClaim: { amountPaise: number; createdAt: string } | null; entries: { type: EntryType; amountPaise: number; deltaPaise: number; items: string[]; occurredAt: string; cancelled: boolean; voiceId: string | null; photoId: string | null }[] }

// ---------- customers kept on the phone, so entries can be made offline ----------
const CUSTOMERS_KEY = 'vk_customers';
export function rememberCustomers(list: Customer[]) {
  try {
    const known = new Map<string, Customer>(JSON.parse(localStorage.getItem(CUSTOMERS_KEY) ?? '[]').map((c: Customer) => [c.id, c]));
    for (const c of list) known.set(c.id, c);
    localStorage.setItem(CUSTOMERS_KEY, JSON.stringify([...known.values()].slice(-2000)));
  } catch { /* ignore */ }
  return list;
}
export function rememberedCustomers(): Customer[] {
  try { return (JSON.parse(localStorage.getItem(CUSTOMERS_KEY) ?? '[]') as Customer[]).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; }
}
