import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, newKey, rememberCustomers, rememberedCustomers, rupees, type Customer, type Entry } from '../lib/api';
import { compressImage, uploadRaw } from '../lib/media';
import { enqueue } from '../lib/offline';

type Kind = 'CREDIT' | 'PAYMENT';

/**
 * Add a credit or payment. If no customer is fixed, the shopkeeper picks one
 * (or adds a new one by typing a name that doesn't exist yet).
 */
export function EntrySheet({ customer: fixed, initialType = 'CREDIT', onClose }: { customer?: Customer; initialType?: Kind; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState<Kind>(initialType);
  const [customer, setCustomer] = useState<Customer | null>(fixed ?? null);
  const [search, setSearch] = useState('');
  const [amount, setAmount] = useState('');
  const [itemText, setItemText] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ id: string; preview: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  // One key per sheet: double taps and network retries can't record it twice.
  const key = useRef(newKey());
  const amountRef = useRef<HTMLInputElement>(null);

  const customers = useQuery({
    queryKey: ['customers', 'all'],
    queryFn: () => api<{ customers: Customer[] }>('/customers?sort=name').then((r) => rememberCustomers(r.customers)).catch((e) => {
      // Offline: use the customers this phone already knows.
      if (e instanceof ApiError && e.status === 0) return rememberedCustomers();
      throw e;
    }),
    enabled: !fixed,
  });
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = customers.data ?? [];
    return q ? all.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 8) : all.slice(0, 8);
  }, [customers.data, search]);
  const exactExists = (customers.data ?? []).some((c) => c.name.toLowerCase() === search.trim().toLowerCase());

  useEffect(() => { if (customer) amountRef.current?.focus(); }, [customer]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const addCustomer = useMutation({
    mutationFn: (name: string) => api<{ customer: Customer }>('/customers', { method: 'POST', body: { name } }).then((r) => r.customer),
    onSuccess: (c) => { setCustomer(c); qc.invalidateQueries({ queryKey: ['customers'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const save = useMutation({
    mutationFn: async () => {
      const pending = itemText.trim() ? [...items, itemText.trim()] : items;
      const body = { customerId: customer!.id, type, amount: amount.trim(), items: pending, occurredAt: new Date().toISOString(), idempotencyKey: key.current, photoMediaId: photo?.id ?? null, source: photo ? 'PHOTO' : 'TYPED' };
      try {
        return await api<{ entry: Entry; balancePaise: number }>('/entries', { method: 'POST', body });
      } catch (e) {
        // No network: keep it on the phone and send it when the network is back.
        if (e instanceof ApiError && e.status === 0 && !photo) {
          enqueue({ ...body, customerName: customer!.name, photoMediaId: undefined } as never);
          return null;
        }
        throw e;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['customer', customer!.id] });
      qc.invalidateQueries({ queryKey: ['summary'] });
      onClose();
    },
    onError: (e: Error) => setError(e.message),
  });

  const addItem = () => {
    const t = itemText.trim().replace(/,$/, '');
    if (t && !items.includes(t)) setItems([...items, t]);
    setItemText('');
  };

  return (
    <div className="backdrop" onClick={onClose} role="presentation">
      <div className="sheet" role="dialog" aria-modal="true" aria-label="New entry" onClick={(e) => e.stopPropagation()}>
        <h2>{customer ? customer.name : 'New entry'}{customer?.note ? <span className="meta"> · {customer.note}</span> : null}</h2>

        <div className="seg" role="group" aria-label="Entry type">
          <button type="button" className="CREDIT" aria-pressed={type === 'CREDIT'} onClick={() => setType('CREDIT')}>Gave on credit</button>
          <button type="button" className="PAYMENT" aria-pressed={type === 'PAYMENT'} onClick={() => setType('PAYMENT')}>Got payment</button>
        </div>

        {!customer ? (
          <>
            <label className="field">
              <span>Customer</span>
              <input autoFocus placeholder="Type a name, e.g. Ravi" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <div className="card picker" role="listbox" aria-label="Customers">
              {matches.map((c) => (
                <button key={c.id} type="button" role="option" aria-selected={false} onClick={() => setCustomer(c)}>
                  <span><b>{c.name}</b>{c.note ? <span className="meta"> · {c.note}</span> : null}</span>
                  <span className={`num ${c.balancePaise > 0 ? 'late' : 'meta'}`}>{rupees(c.balancePaise)}</span>
                </button>
              ))}
              {search.trim() && !exactExists && (
                <button type="button" onClick={() => addCustomer.mutate(search.trim())} disabled={addCustomer.isPending}>
                  <span>+ Add new customer <b>“{search.trim()}”</b></span>
                </button>
              )}
              {!matches.length && !search.trim() && <div className="empty">No customers yet. Type a name to add one.</div>}
            </div>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); setError(null); save.mutate(); }}>
            <label className="field">
              <span>Amount (₹)</span>
              <input ref={amountRef} className="amount-input num" inputMode="decimal" placeholder="0" value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Amount in rupees" />
            </label>
            {type === 'CREDIT' && (
              <>
                <label className="field">
                  <span>Items (optional)</span>
                  <input placeholder="rice, oil… press Enter after each" value={itemText}
                    onChange={(e) => { const v = e.target.value; if (v.endsWith(',')) { setItemText(v); setTimeout(addItem); } else setItemText(v); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && itemText.trim()) { e.preventDefault(); addItem(); } }} />
                </label>
                {items.length > 0 && (
                  <div className="chips">
                    {items.map((it) => <span className="chip" key={it}>{it}<button type="button" aria-label={`Remove ${it}`} onClick={() => setItems(items.filter((x) => x !== it))}>×</button></span>)}
                  </div>
                )}
              </>
            )}
            <div className="photo-row">
              {photo ? (
                <><img src={photo.preview} alt="Bill" className="thumb" /><button type="button" className="link-btn" onClick={() => setPhoto(null)}>Remove bill photo</button></>
              ) : (
                <label className="btn ghost" style={{ cursor: 'pointer' }}>
                  {photoBusy ? 'Uploading…' : '📷 Add bill photo'}
                  <input type="file" accept="image/*" capture="environment" hidden disabled={photoBusy} onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    setPhotoBusy(true); setError(null);
                    try {
                      const blob = await compressImage(f);
                      const r = await uploadRaw<{ id: string }>('/media/photo', blob);
                      setPhoto({ id: r.id, preview: URL.createObjectURL(blob) });
                    } catch (err) { setError((err as Error).message); } finally { setPhotoBusy(false); }
                  }} />
                </label>
              )}
            </div>
            {error && <div className="error">{error}</div>}
            <button className={`btn lg block ${type === 'CREDIT' ? 'owe' : 'paid'}`} disabled={!amount || save.isPending}>
              {save.isPending ? 'Saving…' : type === 'CREDIT' ? `Save credit${amount ? ` ₹${amount}` : ''}` : `Save payment${amount ? ` ₹${amount}` : ''}`}
            </button>
            {!fixed && <p className="hint" style={{ marginTop: 12, textAlign: 'center' }}><button type="button" className="link-btn" onClick={() => setCustomer(null)}>Change customer</button></p>}
          </form>
        )}
        {!customer && error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
