import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { useShopLive } from './lib/live';
import { useOutboxSync } from './lib/offline';
import AuthPage from './pages/AuthPage';
import Home from './pages/Home';

const CustomerPage = lazy(() => import('./pages/CustomerPage'));
const Settings = lazy(() => import('./pages/Settings'));
const PublicKhataPage = lazy(() => import('./pages/PublicKhataPage'));
const Reminders = lazy(() => import('./pages/Reminders'));

export default function App() {
  const { shop, loading } = useAuth();
  useShopLive(!!shop);
  useOutboxSync(!!shop);
  return (
    <Suspense fallback={<div className="center">Loading…</div>}>
      <Routes>
        {/* The customer's link works without signing in. */}
        <Route path="/c/:token" element={<PublicKhataPage />} />
        <Route path="*" element={
          loading ? <div className="center">Loading…<br /><span className="meta">The free server can take up to a minute to wake up.</span></div>
            : !shop ? <AuthPage />
            : (
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/customers/:id" element={<CustomerPage />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/reminders" element={<Reminders />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            )
        } />
      </Routes>
    </Suspense>
  );
}
