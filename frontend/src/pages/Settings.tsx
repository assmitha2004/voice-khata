import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { api, type Shop } from '../lib/api';
import { useAuth } from '../lib/auth';

export default function Settings() {
  const { shop, setShop, signOut } = useAuth();
  const [f, setF] = useState({ shopName: shop?.name ?? '', ownerName: shop?.ownerName ?? '', upiId: shop?.upiId ?? '', language: shop?.language ?? 'ta' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: () => api<{ shop: Shop }>('/auth/me', { method: 'PATCH', body: { shopName: f.shopName, ownerName: f.ownerName, upiId: f.upiId.trim() || null, language: f.language } }),
    onSuccess: (r) => { setShop(r.shop); setMsg({ ok: true, text: 'Saved' }); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
  });
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="icon-btn" aria-label="Back">←</Link>
        <h1>Settings</h1>
      </header>
      <form className="card" style={{ padding: 16 }} onSubmit={(e) => { e.preventDefault(); setMsg(null); save.mutate(); }}>
        <label className="field"><span>Shop name</span><input value={f.shopName} onChange={(e) => setF({ ...f, shopName: e.target.value })} /></label>
        <label className="field"><span>Your name</span><input value={f.ownerName} onChange={(e) => setF({ ...f, ownerName: e.target.value })} /></label>
        <label className="field"><span>UPI ID</span><input value={f.upiId} autoCapitalize="none" placeholder="murugan@okaxis" onChange={(e) => setF({ ...f, upiId: e.target.value })} /></label>
        <label className="field"><span>Spoken replies and reminders in</span>
          <select value={f.language} onChange={(e) => setF({ ...f, language: e.target.value as 'ta' | 'en' })}><option value="ta">தமிழ் (Tamil)</option><option value="en">English</option></select>
        </label>
        <p className="hint">Customers see a “Pay by UPI” button on their khata link when this is set.</p>
        {msg && <div className={msg.ok ? 'ok' : 'error'}>{msg.text}</div>}
        <button className="btn primary block" disabled={save.isPending}>Save</button>
      </form>
      <p className="meta" style={{ textAlign: 'center', marginTop: 16 }}>Signed in as {shop?.phone}</p>
      <button className="btn ghost block" onClick={signOut}>Sign out</button>
    </div>
  );
}
