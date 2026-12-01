import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    // API and live updates (Socket.IO websockets) go to the backend in development.
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:4000', ws: true } },
  },
});
