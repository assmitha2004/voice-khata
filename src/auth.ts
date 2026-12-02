import { createHash, randomBytes } from 'node:crypto';
import { transaction, type DB } from './db.ts';
import { createShop, type Shop } from './ledger.ts';

/** Secret the shopkeeper's app sends as `Authorization: Bearer <token>`. Shown once, stored only as a hash. */
function newShopToken(): string {
  return 'vk_' + randomBytes(24).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createShopWithToken(db: DB, input: { name: string; upiVpa?: string | null }): { shop: Shop; token: string } {
  return transaction(db, () => {
    const shop = createShop(db, input);
    const token = newShopToken();
    db.prepare('UPDATE shops SET owner_token_hash = ? WHERE id = ?').run(hashToken(token), shop.id);
    return { shop, token };
  });
}

export function shopForToken(db: DB, token: string): Shop | undefined {
  if (!/^vk_[A-Za-z0-9_-]{32}$/.test(token)) return undefined;
  return db.prepare('SELECT * FROM shops WHERE owner_token_hash = ?').get(hashToken(token)) as Shop | undefined;
}
