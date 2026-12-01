import { Router, type NextFunction, type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../config.js';
import { pool } from '../../db/pool.js';
import { conflict, parse, unauthorized } from '../../lib/http.js';

/** Indian mobile number: "98400 12345", "+91 9840012345", "09840012345" -> "+919840012345". */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, '');
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(digits);
  return m ? `+91${m[1]}` : null;
}

const phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit Indian mobile number' }); return z.NEVER; }
  return p;
});
const upi = z.string().trim().regex(/^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/, 'Enter a UPI ID like name@okaxis');

const registerBody = z.object({
  shopName: z.string().trim().min(1).max(80),
  ownerName: z.string().trim().min(1).max(80),
  phone,
  password: z.string().min(6, 'Use at least 6 characters').max(100),
  upiId: upi.optional(),
  language: z.enum(['ta', 'en']).default('ta'),
});
const loginBody = z.object({ phone, password: z.string().min(1).max(100) });
const updateBody = z.object({
  shopName: z.string().trim().min(1).max(80).optional(),
  ownerName: z.string().trim().min(1).max(80).optional(),
  upiId: upi.nullable().optional(),
  language: z.enum(['ta', 'en']).optional(),
});

interface ShopRow { id: string; name: string; owner_name: string; phone: string; upi_id: string | null; language: string; password_hash?: string }
const shopJson = (s: ShopRow) => ({ id: s.id, name: s.name, ownerName: s.owner_name, phone: s.phone, upiId: s.upi_id, language: s.language });
// Real hash of a random string, compared against when the phone is unknown (see /login).
const DUMMY_HASH = bcrypt.hashSync(`unused-${Math.random()}`, 10);
const sign = (shopId: string) => jwt.sign({ sub: shopId }, config.jwtSecret, { expiresIn: '30d' });

declare module 'express-serve-static-core' {
  interface Request { shopId?: string }
}

/** Requires `Authorization: Bearer <token>`; sets req.shopId. */
export function requireShop(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  const token = h?.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) throw unauthorized();
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub: string };
    req.shopId = payload.sub;
  } catch {
    throw unauthorized('Session expired, please sign in again');
  }
  next();
}

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const b = parse(registerBody, req.body);
  const hash = await bcrypt.hash(b.password, 10);
  try {
    const { rows } = await pool.query<ShopRow>(
      `INSERT INTO shops (name, owner_name, phone, password_hash, upi_id, language)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [b.shopName, b.ownerName, b.phone, hash, b.upiId ?? null, b.language],
    );
    res.status(201).json({ token: sign(rows[0].id), shop: shopJson(rows[0]) });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('This phone number already has a shop. Sign in instead.');
    throw e;
  }
});

authRouter.post('/login', async (req, res) => {
  const b = parse(loginBody, req.body);
  const { rows } = await pool.query<ShopRow>('SELECT * FROM shops WHERE phone = $1', [b.phone]);
  // Compare against a dummy hash when the phone is unknown, so timing doesn't reveal which numbers exist.
  const ok = await bcrypt.compare(b.password, rows[0]?.password_hash ?? DUMMY_HASH);
  if (!rows[0] || !ok) throw unauthorized('Wrong phone number or password');
  res.json({ token: sign(rows[0].id), shop: shopJson(rows[0]) });
});

authRouter.get('/me', requireShop, async (req, res) => {
  const { rows } = await pool.query<ShopRow>('SELECT * FROM shops WHERE id = $1', [req.shopId]);
  if (!rows[0]) throw unauthorized();
  res.json({ shop: shopJson(rows[0]) });
});

authRouter.patch('/me', requireShop, async (req, res) => {
  const b = parse(updateBody, req.body);
  const { rows } = await pool.query<ShopRow>(
    `UPDATE shops SET
       name = COALESCE($2, name),
       owner_name = COALESCE($3, owner_name),
       upi_id = CASE WHEN $4::boolean THEN $5 ELSE upi_id END,
       language = COALESCE($6, language)
     WHERE id = $1 RETURNING *`,
    [req.shopId, b.shopName ?? null, b.ownerName ?? null, b.upiId !== undefined, b.upiId ?? null, b.language ?? null],
  );
  res.json({ shop: shopJson(rows[0]) });
});
