import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { errorHandler } from './lib/http.js';
import { authRouter } from './modules/auth/auth.js';
import { customersRouter } from './modules/customers/customers.routes.js';
import { entriesRouter } from './modules/entries/entries.routes.js';
import { summaryRouter } from './modules/summary/summary.routes.js';
import { publicRouter } from './modules/public/public.routes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: config.appOrigin.split(',') }));
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  api.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  // Slow down password guessing.
  api.use('/auth/login', rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }));
  api.use('/auth', authRouter);
  api.use('/customers', customersRouter);
  api.use('/entries', entriesRouter);
  api.use('/summary', summaryRouter);
  // Public customer links: limit scraping/guessing of tokens.
  api.use('/public', rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), publicRouter);

  app.use('/api', api);
  app.use(errorHandler);
  return app;
}
