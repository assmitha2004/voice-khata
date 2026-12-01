import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, daysSince, rememberCustomers, rupees, type Customer, type Summary } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EntrySheet } from '../components/EntrySheet';
import { VoiceAssistant } from '../components/VoiceAssistant';
import { ClaimsBanner } from '../components/Claims';
import { useOutbox } from '../lib/offline';

type Filter = 'owing' | 'all' | 'recent';

export default function Home() {
  const { shop } = useAuth();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('owing');
  const [adding, setAdding] = useState(false);
  const [talking, setTalking] = useState(false);
  const outbox = useOutbox();
  const reminders = useQuery({ queryKey: ['reminders'], queryFn: () => api<{ due: unknown[] }>('/reminders') });

  const summary = useQuery({ queryKey: ['summary'], queryFn: () => api<Summary>('/summary') });
  const params = new URLSearchParams({ sort: filter === 'recent' ? 'recent' : filter === 'all' ? 'name' : 'balance' });
  if (filter === 'owing') params.set('owing', 'true');
  if (q.trim()) params.set('q', q.trim());
  const customers = useQuery({ queryKey: ['customers', filter, q.trim()], queryFn: () => api<{ customers: Customer[] }>(`/customers?${params}`).then((r) => rememberCustomers(r.customers)) });

  const s = summary.data;
  return (
    <div className="app">
      <header className="topbar">
        <h1>{shop?.name}<div className="sub">Vanakkam, {shop?.ownerName} 🙏</div></h1>
        <Link to="/settings" className="icon-btn" aria-label="Settings">⚙︎</Link>
      </header>

      <section className="card hero" aria-label="Today">
        <div className="label">Customers owe you</div>
        <div className="big num">{s ? rupees(s.outstandingPaise) : '—'}</div>
        <div className="row">
          <div className="pill"><b className="num">{s ? rupees(s.givenOnCreditPaise) : '—'}</b><span>Given on credit today</span></div>
          <div className="pill"><b className="num">{s ? rupees(s.collectedPaise) : '—'}</b><span>Collected today</span></div>
        </div>
      </section>

      {outbox.length > 0 && (
        <div className="banner warn" role="status">📶 {outbox.length} entr{outbox.length === 1 ? 'y' : 'ies'} saved on this phone, will send when the internet is back.</div>
      )}
      <ClaimsBanner />
      <div className="quick-links">
        <Link className="btn ghost" to="/reminders">⏰ Reminders{reminders.data?.due.length ? <span className="badge">{reminders.data.due.length}</span> : null}</Link>
        <Link className="btn ghost" to="/settings">⚙︎ Shop settings</Link>
      </div>

      <input className="search" type="search" placeholder="Search customer…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers" />
      <div className="tabs" role="group" aria-label="Filter customers">
        {([['owing', `Owing${s ? ` (${s.customersOwing})` : ''}`], ['recent', 'Recent'], ['all', 'All']] as const).map(([f, label]) => (
          <button key={f} className="tab" aria-pressed={filter === f} onClick={() => setFilter(f)}>{label}</button>
        ))}
      </div>

      <div className="card">
        {customers.isLoading ? <div className="empty">Loading…</div>
          : customers.error ? <div className="empty">{(customers.error as Error).message}</div>
          : !customers.data?.length ? (
            <div className="empty">{q ? `No customer called “${q}”.` : filter === 'owing' ? 'Nobody owes you anything right now 🎉' : 'No customers yet. Tap “New entry” to add the first one.'}</div>
          ) : (
            <ul className="list">
              {customers.data.map((c) => {
                const days = daysSince(c.oldestUnpaidAt);
                return (
                  <li key={c.id}>
                    <Link className="row-link" to={`/customers/${c.id}`}>
                      <span className="avatar" aria-hidden>{c.name.slice(0, 1).toUpperCase()}</span>
                      <span className="grow">
                        <div className="name">{c.name}</div>
                        <div className="meta">
                          {c.note ? `${c.note} · ` : ''}
                          {c.balancePaise > 0 && days !== null
                            ? <span className={days >= 15 ? 'late' : undefined}>pending {days === 0 ? 'since today' : `${days} day${days === 1 ? '' : 's'}`}</span>
                            : c.lastEntryAt ? 'all settled' : 'no entries yet'}
                        </div>
                      </span>
                      <span className={`amt num ${c.balancePaise > 0 ? 'owe' : 'clear'}`}>
                        {rupees(Math.abs(c.balancePaise))}
                        <small>{c.balancePaise > 0 ? 'owes' : c.balancePaise < 0 ? 'advance' : 'settled'}</small>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
      </div>

      <div className="fab-row">
        <button className="btn primary fab-mic" onClick={() => setTalking(true)} aria-label="Speak">🎙</button>
        <button className="btn ghost" style={{ background: 'var(--card)', padding: '16px 22px' }} onClick={() => setAdding(true)}>＋ Type entry</button>
      </div>
      {adding && <EntrySheet onClose={() => setAdding(false)} />}
      {talking && <VoiceAssistant onClose={() => setTalking(false)} />}
    </div>
  );
}
