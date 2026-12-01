import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, rupees, when, type PublicKhata } from '../lib/api';

/** What the customer sees when they open their link. No login, read-only. */
export default function PublicKhataPage() {
  const { token } = useParams<{ token: string }>();
  const q = useQuery({
    queryKey: ['public', token],
    queryFn: () => api<PublicKhata>(`/public/c/${token}`, { auth: false }),
    refetchInterval: 15_000, // live-ish until Socket.IO arrives in week 3
    retry: false,
  });
  if (q.isLoading) return <div className="center">Loading your khata…</div>;
  if (q.error || !q.data) return <div className="center">This link is not valid any more. Please ask the shop for a new one.</div>;
  const k = q.data;
  return (
    <main className="public">
      <div className="shop">{k.shopName}</div>
      <h1 style={{ margin: '4px 0 12px' }}>Vanakkam, {k.customerName}</h1>
      <section className="card balance">
        <div className="label">{k.balancePaise > 0 ? 'You owe' : k.balancePaise < 0 ? 'Paid in advance' : 'All settled — thank you!'}</div>
        <div className={`big num ${k.balancePaise > 0 ? 'owe' : 'clear'}`}>{rupees(Math.abs(k.balancePaise))}</div>
      </section>
      {k.upiLink && (
        <a className="btn paid lg block" href={k.upiLink}>Pay {rupees(k.balancePaise)} by UPI</a>
      )}
      {k.upiLink && <p className="hint" style={{ textAlign: 'center', marginTop: 8 }}>Opens GPay, PhonePe or Paytm. The shop will mark it paid.</p>}
      <div className="section-title">Your entries</div>
      <div className="card">
        {!k.entries.length ? <div className="empty">No entries yet.</div> : (
          <ul className="list">
            {k.entries.filter((e) => e.type !== 'REVERSAL').map((e, i) => (
              <li key={i} className={`entry ${e.cancelled ? 'cancelled' : ''}`}>
                <span className={`dot ${e.type}`} aria-hidden />
                <div className="grow">
                  <div className="what">{e.type === 'CREDIT' ? 'Bought on credit' : 'Paid'}{e.items.length ? <span className="meta" style={{ fontWeight: 400 }}> · {e.items.join(', ')}</span> : null}</div>
                  <div className="meta">{when(e.occurredAt)}{e.cancelled ? ' · cancelled by shop' : ''}</div>
                </div>
                <span className={`amt num ${e.deltaPaise > 0 ? 'owe' : 'clear'}`}>{rupees(e.amountPaise)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="hint" style={{ textAlign: 'center', marginTop: 20 }}>Kept with Voice Khata</p>
    </main>
  );
}
