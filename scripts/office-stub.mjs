// Gated F09 fixture: a real Python WOPI host on loopback plus a minimal
// Collabora discovery responder, so assistant writes can be checked without a
// live Collabora container or model. Mirrors the rls-doc test stub's contract.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = process.env.RLS_OFFICE_DOCS_DIR || '/tmp/opencode/rls-office-smoke-docs';
const editorUrl = process.env.RLS_OFFICE_BASE_URL || 'http://127.0.0.1:9981';
const wopiPort = 8091;

fs.rmSync(docsDir, { recursive: true, force: true });
fs.mkdirSync(docsDir, { recursive: true });

const editor = new URL(editorUrl);
const urlsrc = `${editor.origin}/browser/collabora.html?`;
const discovery = `<?xml version="1.0" encoding="UTF-8"?>
<discovery><net-zone name="external-http"><app>
<action ext="docx" name="editnew" urlsrc="${urlsrc}"/>
</app></net-zone></discovery>`;

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, editor.origin).pathname;
  if (pathname === '/hosting/discovery') {
    res.writeHead(200, { 'content-type': 'text/xml' }).end(discovery);
    return;
  }
  if (pathname === '/hosting/capabilities') {
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ convertTo: [], convertFrom: [], hasMobileSupport: true }));
    return;
  }
  res.writeHead(404).end('not found');
});
await new Promise(resolve => server.listen(Number(editor.port || 80), '127.0.0.1', resolve));

const wopi = spawn('python3', [path.join(root, 'deploy/office/wopi-host.py')], {
  env: {
    ...process.env,
    RLS_DOCS_DIR: docsDir,
    RLS_WOPI_PORT: String(wopiPort),
    RLS_WOPI_BIND: '127.0.0.1',
    RLS_EDITOR_PUBLIC_URL: editor.origin,
    RLS_COLLABORA_INTERNAL_URL: editor.origin,
    RLS_DEBUG: '0',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});
console.log(`F09 office stub ready: editor ${editor.origin}, wopi http://127.0.0.1:${wopiPort}, docs ${docsDir}`);

const stop = () => {
  wopi.kill('SIGTERM');
  server.close();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
wopi.on('exit', code => {
  server.close();
  process.exitCode = code || 0;
});
