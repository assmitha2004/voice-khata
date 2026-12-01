import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, setOnUnauthorized, setToken, TOKEN_KEY, type Shop } from './api';

interface AuthState {
  shop: Shop | null;
  loading: boolean;
  signIn: (token: string, shop: Shop) => void;
  signOut: () => void;
  setShop: (s: Shop) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);

  const signOut = useCallback(() => { setToken(null); setShop(null); qc.clear(); }, [qc]);

  useEffect(() => {
    setOnUnauthorized(signOut);
    let hasToken = false;
    try { hasToken = !!localStorage.getItem(TOKEN_KEY); } catch { /* ignore */ }
    if (!hasToken) { setLoading(false); return; }
    api<{ shop: Shop }>('/auth/me')
      .then((r) => setShop(r.shop))
      .catch(() => setToken(null))
      .finally(() => setLoading(false));
  }, [signOut]);

  const signIn = (token: string, s: Shop) => { setToken(token); setShop(s); };

  return <Ctx.Provider value={{ shop, loading, signIn, signOut, setShop }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
