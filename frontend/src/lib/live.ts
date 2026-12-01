import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { TOKEN_KEY } from './api';

const socketUrl = import.meta.env.VITE_SOCKET_URL ?? undefined; // same origin by default

/** Shop devices: refetch whatever changed when another phone (or a customer) does something. */
export function useShopLive(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let token: string | null = null;
    try { token = localStorage.getItem(TOKEN_KEY); } catch { /* ignore */ }
    if (!token) return;
    const s = io(socketUrl, { path: '/api/socket.io', auth: { token }, transports: ['websocket', 'polling'] });
    s.on('changed', (e: { type: string; customerId: string }) => {
      qc.invalidateQueries({ queryKey: ['summary'] });
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['customer', e.customerId] });
      qc.invalidateQueries({ queryKey: ['claims'] });
      qc.invalidateQueries({ queryKey: ['reminders'] });
    });
    // After a reconnect, catch up on anything missed while offline.
    s.io.on('reconnect', () => qc.invalidateQueries());
    return () => { s.close(); };
  }, [enabled, qc]);
}

/** The customer's link: refresh the moment the shop records something. */
export function useCustomerLive(customerToken: string | undefined, onChange: () => void) {
  useEffect(() => {
    if (!customerToken) return;
    const s = io(socketUrl, { path: '/api/socket.io', auth: { customerToken }, transports: ['websocket', 'polling'] });
    s.on('changed', onChange);
    s.io.on('reconnect', onChange);
    return () => { s.close(); };
  }, [customerToken, onChange]);
}
