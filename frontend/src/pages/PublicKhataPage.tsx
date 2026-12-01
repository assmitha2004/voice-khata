import { useCallback, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rupees, when, type PublicKhata } from '../lib/api';
import { useCustomerLive } from '../lib/live';
import { Proof } from '../components/Proof';

/** What the customer sees when they open their link. No login, read-only, updates live. */
export default function PublicKhataPage() {
  const { token } = useParams<{ token: string }>();
  const q = useQuery({
    queryKey: ['public', token],
    queryFn: () => api<PublicKhata>(`/public/c/${token}`, { auth: false }),
    retry: false,
  });
  const qc = useQueryClient();
  const refetch = useCallback(() => { void qc.invalidateQueries({ queryKey: ['public', token] }); }, [qc, token]);
  useCustomerLive(token, refetch);
  const [claiming, setClaiming] = useState(false);
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState('');
  const claim = useMutation({
    mutationFn: () => api(`/public/c/${token}/claim`, { method: 'POST', auth: false, body: { amount, upiRef: ref.trim() || null } }),
    onSuccess: () => { setClaiming(false); refetch(); },
  });

  if (q.isLoading) return <div className="center">Loading your khata…</div>;
  if (q.error || !q.data) return <div className="center">This link is not valid any more. Please ask the shop for a new one.</div>;
  const k = q.data;
  return (
    <main className="public">
      <div className="shop">{k.shopName}</div>
      <h1 style={{ margin: '4px 0 12px' }}>Vanakkam, {k.customerName}</h1>
      <section className="card balance">
        <div className="label">{k.balancePaise > 0 ? 'You owe' : k.balancePaise < 0 ? 'Paid in advance' : 'All settled. Thank you!'}</div>
        <div className={`big num ${k.balancePaise > 0 ? 'owe' : 'clear'}`}>{rupees(Math.abs(k.balancePaise))}</div>
        <div className="meta">Updates live when the shop adds an entry</div>
      </section>

      {k.pendingClaim ? (
        <div className="banner claim">⏳ You told the shop you paid {rupees(k.pendingClaim.amountPaise)}. Waiting for them to confirm.</div>
      ) : k.balancePaise > 0 && (
        <>
          {k.upiLink && <a className="btn paid lg block" href={k.upiLink} onClick={() => { setAmount(String(k.balancePaise / 100)); setTimeout(() => setClaiming(true), 800); }}>Pay {rupees(k.balancePaise)} by UPI</a>}
          {!claiming ? (
            <p style={{ textAlign: 'center', marginTop: 10 }}><button className="link-btn" onClick={() => { setAmount(String(k.balancePaise / 100)); setClaiming(true); }}>Already paid? Tell the shop</button></p>
          ) : (
            <form className="card" style={{ padding: 14, marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); claim.mutate(); }}>
              <label className="field"><span>Amount you paid (₹)</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} /></label>
              <label className="field"><span>UPI reference (optional, last 4 digits)</span><input value={ref} maxLength={40} onChange={(e) => setRef(e.target.value)} /></label>
              {claim.error && <div className="error">{(claim.error as Error).message}</div>}
              <button className="btn paid block" disabled={!amount || claim.isPending}>I’ve paid ₹{amount || '0'}</button>
              <p className="hint" style={{ marginTop: 8 }}>The shop checks their UPI app and confirms. Your balance updates then.</p>
            </form>
          )}
        </>
      )}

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
                  <Proof voiceId={e.voiceId} photoId={e.photoId} publicToken={token} />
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
