/**
 * Live updates with Socket.IO.
 *
 * Rooms:
 *  - shop:<shopId>          the shopkeeper's phones (joined with their JWT)
 *  - customer:<customerId>  a customer viewing their link (joined with the link token)
 *
 * Events carry no money data, only "something changed" plus ids; clients refetch
 * through the normal API, so permissions are enforced in one place.
 * A single server needs no extra setup; for several servers, add the Redis
 * adapter (@socket.io/redis-adapter) so rooms span instances.
 */
import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { config } from './config.js';
import { pool } from './db/pool.js';

let io: Server | null = null;

export function attachRealtime(server: HttpServer) {
  io = new Server(server, { path: '/api/socket.io', cors: { origin: config.appOrigin.split(',') } });
  io.on('connection', async (socket) => {
    const { token, customerToken } = socket.handshake.auth as { token?: string; customerToken?: string };
    try {
      if (token) {
        const { sub } = jwt.verify(token, config.jwtSecret) as { sub: string };
        await socket.join(`shop:${sub}`);
      } else if (customerToken) {
        const { rows } = await pool.query<{ id: string }>('SELECT id FROM customers WHERE public_token = $1', [customerToken]);
        if (!rows[0]) throw new Error('bad link');
        await socket.join(`customer:${rows[0].id}`);
      } else {
        throw new Error('no credentials');
      }
      socket.emit('ready');
    } catch {
      socket.emit('denied');
      socket.disconnect(true);
    }
  });
  return io;
}

export type LiveEvent =
  | { type: 'ledger'; customerId: string }
  | { type: 'claim'; customerId: string };

/** Tells the shop's devices and that customer's open link that something changed. */
export function publish(shopId: string, e: LiveEvent) {
  if (!io) return;
  io.to(`shop:${shopId}`).emit('changed', e);
  io.to(`customer:${e.customerId}`).emit('changed', { type: e.type });
}

export async function closeRealtime() {
  await io?.close();
  io = null;
}
