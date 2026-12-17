// Gated voice smoke: stub Piper + real daemon capability negotiation and proxy.
// No microphone, speaker or network service outside loopback is involved.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok  ${name}`);
  else { failures.push(name); console.error(`FAIL  ${name}: ${JSON.stringify(detail)}`); }
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch { /* daemon still starting */ }
    await delay(100);
  }
  return false;
}

const piperPort = await freePort();
const daemonPort = await freePort();
const bin = path.join(os.tmpdir(), 'opencode', 'rls-ui-voice-daemon');
const configPath = path.join(os.tmpdir(), 'opencode', 'rls-ui-daemon.voice-smoke.json');
let receivedText = null;

const piper = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/synthesize') {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try { receivedText = JSON.parse(body).text; } catch { receivedText = null; }
      res.writeHead(200, { 'content-type': 'audio/raw' });
      res.end(Buffer.from([1, 2, 3, 4]));
    });
    return;
  }
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(404);
  res.end();
});

let daemon = null;
try {
  await new Promise((resolve, reject) => {
    piper.once('error', reject);
    piper.listen(piperPort, '127.0.0.1', resolve);
  });

  const base = JSON.parse(fs.readFileSync(path.join(root, 'config', 'daemon.smoke.json'), 'utf8'));
  base.voice = {
    enabled: true,
    piperUrl: `http://127.0.0.1:${piperPort}`,
    language: 'en-US',
    glasses: 'off',
  };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(base, null, 2)}\n`);

  await execFileAsync('go', ['build', '-trimpath', '-o', bin, '.'], {
    cwd: path.join(root, 'server'),
    env: { ...process.env, CGO_ENABLED: '0' },
  });
  daemon = spawn(bin, ['-addr', `127.0.0.1:${daemonPort}`, '-config', configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  daemon.stdout.on('data', chunk => { log += chunk; });
  daemon.stderr.on('data', chunk => { log += chunk; });

  const origin = `http://127.0.0.1:${daemonPort}`;
  const ready = await waitFor(`${origin}/health`);
  check('voice-enabled daemon becomes healthy', ready, log.slice(-500));
  if (!ready) throw new Error('daemon did not become ready');

  const health = await (await fetch(`${origin}/health`)).json();
  check('daemon negotiates the voice capability', health.capabilities.includes('voice'), health.capabilities);

  const response = await fetch(`${origin}/api/voice/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '### Title\n**bold**\n```go\nsecret-code\n```' }),
  });
  const raw = Buffer.from(await response.arrayBuffer());
  check('proxy returns raw PCM with the Piper content type',
    response.status === 200 && response.headers.get('content-type') === 'audio/raw' && raw.equals(Buffer.from([1, 2, 3, 4])),
    { status: response.status, type: response.headers.get('content-type'), bytes: [...raw] });
  check('proxy sanitizes with the cross-repo fixture before synthesis',
    receivedText === 'Title\nbold\n Code block omitted.', receivedText);

  const empty = await fetch(`${origin}/api/voice/synthesize`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '   ' }),
  });
  check('proxy rejects empty text without calling Piper', empty.status === 400, empty.status);
} catch (error) {
  failures.push('harness');
  console.error(`FAIL  voice smoke harness: ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  daemon?.kill();
  await new Promise(resolve => piper.close(resolve));
  for (const file of [bin, configPath]) {
    try { fs.unlinkSync(file); } catch { /* already absent */ }
  }
}

if (failures.length) {
  console.error(`voice smoke: ${failures.length} failed`);
  process.exitCode = 1;
} else {
  console.log('voice smoke: 5 checks passed');
}
