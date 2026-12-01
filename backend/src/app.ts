import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { errorHandler } from './lib/http.js';
import { assistantRouter } from './modules/assistant/assistant.routes.js';
import { authRouter } from './modules/auth/auth.js';
import { claimsRouter } from './modules/claims/claims.routes.js';
import { customersRouter } from './modules/customers/customers.routes.js';
import { entriesRouter } from './modules/entries/entries.routes.js';
import { mediaRouter } from './modules/media/media.js';
import { publicRouter } from './modules/public/public.routes.js';
import { remindersRouter } from './modules/reminders/reminders.routes.js';
import { summaryRouter } from './modules/summary/summary.routes.js';

const limit = (windowMs: number, max: number) => rateLimit({ windowMs, limit: max, standardHeaders: true, legacyHeaders: false });

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'media-src': ["'self'", 'blob:'],
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'", 'ws:', 'wss:'],
      },
    },
  }));
  app.use(cors({ origin: config.appOrigin.split(',') }));
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  api.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  api.use('/auth/login', limit(15 * 60_000, 20)); // slow down password guessing
  api.use('/auth', authRouter);
  api.use('/customers', customersRouter);
  api.use('/entries', entriesRouter);
  api.use('/summary', summaryRouter);
  api.use('/assistant', limit(60_000, 30), assistantRouter); // AI calls cost money: cap per IP
  api.use('/media', mediaRouter);
  api.use('/claims', claimsRouter);
  api.use('/reminders', remindersRouter);
  api.use('/public', limit(60_000, 60), publicRouter); // customer links: limit token guessing
  app.use('/api', api);
  app.use('/api', (_req, res) => { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such API route' } }); });

  // In production the same server serves the built app (one service to host).
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => { res.sendFile(path.join(web, 'index.html')); });
  }

  app.use(errorHandler);
  return app;
}
