/**
 * Voice clips and bill photos.
 *
 * Kept behind this small interface so the storage can move from Postgres
 * (bytea, one free database to host) to object storage (S3 / Cloudflare R2)
 * by changing only this file.
 */
import { Router, raw } from 'express';
import { z } from 'zod';
import { pool, type Db } from '../../db/pool.js';
import { badRequest, notFound, parse } from '../../lib/http.js';
import { requireShop } from '../auth/auth.js';

export const MAX_MEDIA_BYTES = 2_000_000;
const AUDIO = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac|m4a)(;.*)?$/;
const IMAGE = /^image\/(webp|jpeg|png)$/;

export type MediaKind = 'VOICE' | 'PHOTO';

export async function saveMedia(db: Db, shopId: string, kind: MediaKind, mime: string, data: Buffer): Promise<string> {
  if (!data.length) throw badRequest('Empty file');
  if (data.length > MAX_MEDIA_BYTES) throw badRequest('File is too large');
  if (kind === 'VOICE' && !AUDIO.test(mime)) throw badRequest(`Unsupported audio type ${mime}`);
  if (kind === 'PHOTO' && !IMAGE.test(mime)) throw badRequest(`Unsupported image type ${mime}`);
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO media (shop_id, kind, mime, size_bytes, data) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [shopId, kind, mime.split(';')[0], data.length, data],
  );
  return rows[0].id;
}

/** True if the media exists, belongs to the shop and is of the given kind. */
export async function ownsMedia(shopId: string, id: string, kind: MediaKind): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM media WHERE id = $1 AND shop_id = $2 AND kind = $3', [id, shopId, kind]);
  return !!rowCount;
}

export async function loadMedia(id: string): Promise<{ mime: string; data: Buffer; shop_id: string } | null> {
  const { rows } = await pool.query<{ mime: string; data: Buffer; shop_id: string }>('SELECT mime, data, shop_id FROM media WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export const mediaRouter = Router();
mediaRouter.use(requireShop);

/** POST /media/photo — raw image body (the app shrinks it to WebP first). */
mediaRouter.post('/photo', raw({ type: 'image/*', limit: MAX_MEDIA_BYTES }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw badRequest('Send the image as the request body');
  const id = await saveMedia(pool, req.shopId!, 'PHOTO', req.headers['content-type'] ?? '', req.body);
  res.status(201).json({ id });
});

mediaRouter.get('/:id', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const m = await loadMedia(id);
  if (!m || m.shop_id !== req.shopId) throw notFound('File');
  res.set({ 'Content-Type': m.mime, 'Cache-Control': 'private, max-age=86400' }).send(m.data);
});
