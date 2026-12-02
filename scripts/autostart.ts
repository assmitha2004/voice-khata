// Start Voice Khata (and Ollama, the free local AI) by itself when the computer starts, and restart it if it crashes.
//   npm run autostart            install and start
//   npm run autostart -- status  is it running? recent log lines
//   npm run autostart -- remove  stop and remove (your records are not touched)
// Uses systemd "user services" (Linux), so no admin password is needed. Logs: journalctl --user -u voice-khata -f
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

const cmd = process.argv[2] ?? 'install';
const unitDir = join(homedir(), '.config/systemd/user');
const project = resolve(import.meta.dirname, '..');
const sc = (...a: string[]) => spawnSync('systemctl', ['--user', ...a], { encoding: 'utf8' });
const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, '\\$1')}"`);

if (process.platform !== 'linux' || sc('--version').status !== 0) {
  console.error('Auto-start needs Linux with systemd. On Windows, use Task Scheduler to run "npm start" at log-on.');
  process.exit(1);
}

/** Settings from .env that matter here (OLLAMA_MODEL, PORT…), without printing any keys. */
function env(): Record<string, string> {
  const f = join(project, '.env');
  if (!existsSync(f)) return {};
  return Object.fromEntries(readFileSync(f, 'utf8').split('\n')
    .map((l) => /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l)).filter((m) => m !== null)
    .map((m) => [m![1]!, m![2]!.replace(/^(['"])(.*)\1$/, '$2')]));
}

function findOllama(): string | null {
  const candidates = [process.env.OLLAMA_BIN, join(homedir(), '.local/ollama/bin/ollama'), '/usr/local/bin/ollama', '/usr/bin/ollama'];
  for (const c of candidates) if (c && existsSync(c)) return c;
  const w = spawnSync('sh', ['-c', 'command -v ollama'], { encoding: 'utf8' });
  return w.status === 0 ? w.stdout.trim() || null : null;
}

/** Is something already listening on this port (e.g. a copy started by hand with npm start)? */
const portBusy = (port: number) => {
  const r = spawnSync('ss', ['-ltnH', `sport = :${port}`], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim().length > 0;
};

if (cmd === 'install') {
  const e = env();
  const port = Number(e.PORT ?? 3000);
  const wantsOllama = !!e.OLLAMA_MODEL && !e.ANTHROPIC_API_KEY;
  const ollama = wantsOllama ? findOllama() : null;
  // Ollama installed system-wide has its own system service: don't start a second one.
  const systemOllama = wantsOllama && spawnSync('systemctl', ['is-enabled', 'ollama'], { encoding: 'utf8' }).stdout.trim() === 'enabled';
  mkdirSync(unitDir, { recursive: true });

  if (wantsOllama && ollama && !systemOllama) {
    writeFileSync(join(unitDir, 'voice-khata-ollama.service'), `[Unit]
Description=Ollama, the local AI for Voice Khata
After=network.target

[Service]
ExecStart=${quote(ollama)} serve
Environment=OLLAMA_HOST=${(e.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/^https?:\/\//, '').replace(/\/.*$/, '')}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`);
  }
  const withOllama = wantsOllama && ollama && !systemOllama;
  writeFileSync(join(unitDir, 'voice-khata.service'), `[Unit]
Description=Voice Khata (voice credit notebook)
After=network-online.target${withOllama ? ' voice-khata-ollama.service' : ''}
Wants=network-online.target${withOllama ? ' voice-khata-ollama.service' : ''}
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
WorkingDirectory=${quote(project)}
ExecStart=${quote(process.execPath)} --env-file-if-exists=.env --disable-warning=ExperimentalWarning src/server/main.ts
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`);
  sc('daemon-reload');
  const units = [...(withOllama ? ['voice-khata-ollama.service'] : []), 'voice-khata.service'];
  const en = sc('enable', ...units);
  if (en.status !== 0) { console.error(en.stderr); process.exit(1); }
  console.log(`Installed: ${units.join(', ')}  (node ${process.version} at ${process.execPath})`);
  if (wantsOllama && !ollama) console.log('! OLLAMA_MODEL is set but Ollama was not found (set OLLAMA_BIN=/path/to/ollama and run again). The app will use the offline rules.');
  if (systemOllama) console.log('Ollama already starts as a system service: using that one.');

  // Start at boot, even before anyone logs in (otherwise: when this user logs in).
  const linger = spawnSync('loginctl', ['enable-linger', userInfo().username], { encoding: 'utf8' });
  console.log(linger.status === 0
    ? 'Starts when the computer starts (even before logging in).'
    : `Starts when you log in. To start at power-on before logging in, run once:  sudo loginctl enable-linger ${userInfo().username}`);

  // Start now, unless a hand-started copy is in the way.
  const busy: string[] = [];
  if (withOllama && sc('is-active', 'voice-khata-ollama.service').stdout.trim() !== 'active') {
    if (portBusy(11434)) busy.push('Ollama is already running by hand (port 11434)');
    else sc('start', 'voice-khata-ollama.service');
  }
  if (sc('is-active', 'voice-khata.service').stdout.trim() !== 'active') {
    if (portBusy(port)) busy.push(`a copy of Voice Khata (or another program) is already using port ${port}`);
    else sc('start', 'voice-khata.service');
  }
  if (busy.length) {
    console.log(`\nNot started yet, because ${busy.join(' and ')}.\nStop those (Ctrl+C in their window), then run:  systemctl --user start ${units.join(' ')}`);
  } else {
    console.log(`\nRunning now. Open http://localhost:${port}\nLogs:  journalctl --user -u voice-khata -f      Status:  npm run autostart -- status`);
  }
} else if (cmd === 'status') {
  for (const u of ['voice-khata-ollama.service', 'voice-khata.service']) {
    if (!existsSync(join(unitDir, u))) continue;
    const r = sc('status', '--no-pager', '--lines=8', u);
    console.log(r.stdout || r.stderr);
  }
  if (!existsSync(join(unitDir, 'voice-khata.service'))) console.log('Auto-start is not installed. Install with: npm run autostart');
} else if (cmd === 'remove' || cmd === 'uninstall') {
  const units = ['voice-khata.service', 'voice-khata-ollama.service'].filter((u) => existsSync(join(unitDir, u)));
  if (units.length) {
    sc('disable', '--now', ...units);
    for (const u of units) rmSync(join(unitDir, u));
    sc('daemon-reload');
  }
  console.log(units.length ? `Removed ${units.join(', ')}. Your records are untouched. Start by hand with: npm start` : 'Auto-start was not installed.');
} else {
  console.error('Usage: npm run autostart [-- status | remove]');
  process.exit(1);
}
