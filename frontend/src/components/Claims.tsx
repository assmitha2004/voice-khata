import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rupees, when } from '../lib/api';

interface Claim { id: string; customerId: string; customerName: string; customerNote: string | null; amountPaise: number; upiRef: string | null; createdAt: string }

/** Customers who tapped "I've paid": confirm once you see the money in your UPI app. */
export function ClaimsBanner() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['claims'], queryFn: () => api<{ claims: Claim[] }>('/claims').then((r) => r.claims) });
  const act = useMutation({
    mutationFn: ({ id, ok }: { id: string; ok: boolean }) => api(`/claims/${id}/${ok ? 'confirm' : 'reject'}`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: Error) => alert(e.message),
  });
  if (!q.data?.length) return null;
  return (
    <>
      {q.data.map((c) => (
        <div key={c.id} className="banner claim" role="status">
          <span className="grow">
            <b>{c.customerName} says they paid {rupees(c.amountPaise)}</b>
            <span className="meta">{when(c.createdAt)}{c.upiRef ? ` · UPI ref ${c.upiRef}` : ''} · check your UPI app first</span>
          </span>
          <button className="btn paid" disabled={act.isPending} onClick={() => act.mutate({ id: c.id, ok: true })}>Got it ✓</button>
          <button className="btn ghost" disabled={act.isPending} onClick={() => { if (confirm(`Mark ${c.customerName}'s payment as not received?`)) act.mutate({ id: c.id, ok: false }); }}>Not received</button>
        </div>
      ))}
    </>
  );
}
