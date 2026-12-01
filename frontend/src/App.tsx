import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import AuthPage from './pages/AuthPage';
import Home from './pages/Home';

const CustomerPage = lazy(() => import('./pages/CustomerPage'));
const Settings = lazy(() => import('./pages/Settings'));
const PublicKhataPage = lazy(() => import('./pages/PublicKhataPage'));

export default function App() {
  const { shop, loading } = useAuth();
  return (
    <Suspense fallback={<div className="center">Loading…</div>}>
      <Routes>
        {/* The customer's link works without signing in. */}
        <Route path="/c/:token" element={<PublicKhataPage />} />
        <Route path="*" element={
          loading ? <div className="center">Loading…</div>
            : !shop ? <AuthPage />
            : (
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/customers/:id" element={<CustomerPage />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            )
        } />
      </Routes>
    </Suspense>
  );
}
