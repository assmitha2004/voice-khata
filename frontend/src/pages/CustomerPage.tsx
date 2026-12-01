import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, daysSince, newKey, rupees, when, type Customer, type Entry } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EntrySheet } from '../components/EntrySheet';
import { Proof } from '../components/Proof';

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { shop } = useAuth();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<'CREDIT' | 'PAYMENT' | null>(null);
  const [copied, setCopied] = useState(false);
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api<{ customer: Customer; entries: Entry[] }>(`/customers/${id}`) });

  const cancel = useMutation({
    mutationFn: (entryId: string) => api(`/entries/${entryId}/reverse`, { method: 'POST', body: { idempotencyKey: newKey(), reason: 'Cancelled by shop' } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['customer', id] }); qc.invalidateQueries({ queryKey: ['customers'] }); qc.invalidateQueries({ queryKey: ['summary'] }); },
    onError: (e: Error) => alert(e.message),
  });

  if (q.isLoading) return <div className="center">Loading…</div>;
  if (q.error || !q.data) return <div className="center">{(q.error as Error)?.message ?? 'Not found'}<p><Link to="/">Back</Link></p></div>;
  const { customer: c, entries } = q.data;
  const link = `${window.location.origin}/c/${c.publicToken}`;
  const days = daysSince(c.oldestUnpaidAt);
  const msg = c.balancePaise > 0
    ? `Vanakkam ${c.name}, your balance at ${shop?.name} is ${rupees(c.balancePaise)}. See details and pay here: ${link}`
    : `Vanakkam ${c.name}, here is your khata at ${shop?.name}: ${link}`;
  const wa = `https://wa.me/${c.phone ? c.phone.replace(/\D/g, '') : ''}?text=${encodeURIComponent(msg)}`;

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="icon-btn" aria-label="Back">←</Link>
        <h1>{c.name}{c.note ? <div className="sub">{c.note}</div> : null}</h1>
      </header>

      <section className="card balance">
        <div className="label">{c.balancePaise > 0 ? 'Owes you' : c.balancePaise < 0 ? 'Paid in advance' : 'All settled'}</div>
        <div className={`big num ${c.balancePaise > 0 ? 'owe' : 'clear'}`}>{rupees(Math.abs(c.balancePaise))}</div>
        {c.balancePaise > 0 && days !== null && <div className={days >= 15 ? 'late' : 'meta'}>Pending {days === 0 ? 'since today' : `for ${days} day${days === 1 ? '' : 's'}`}</div>}
      </section>

      <div className="actions">
        <button className="btn owe lg" onClick={() => setSheet('CREDIT')}>Gave credit</button>
        <button className="btn paid lg" onClick={() => setSheet('PAYMENT')}>Got payment</button>
      </div>
      <div className="share">
        <a className="btn ghost" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>
        <button className="btn ghost" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { prompt('Copy this link', link); } }}>
          {copied ? 'Copied ✓' : 'Copy khata link'}
        </button>
      </div>

      <div className="section-title">History</div>
      <div className="card">
        {!entries.length ? <div className="empty">No entries yet.</div> : (
          <ul className="list">
            {entries.map((e) => {
              const cancelled = !!e.reversedBy;
              return (
                <li key={e.id} className={`entry ${cancelled ? 'cancelled' : ''}`}>
                  <span className={`dot ${e.type}`} aria-hidden />
                  <div className="grow">
                    <div className="what">
                      {e.type === 'CREDIT' ? 'Credit' : e.type === 'PAYMENT' ? 'Payment' : 'Cancelled an entry'}
                      {e.items.length ? <span className="meta" style={{ fontWeight: 400 }}> · {e.items.join(', ')}</span> : null}
                    </div>
                    <div className="meta">{when(e.occurredAt)}{e.source === 'VOICE' ? ' · 🎙 voice' : ''}{e.note ? ` · ${e.note}` : ''}</div>
                    <Proof voiceId={e.voiceMediaId} photoId={e.photoMediaId} transcript={e.transcript} />
                    {e.type !== 'REVERSAL' && !cancelled && (
                      <button className="link-btn" disabled={cancel.isPending}
                        onClick={() => { if (confirm(`Cancel this ${e.type === 'CREDIT' ? 'credit' : 'payment'} of ${rupees(e.amountPaise)}? It stays in history as cancelled.`)) cancel.mutate(e.id); }}>
                        Cancel entry
                      </button>
                    )}
                  </div>
                  <span className={`amt num ${e.deltaPaise > 0 ? 'owe' : 'clear'}`}>{e.deltaPaise > 0 ? '+' : '−'}{rupees(e.amountPaise)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {sheet && <EntrySheet customer={c} initialType={sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}
