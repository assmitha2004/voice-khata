import 'dotenv/config';

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET', isProd ? undefined : 'dev-secret-change-me'),
  /** Where the frontend lives, for CORS and building customer links. */
  // Render sets RENDER_EXTERNAL_URL to the service's public URL.
  appOrigin: process.env.APP_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? 'http://localhost:5173',
};

/**
 * Which browser origins may call the API and open live-update sockets.
 * The API uses bearer tokens (no cookies), so allowing the app's Vercel
 * deployments (*.vercel.app, including preview URLs) is safe.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin requests, curl, server-to-server
  if (config.appOrigin.split(',').map((o) => o.trim()).includes(origin)) return true;
  return /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
}

export const corsOrigin = (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => cb(null, isAllowedOrigin(origin));

/** Base URL for links we send to customers: the app the shopkeeper is using, if it's one we trust. */
export function appBaseFor(origin: string | undefined): string {
  return origin && isAllowedOrigin(origin) ? origin : config.appOrigin.split(',')[0];
}
