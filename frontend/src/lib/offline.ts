/**
 * Offline entries. When the shop has no network, an entry is saved on the phone
 * and sent later. Each entry already carries its idempotency key, so sending it
 * again after a timeout can never record it twice on the server.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

const KEY = 'vk_outbox';
export interface QueuedEntry { customerId: string; customerName: string; type: 'CREDIT' | 'PAYMENT'; amount: string; items: string[]; occurredAt: string; idempotencyKey: string; source?: string; transcript?: string | null }

let listeners: (() => void)[] = [];
const emit = () => listeners.forEach((l) => l());

function read(): QueuedEntry[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; }
}
function write(q: QueuedEntry[]) {
  try { localStorage.setItem(KEY, JSON.stringify(q)); } catch { /* storage full / private */ }
  snapshot = q;
  emit();
}
let snapshot = read();

export function enqueue(e: QueuedEntry) { write([...read(), e]); }

export function useOutbox(): QueuedEntry[] {
  return useSyncExternalStore((l) => { listeners.push(l); return () => { listeners = listeners.filter((x) => x !== l); }; }, () => snapshot);
}

let flushing = false;
/** Sends queued entries in order. Stops at the first network failure; drops entries the server rejects as invalid. */
export async function flushOutbox(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const e of read()) {
      try {
        await api('/entries', { method: 'POST', body: e });
        sent++;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 0 || err.status >= 500 || err.status === 429)) break; // still offline / server busy: retry later
        console.warn('Dropping queued entry the server rejected', e, err);
      }
      write(read().filter((x) => x.idempotencyKey !== e.idempotencyKey));
    }
  } finally {
    flushing = false;
  }
  return sent;
}

/** Flushes on start, when the network comes back, and every 30 s while items wait. */
export function useOutboxSync(enabled: boolean) {
  const qc = useQueryClient();
  const pending = useOutbox().length;
  useEffect(() => {
    if (!enabled) return;
    const go = () => flushOutbox().then((n) => { if (n) qc.invalidateQueries(); });
    go();
    window.addEventListener('online', go);
    const t = pending ? setInterval(go, 30_000) : undefined;
    return () => { window.removeEventListener('online', go); if (t) clearInterval(t); };
  }, [enabled, pending, qc]);
}
