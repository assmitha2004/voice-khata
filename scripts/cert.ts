// HTTPS for testing on a phone over Wi-Fi:   npm run cert
// Phones only allow the microphone on https pages (or localhost), so http://192.168.x.x:3000 can't use voice.
// This makes a small certificate authority ("Voice Khata local CA") that the phone trusts once, and a
// certificate for this computer's home-network addresses. The CA is limited by name constraints: it can ONLY
// vouch for private network addresses, localhost and *.local, never for real websites like your bank.
// Files go to ./certs (git-ignored). Re-run any time your Wi-Fi address changes: the CA is kept, so the phone
// does not need to install anything again.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';

const dir = process.env.CERT_DIR || './certs';
mkdirSync(dir, { recursive: true });
const f = (n: string) => join(dir, n);
const ssl = (...args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });

// Addresses this computer can be reached at on a home/office network (and Tailscale, 100.64/10).
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const ips = Object.entries(networkInterfaces())
  .filter(([name]) => !/^(docker|br-|veth|virbr)/.test(name))
  .flatMap(([, list]) => list ?? [])
  .filter((a) => a.family === 'IPv4' && !a.internal && PRIVATE.test(a.address))
  .map((a) => a.address);
const host = hostname().toLowerCase().replace(/[^a-z0-9-]/g, '');
const names = ['localhost', ...(host ? [`${host}.local`] : [])];
const allIps = ['127.0.0.1', ...ips];

if (!existsSync(f('ca.key'))) {
  writeFileSync(f('ca.cnf'), `[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = Voice Khata local CA (${host || 'this computer'})
[v3]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;IP:10.0.0.0/255.0.0.0, permitted;IP:172.16.0.0/255.240.0.0, permitted;IP:192.168.0.0/255.255.0.0, permitted;IP:100.64.0.0/255.192.0.0, permitted;IP:127.0.0.0/255.0.0.0, permitted;DNS:localhost, permitted;DNS:local
`);
  ssl('req', '-x509', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', f('ca.key'), '-out', f('ca.crt'), '-days', '3650', '-config', f('ca.cnf'));
  chmodSync(f('ca.key'), 0o600);
  console.log('Made a new local CA: certs/ca.crt (install this once on the phone).');
}

writeFileSync(f('server.cnf'), `[req]
distinguished_name = dn
prompt = no
[dn]
CN = Voice Khata
[v3]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = ${[...names.map((n) => `DNS:${n}`), ...allIps.map((i) => `IP:${i}`)].join(', ')}
`);
ssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
  '-keyout', f('server.key'), '-out', f('server.csr'), '-config', f('server.cnf'));
// Phones refuse server certificates valid for more than ~13 months: 397 days.
ssl('x509', '-req', '-in', f('server.csr'), '-CA', f('ca.crt'), '-CAkey', f('ca.key'), '-CAcreateserial',
  '-out', f('server.crt'), '-days', '397', '-extfile', f('server.cnf'), '-extensions', 'v3');
chmodSync(f('server.key'), 0o600);

const port = Number(process.env.HTTPS_PORT ?? 3443);
const httpPort = Number(process.env.PORT ?? 3000);
console.log(`Certificate made for: ${[...names, ...allIps].join(', ')}

Next:
  1. npm start   (it now also serves https on port ${port})
  2. On the phone (same Wi-Fi), open  http://${ips[0] ?? '<this computer\'s IP>'}:${httpPort}/ca.crt  and install it:
       Android: Settings → Security → Encryption & credentials → Install a certificate → CA certificate
       iPhone:  Settings → Profile Downloaded → Install, then Settings → General → About →
                Certificate Trust Settings → turn on "Voice Khata local CA"
  3. Open  https://${ips[0] ?? '<this computer\'s IP>'}:${port}  on the phone. The mic now works.`);
