// Outgoing calls to Sarvam, made fast on a slow line.
// Built-in fetch opens a fresh connection after 4 s idle, and every fresh connection costs a DNS lookup
// plus a TLS handshake (measured 1–2.5 s on the shop's network). Here connections stay open between
// requests, DNS answers are remembered for 5 minutes, and warm() opens a connection while the
// shopkeeper is still speaking, so the real request goes out on a ready line.
import http from 'node:http';
import https from 'node:https';
import dns, { type LookupAddress } from 'node:dns';

const DNS_TTL_MS = 5 * 60_000;
const dnsCache = new Map<string, { at: number; addrs: LookupAddress[] }>();

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

function cachedLookup(hostname: string, options: dns.LookupOptions, cb: LookupCb): void {
  const answer = (addrs: LookupAddress[]) => {
    const fam = options.family === 4 || options.family === 6 ? addrs.filter((a) => a.family === options.family) : addrs;
    const list = fam.length ? fam : addrs;
    if (options.all) cb(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  };
  const hit = dnsCache.get(hostname);
  if (hit && Date.now() - hit.at < DNS_TTL_MS) { answer(hit.addrs); return; }
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err || !addrs.length) {
      if (hit) { answer(hit.addrs); return; } // DNS hiccup: the old address still works
      cb(err ?? Object.assign(new Error(`no address for ${hostname}`), { code: 'ENOTFOUND' }), []);
      return;
    }
    dnsCache.set(hostname, { at: Date.now(), addrs });
    answer(addrs);
  });
}

const agentOpts = { keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 8, lookup: cachedLookup as never };
const agents = { 'http:': new http.Agent(agentOpts), 'https:': new https.Agent(agentOpts) };

export interface Reply { status: number; text: string }

/** POST and read the whole reply as text. Rejects on network failure or timeout. */
export function post(url: string, headers: Record<string, string>, body: Uint8Array, timeoutMs: number): Promise<Reply> {
  return request(url, 'POST', { ...headers, 'content-length': String(body.length) }, body, timeoutMs);
}

function request(url: string, method: string, headers: Record<string, string>, body: Uint8Array | null, timeoutMs: number): Promise<Reply> {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(u, { method, headers, agent: agents[u.protocol as 'http:' | 'https:'] }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timed out after ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

const lastWarm = new Map<string, number>();

/** Open (or keep open) a connection to this server now, so the next real request doesn't wait for one. */
export function warm(url: string): void {
  const origin = new URL(url).origin;
  if (Date.now() - (lastWarm.get(origin) ?? 0) < 15_000) return;
  lastWarm.set(origin, Date.now());
  request(origin + '/', 'HEAD', {}, null, 10_000).catch(() => {});
}

/** FormData -> raw multipart body and its content-type (with boundary), for post(). */
export async function encodeForm(form: FormData): Promise<{ body: Uint8Array; type: string }> {
  const r = new Request('http://x/', { method: 'POST', body: form });
  return { body: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type')! };
}
