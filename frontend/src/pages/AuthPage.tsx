import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, type Shop } from '../lib/api';
import { useAuth } from '../lib/auth';

export default function AuthPage() {
  const { signIn } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, setF] = useState({ shopName: '', ownerName: '', phone: '', password: '', upiId: '' });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const go = useMutation({
    mutationFn: () => mode === 'login'
      ? api<{ token: string; shop: Shop }>('/auth/login', { method: 'POST', body: { phone: f.phone, password: f.password }, auth: false })
      : api<{ token: string; shop: Shop }>('/auth/register', { method: 'POST', auth: false, body: { shopName: f.shopName, ownerName: f.ownerName, phone: f.phone, password: f.password, upiId: f.upiId.trim() || undefined } }),
    onSuccess: (r) => signIn(r.token, r.shop),
    onError: (e: Error) => setError(e.message),
  });

  return (
    <main className="auth">
      <h1 className="brand">Voice <span>Khata</span></h1>
      <p className="tagline">Your shop’s credit notebook. Speak or type, and every customer sees their balance live.</p>
      <form onSubmit={(e) => { e.preventDefault(); setError(null); go.mutate(); }}>
        {mode === 'register' && (
          <>
            <label className="field"><span>Shop name</span><input required value={f.shopName} onChange={set('shopName')} placeholder="Murugan Stores" /></label>
            <label className="field"><span>Your name</span><input required value={f.ownerName} onChange={set('ownerName')} placeholder="Murugan" /></label>
          </>
        )}
        <label className="field"><span>Mobile number</span><input required inputMode="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} placeholder="98400 12345" /></label>
        <label className="field"><span>Password</span><input required type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 6 : 1} value={f.password} onChange={set('password')} /></label>
        {mode === 'register' && (
          <label className="field"><span>UPI ID (optional, for customer payments)</span><input value={f.upiId} onChange={set('upiId')} placeholder="murugan@okaxis" autoCapitalize="none" /></label>
        )}
        {error && <div className="error">{error}</div>}
        <button className="btn primary lg block" disabled={go.isPending}>{go.isPending ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create my khata'}</button>
      </form>
      <p style={{ textAlign: 'center', marginTop: 18 }}>
        <button className="link-btn" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
          {mode === 'login' ? 'New shop? Create an account' : 'Already have an account? Sign in'}
        </button>
      </p>
    </main>
  );
}
