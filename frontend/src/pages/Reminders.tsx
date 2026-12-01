import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rupees } from '../lib/api';

interface Due { customerId: string; name: string; note: string | null; phone: string | null; balancePaise: number; days: number; message: string; whatsappUrl: string }

export default function Reminders() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['reminders'], queryFn: () => api<{ afterDays: number; due: Due[] }>('/reminders') });
  const sent = useMutation({
    mutationFn: (id: string) => api(`/reminders/${id}/sent`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reminders'] }),
  });
  const setDays = useMutation({
    mutationFn: (afterDays: number) => api('/reminders/settings', { method: 'PUT', body: { afterDays } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reminders'] }),
  });
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="icon-btn" aria-label="Back">←</Link>
        <h1>Reminders</h1>
      </header>
      <label className="field">
        <span>Remind when dues are older than</span>
        <select value={q.data?.afterDays ?? 7} onChange={(e) => setDays.mutate(Number(e.target.value))}>
          {[3, 7, 10, 15, 30].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </label>
      <p className="hint">Each reminder opens WhatsApp with a polite message and the customer’s khata link. Nobody is reminded more than once in 3 days.</p>
      <div className="card">
        {q.isLoading ? <div className="empty">Loading…</div> : !q.data?.due.length ? <div className="empty">Nobody needs a reminder right now 🎉</div> : (
          <ul className="list">
            {q.data.due.map((d) => (
              <li key={d.customerId} className="entry">
                <div className="grow">
                  <div className="name">{d.name}{d.note ? <span className="meta"> · {d.note}</span> : null}</div>
                  <div className="meta"><span className="late">{rupees(d.balancePaise)}</span> · pending {d.days} days{!d.phone ? ' · no phone saved' : ''}</div>
                </div>
                <a className="btn paid" href={d.whatsappUrl} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => sent.mutate(d.customerId), 500)}>Send</a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
