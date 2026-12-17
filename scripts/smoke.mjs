// Headless-Chromium acceptance smoke for the built Real-Life Spark UI.
// Used by `npm run check`; exits non-zero with a clear list of failed assertions.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const failures = [];
const notes = [];

// One seam for local and deployed verification: --url (or RLS_SMOKE_URL)
// targets an already-served build; without it the harness serves dist/ itself.
function resolveTarget(argv, env) {
  const index = argv.indexOf('--url');
  const raw = index >= 0 ? argv[index + 1] : env.RLS_SMOKE_URL;
  if (index < 0 && !raw) return null;
  if (!raw) throw new Error('--url requires a value');
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`invalid target URL: ${raw}`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`unsupported target protocol: ${parsed.protocol}`);
  return parsed.href;
}

const targetUrl = resolveTarget(process.argv.slice(2), process.env);
const collab = process.argv.includes('--collab');
const daemonMode = process.argv.includes('--daemon');
const opencodeMode = process.argv.includes('--opencode');
const officeMode = process.argv.includes('--office');
const ptyMode = process.argv.includes('--pty');
const desktopMode = process.argv.includes('--desktop');
const authMode = process.argv.includes('--auth');
const giteaUrl = 'https://real-life.dev/gitea/';
if (ptyMode && !daemonMode) throw new Error('--pty requires --daemon; use npm run smoke:pty');
if (desktopMode && !daemonMode) throw new Error('--desktop requires --daemon; use npm run smoke:desktop-browser');

// Minimal RFB 3.8 handshake stub for the gated noVNC check. The daemon's noop
// runtime publishes a loopback port but starts no VNC server; this keeps the
// real noVNC client attached so the browser assertion tests the app, not a
// missing container. No credential is negotiated (security type None).
let rfbStub = null;
let rfbReady = Promise.resolve();
if (desktopMode) {
  rfbStub = net.createServer(socket => {
    let buffer = Buffer.alloc(0);
    let step = 0;
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (step === 0 && buffer.length >= 12) {
        buffer = buffer.subarray(12); // client version
        socket.write(Buffer.from([1, 1])); // one security type: None
        step = 1;
      }
      if (step === 1 && buffer.length >= 1) {
        buffer = buffer.subarray(1); // chosen security type
        socket.write(Buffer.from([0, 0, 0, 0])); // security result: OK
        step = 2;
      }
      if (step === 2 && buffer.length >= 1) {
        buffer = buffer.subarray(1); // ClientInit
        const format = Buffer.alloc(16);
        format.writeUInt8(32, 0); format.writeUInt8(24, 1);
        format.writeUInt8(0, 2); format.writeUInt8(1, 3);
        format.writeUInt16BE(255, 4); format.writeUInt16BE(255, 6); format.writeUInt16BE(255, 8);
        format.writeUInt8(16, 10); format.writeUInt8(8, 11); format.writeUInt8(0, 12);
        const name = Buffer.from('rls-smoke');
        const serverInit = Buffer.alloc(24);
        serverInit.writeUInt16BE(640, 0);
        serverInit.writeUInt16BE(480, 2);
        format.copy(serverInit, 4);
        serverInit.writeUInt32BE(name.length, 20);
        socket.write(Buffer.concat([serverInit, name]));
        step = 3;
      }
    });
  });
  rfbReady = new Promise(resolve => rfbStub.listen(15900, '127.0.0.1', resolve));
}

/** Minimal ZIP writer (stored entries) so the marker stays literal in the DOCX bytes. */
function crc32(table, buffer) {
  let c = 0xFFFFFFFF;
  for (const byte of buffer) c = table[(c ^ byte) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildMinimalDocx(marker) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  const documentXml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body><w:p><w:r><w:t xml:space="preserve">${marker}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
  );
  const entries = [
    ['[Content_Types].xml', Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`)],
    ['_rels/.rels', Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`)],
    ['word/document.xml', documentXml],
  ];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuffer = Buffer.from(name, 'utf8');
    const crc = crc32(table, data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    const record = Buffer.concat([local, nameBuffer, data]);
    locals.push(record);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014B50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuffer]));
    offset += record.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

/** Gated end-to-end scenario: WOPI → OOXML → cockpit DOM. */
async function runCollabChecks({ evaluate, send, baseUrl, delay }) {
  const env = process.env;
  const required = ['RLS_OFFICE_BASE_URL', 'RLS_WOPI_BASE_URL'];
  const missing = required.filter(key => !env[key]);
  check('collab environment is configured', missing.length === 0, missing);
  if (missing.length) return;

  const officeBaseUrl = env.RLS_OFFICE_BASE_URL.replace(/\/+$/, '');
  const wopiBaseUrl = env.RLS_WOPI_BASE_URL.replace(/\/+$/, '');
  const manifestUrl = `${wopiBaseUrl}/manifest.json`;
  const token = 'rls-local';
  // rls-doc writes DEFLATE-compressed DOCX, so read text through the same Python
  // bridge rather than searching raw ZIP bytes.
  const readOfficeText = async name => {
    const script = `import sys; sys.path.insert(0, ${JSON.stringify(path.join(root, 'tools/rls-doc'))}); ` +
      `import rls_doc; sys.stdout.write('\\n'.join(rls_doc.read_text(${JSON.stringify(wopiBaseUrl)}, sys.argv[1])))`;
    const { stdout } = await execFileAsync('python3', ['-c', script, name], { cwd: root });
    return stdout;
  };

  const [discovery, capabilities, health, manifestResponse] = await Promise.all([
    fetch(`${officeBaseUrl}/hosting/discovery`),
    fetch(`${officeBaseUrl}/hosting/capabilities`),
    fetch(`${wopiBaseUrl}/health`),
    fetch(manifestUrl),
  ]);
  check('Collabora discovery is reachable', discovery.ok, discovery.status);
  check('Collabora capabilities are reachable', capabilities.ok, capabilities.status);
  check('WOPI health is reachable', health.ok, health.status);
  check('WOPI manifest is reachable', manifestResponse.ok, manifestResponse.status);
  if (![discovery, capabilities, health, manifestResponse].every(response => response.ok)) return;

  const name = `rls-collab-smoke-${Date.now()}.docx`;
  const marker = 'RLS collaboration smoke';
  const put = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(name)}/contents?access_token=${token}`, {
    method: 'POST',
    headers: { 'X-WOPI-Override': 'PUT', 'Content-Type': 'application/octet-stream' },
    body: buildMinimalDocx(marker),
  });
  check('direct WOPI PutFile created the document', put.ok, put.status);
  if (!put.ok) return;

  const updatedManifest = await (await fetch(manifestUrl)).json();
  const files = Array.isArray(updatedManifest.files)
    ? updatedManifest.files
        .map(entry => typeof entry === 'string' ? entry : entry?.id)
        .filter(name => typeof name === 'string')
    : [];
  check('manifest lists the created document', files.includes(name), files);
  const getFile = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(name)}/contents?access_token=${token}`);
  const bytes = Buffer.from(await getFile.arrayBuffer());
  check('GetFile bytes contain the marker text', getFile.ok && bytes.includes(marker), bytes.length);

  const seedConfig = {
    // The stub is both editor and WOPI host, so Collabora's container-reachable
    // WOPISrc base is the same loopback origin as the browser-facing one.
    office: { editorBaseUrl: officeBaseUrl, wopiBaseUrl, manifestUrl, document: name, wopiServerBase: wopiBaseUrl },
  };
  // F09 needs the daemon alive alongside the office config; other collab runs
  // keep their existing office-only seed.
  if (officeMode) {
    seedConfig.daemon = { baseUrl: process.env.RLS_DAEMON_URL || 'http://127.0.0.1:8787', enabled: true };
  }
  const seed = JSON.stringify(seedConfig);
  await send('Runtime.evaluate', { expression: `localStorage.setItem('rls-ui:config', ${JSON.stringify(seed)});` });
  await send('Page.navigate', { url: baseUrl });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
    if (r.result?.result?.value) { ready = true; break; }
    await delay(250);
  }
  check('app reloads with runtime office config', ready);
  if (!ready) return;

  const frame = await evaluate(`(async () => {
    window.__RLS__.setWorkspace('desktop');
    const deadline = Date.now() + 12000;
    let el;
    while (Date.now() < deadline) {
      el = document.querySelector('#office-editor-frame');
      if (el && el.tagName === 'IFRAME' && el.getAttribute('src')) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const src = el?.getAttribute('src') || '';
    let wopiSrc = '';
    let token = '';
    try {
      const parsed = new URL(src, location.href);
      wopiSrc = parsed.searchParams.get('WOPISrc') || '';
      token = parsed.searchParams.get('access_token') || '';
    } catch {}
    return { src, wopiSrc, token, status: document.getElementById('office-status')?.textContent || '' };
  })()`);
  check('Desktop workspace embeds the Collabora editor iframe', frame.src.startsWith(officeBaseUrl), frame);
  check('editor iframe WOPISrc points at the WOPI host', frame.wopiSrc.startsWith(wopiBaseUrl), frame);
  if (officeMode) {
    check('editor iframe uses a per-seat WOPI token', frame.token.startsWith('rls.human.'), frame);
  }

  const dom = await evaluate(`(async () => {
    window.__RLS__.setWorkspace('cockpit');
    const selector = document.getElementById('repo-selector');
    selector.value = 'office';
    selector.dispatchEvent(new Event('change', { bubbles: true }));
    const deadline = Date.now() + 10000;
    let result = { docs: [], graphStats: '', repo: '' };
    while (Date.now() < deadline) {
      result = {
        docs: [...document.querySelectorAll('#file-tree-container [data-file]')].map(el => el.dataset.file),
        graphStats: document.getElementById('graph-stats')?.textContent || '',
        repo: document.getElementById('breadcrumb-path')?.textContent || '',
      };
      if (result.docs.includes(${JSON.stringify(name)}) && result.graphStats.startsWith('${files.length} nodes ·')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return result;
  })()`);
  check('created document appears in the office explorer', dom.docs.includes(name), dom.docs);
  check('graph rebuilt from the office manifest', dom.graphStats.startsWith(`${files.length} nodes ·`), { expected: files.length, graphStats: dom.graphStats });
  check('explorer scope follows the office repository', dom.repo.includes('/srv/docs'), dom.repo);

  if (officeMode) {
    const officeStatus = await evaluate('window.__RLS__.office()');
    check('daemon office capability reaches the pane', officeStatus?.available === true, officeStatus);

    // F10 extended: distinct per-seat identities and an attributable ledger.
    const daemonUrl = (process.env.RLS_DAEMON_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
    const seatPayload = await (await fetch(`${daemonUrl}/api/collaboration/seats?document=welcome.docx&session=s-smoke`)).json().catch(() => ({}));
    const seatList = Array.isArray(seatPayload.seats) ? seatPayload.seats : [];
    const humanSeat = seatList.find(seat => seat.kind === 'human');
    const aiSeat = seatList.find(seat => seat.kind === 'ai');
    check('collaboration daemon issues distinct human and AI seats',
      !!humanSeat && !!aiSeat && humanSeat.token !== aiSeat.token, seatList);

    // Keep Collabora mounted so the assistant write must refresh it live.
    await evaluate(`window.__RLS__.setWorkspace('desktop')`);
    await delay(300);

    const actionName = `rls-assistant-smoke-${process.pid}.docx`;
    const createMarker = 'RLS assistant F09 created section';
    const created = await evaluate(`(async () => {
      document.getElementById('opencode-office-name').value = ${JSON.stringify(actionName)};
      document.getElementById('opencode-office-text').value = ${JSON.stringify(createMarker)};
      document.querySelector('[data-office-action="create"]').click();
      const deadline = Date.now() + 15000;
      let texts = [];
      while (Date.now() < deadline) {
        texts = [...document.querySelectorAll('#opencode-messages [data-message-text]')].map(el => el.textContent || '');
        if (texts.some(text => text.startsWith('Created ') && text.includes(${JSON.stringify(actionName)}))) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { status: document.getElementById('opencode-office-status').textContent, texts };
    })()`);
    check('office quick action writes a DOCX through the daemon bridge',
      created.status === 'written' && created.texts.some(text => text.startsWith('Created ') && text.includes(actionName)), created);

    const filesAfter = ((await (await fetch(manifestUrl)).json()).files || [])
      .map(entry => typeof entry === 'string' ? entry : entry?.id)
      .filter(name => typeof name === 'string');
    const written = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(actionName)}/contents?access_token=${token}`);
    const writtenText = written.ok ? await readOfficeText(actionName) : '';
    check('assistant create appears in the manifest with OOXML content',
      filesAfter.includes(actionName) && writtenText.includes(createMarker),
      { filesAfter, status: written.status, text: writtenText.slice(0, 120) });

    const refreshed = await evaluate(`(async () => {
      const deadline = Date.now() + 15000;
      let result = {};
      while (Date.now() < deadline) {
        const frame = document.querySelector('#office-editor-frame');
        const src = frame && frame.tagName === 'IFRAME' ? frame.getAttribute('src') || '' : '';
        result = {
          src,
          selected: document.getElementById('office-doc-selector').value,
          status: document.getElementById('office-status').textContent || '',
        };
        if (src.includes(${JSON.stringify(actionName)})) break;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      return result;
    })()`);
    check('assistant write refreshes the editor and document selector',
      refreshed.selected === actionName && refreshed.src.includes(actionName), refreshed);

    const appendMarker = 'RLS assistant F09 appended section';
    const appended = await evaluate(`(async () => {
      document.getElementById('opencode-office-name').value = ${JSON.stringify(actionName)};
      document.getElementById('opencode-office-text').value = ${JSON.stringify(appendMarker)};
      document.querySelector('[data-office-action="append"]').click();
      const deadline = Date.now() + 15000;
      let texts = [];
      while (Date.now() < deadline) {
        texts = [...document.querySelectorAll('#opencode-messages [data-message-text]')].map(el => el.textContent || '');
        if (texts.some(text => text.startsWith('Updated ') && text.includes(${JSON.stringify(actionName)}))) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { status: document.getElementById('opencode-office-status').textContent, texts };
    })()`);
    const appendedText = await readOfficeText(actionName);
    check('assistant append lands in the existing DOCX',
      appended.status === 'written' &&
      appended.texts.some(text => text.startsWith('Updated ') && text.includes(actionName)) &&
      appendedText.includes(createMarker) && appendedText.includes(appendMarker),
      { status: appended.status, text: appendedText.slice(0, 200) });

    const activityPayload = await (await fetch(`${daemonUrl}/api/activity?limit=10`)).json().catch(() => ({}));
    const activityList = Array.isArray(activityPayload.activity) ? activityPayload.activity : [];
    check('ledger attributes assistant writes to the AI seat on the api channel',
      activityList.some(item => item.actor?.kind === 'ai' && item.channel === 'api' && item.target?.id === actionName),
      activityList.slice(0, 3));
    const paneActivity = await evaluate(`[...document.querySelectorAll('#opencode-activity-list > div')].map(el => el.textContent || '')`);
    check('activity pane renders the read-only attribution ledger', paneActivity.length > 0, paneActivity);

    const graphAfter = await evaluate(`(async () => {
      window.__RLS__.setWorkspace('cockpit');
      const selector = document.getElementById('repo-selector');
      selector.value = 'office';
      selector.dispatchEvent(new Event('change', { bubbles: true }));
      const deadline = Date.now() + 10000;
      let result = { docs: [], graphStats: '' };
      while (Date.now() < deadline) {
        result = {
          docs: [...document.querySelectorAll('#file-tree-container [data-file]')].map(el => el.dataset.file),
          graphStats: document.getElementById('graph-stats').textContent || '',
        };
        if (result.docs.includes(${JSON.stringify(actionName)}) &&
            result.graphStats.startsWith('${filesAfter.length} nodes ·')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return result;
    })()`);
    check('assistant write refreshes the office explorer and graph',
      graphAfter.docs.includes(actionName) && graphAfter.graphStats.startsWith(`${filesAfter.length} nodes ·`),
      graphAfter);

    // Hold a real human lock, then retry the same action from the pane.
    const beforeLock = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(actionName)}/contents?access_token=${token}`);
    const beforeLockText = beforeLock.ok ? await readOfficeText(actionName) : '';
    const lock = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(actionName)}?access_token=${token}`, {
      method: 'POST', headers: { 'X-WOPI-Operation': 'LOCK', 'X-WOPI-Lock': 'f09-human' },
    });
    const refused = await evaluate(`(async () => {
      document.getElementById('opencode-office-name').value = ${JSON.stringify(actionName)};
      document.getElementById('opencode-office-text').value = 'SHOULD NOT LAND';
      document.querySelector('[data-office-action="append"]').click();
      const deadline = Date.now() + 15000;
      let texts = [];
      while (Date.now() < deadline) {
        texts = [...document.querySelectorAll('#opencode-messages [data-message-text]')].map(el => el.textContent || '');
        if (texts.some(text => text.includes('open in Collabora'))) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { status: document.getElementById('opencode-office-status').textContent, texts };
    })()`);
    const afterLock = await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(actionName)}/contents?access_token=${token}`);
    const lockText = afterLock.ok ? await readOfficeText(actionName) : '';
    check('a held Collabora lock refuses the assistant append in the pane',
      beforeLock.ok && afterLock.ok && lock.ok && refused.status === 'locked' &&
      refused.texts.some(text => text.includes('open in Collabora')) &&
      lockText === beforeLockText && !lockText.includes('SHOULD NOT LAND'),
      {
        beforeLock: beforeLock.status, afterLock: afterLock.status, lock: lock.status,
        status: refused.status, unchanged: lockText === beforeLockText,
        text: lockText.slice(0, 120),
      });
    await fetch(`${wopiBaseUrl}/wopi/files/${encodeURIComponent(actionName)}?access_token=${token}`, {
      method: 'POST', headers: { 'X-WOPI-Operation': 'UNLOCK', 'X-WOPI-Lock': 'f09-human' },
    });
  }

  const settings = await evaluate(`(async () => {
    const button = [...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'Settings');
    if (!button) return { error: 'settings button missing' };
    button.click();
    const panel = document.getElementById('rls-settings');
    const ids = ['rls-office-editor-url', 'rls-office-wopi-url', 'rls-office-document'];
    const present = ids.every(id => !!panel.querySelector('#' + id));
    const input = panel.querySelector('#rls-office-document');
    input.value = 'settings-edit.docx';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem('rls-ui:config') || '{}'); } catch {}
    button.click();
    return { present, document: stored.office?.document || '', status: panel.querySelector('#rls-settings-status')?.textContent || '' };
  })()`);
  check('Settings exposes the three office inputs', settings.present, settings);
  check('editing an office input writes rls-ui:config', settings.document === 'settings-edit.docx', settings);
}

/** Gated multi-user browser check: login, forced password change, admin cockpit. */
async function runAuthChecks({ evaluate, send, baseUrl, delay }) {
  const daemonUrl = process.env.RLS_DAEMON_URL || 'http://127.0.0.1:8798';
  const password = process.env.RLS_AUTH_PASSWORD || '';
  const nextPassword = process.env.RLS_AUTH_NEW_PASSWORD || 'smoke-admin-new-pass-12345';
  await evaluate(`localStorage.setItem('rls-ui:config', ${JSON.stringify(JSON.stringify({ daemon: { baseUrl: daemonUrl, enabled: true } }))}); true`);
  await send('Page.navigate', { url: baseUrl });
  let login = false;
  for (let i = 0; i < 80; i += 1) {
    login = await evaluate(`!!document.querySelector('input[name="username"]')`);
    if (login) break;
    await delay(150);
  }
  check('auth login form renders for the hosted daemon', login);
  if (!login) return;
  await evaluate(`(() => {
    document.querySelector('input[name="username"]').value = 'owner';
    document.querySelector('input[name="password"]').value = ${JSON.stringify(password)};
    document.querySelector('form button[type="submit"]').click();
    return true;
  })()`);
  let change = false;
  for (let i = 0; i < 80; i += 1) {
    change = await evaluate(`!!document.querySelector('input[name="current"]')`);
    if (change) break;
    await delay(150);
  }
  check('forced first-password change renders', change);
  if (!change) return;
  await delay(300);
  const filled = await evaluate(`(() => {
    const forms = [...document.querySelectorAll('form')];
    const form = forms.find(item => item.querySelector('input[name="current"]')) || forms[0];
    const names = form ? [...form.querySelectorAll('input')].map(input => input.name) : [];
    const pick = name => form?.querySelector('input[name="' + name + '"]');
    const current = pick('current'), next = pick('new'), confirm = pick('confirm');
    if (!current || !next || !confirm) return { ok: false, names };
    current.value = ${JSON.stringify(password)};
    next.value = ${JSON.stringify(nextPassword)};
    confirm.value = ${JSON.stringify(nextPassword)};
    form.querySelector('button[type="submit"]').click();
    return { ok: true, names };
  })()`);
  check('forced password form is fillable', filled?.ok === true, filled);
  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    ready = await evaluate(`window.__RLS_READY__ === true`);
    if (ready) break;
    await delay(250);
  }
  check('auth login reaches the cockpit after changing the password', ready);
  if (!ready) return;
  const state = await evaluate(`(() => ({
    role: window.__RLS_AUTH_USER__?.role,
    admin: !!document.getElementById('rls-admin-toggle'),
    switcher: !!document.querySelector('.mode-switcher'),
    login: !!document.querySelector('input[name="username"]'),
    repos: window.__RLS__.repos().map(repo => repo.id),
  }))()`);
  check('authenticated admin sees the cockpit and admin panel',
    state.role === 'admin' && state.admin && state.switcher && !state.login && state.repos.includes('home'), state);
}

/** Gated F10 browser check: the daemon is already running with desktop config.
 *  It proves a real noVNC canvas mounts through the proxy, that driver state and
 *  release are visible, and that "show me" enters visual mode. */
async function runDesktopChecks({ evaluate, send, baseUrl, delay, errors }) {
  await rfbReady;
  const daemonUrl = process.env.RLS_DAEMON_URL || 'http://127.0.0.1:8787';
  await send('Runtime.evaluate', {
    expression: `localStorage.setItem('rls-ui:config', ${JSON.stringify(JSON.stringify({ daemon: { baseUrl: daemonUrl, enabled: true } }))});`,
  });
  await send('Page.navigate', { url: baseUrl });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
    if (r.result?.result?.value) { ready = true; break; }
    await delay(250);
  }
  check('app reloads with runtime daemon config', ready);
  if (!ready) return;

  let status;
  for (let i = 0; i < 20; i++) {
    status = await evaluate('window.__RLS__.daemon()');
    if (status?.available) break;
    await delay(100);
  }
  check('daemon negotiates desktop capability', status?.capabilities?.includes('desktop') === true, status);

  await evaluate(`window.__RLS__.setWorkspace('vm')`);
  let frame = {};
  for (let i = 0; i < 40; i++) {
    frame = await evaluate(`(() => {
      const el = document.querySelector('#desktop-frame');
      return {
        present: !!el,
        canvas: !!el?.querySelector('canvas'),
        proxy: el?.dataset.proxy || '',
        driver: document.querySelector('#desktop-driver')?.textContent || '',
        release: !!document.querySelector('#desktop-release'),
        children: el?.children.length || 0,
        markup: (el?.innerHTML || '').slice(0, 160),
        status: document.querySelector('#desktop-status')?.textContent || '',
      };
    })()`);
    if (frame.canvas) break;
    await delay(150);
  }
  check('VM workspace mounts a real noVNC canvas', frame.present && frame.canvas, frame);
  check('no VM console errors or exceptions', errors.length === 0, errors.slice(0, 5));
  check('framebuffer attaches through the daemon websocket proxy', frame.proxy.includes('/ws/desktop/'), frame);
  check('driver indicator and release control are exposed', frame.driver.length > 0 && frame.release, frame);

  const mode = await evaluate(`(async () => {
    window.__RLS__.prompt('show me');
    await new Promise(resolve => setTimeout(resolve, 100));
    return document.getElementById('opencode-mode')?.dataset.mode || '';
  })()`);
  check('show me switches the assistant to visual mode', mode === 'visual', mode);
  await evaluate(`window.__RLS__.prompt('done')`);

  const lifecycle = await evaluate(`(async () => {
    const input = document.querySelector('#desktop-snapshot-name');
    const press = id => document.querySelector(id)?.click();
    const settle = () => new Promise(resolve => setTimeout(resolve, 200));
    if (input) input.value = 'browser-smoke';
    press('#desktop-snapshot');
    await settle();
    const afterSnapshot = document.querySelector('#desktop-status')?.textContent || '';
    press('#desktop-restore');
    await settle();
    const afterRestore = document.querySelector('#desktop-status')?.textContent || '';
    press('#desktop-detach');
    await settle();
    return {
      afterSnapshot,
      afterRestore,
      afterDetach: document.querySelector('#desktop-status')?.textContent || '',
      placeholder: document.querySelector('#desktop-placeholder')?.textContent || '',
    };
  })()`);
  check('snapshot control records a named snapshot',
    lifecycle.afterSnapshot.includes('browser-smoke'), lifecycle);
  check('restore control recovers the named snapshot',
    lifecycle.afterRestore.includes('restored'), lifecycle);
  check('detach control disconnects the attached seat',
    lifecycle.afterDetach.includes('detached') && lifecycle.placeholder.includes('detached'), lifecycle);
}

/** Gated live check: requires the Go daemon already running on the default loopback port. */
async function runDaemonChecks({ evaluate, send, baseUrl, delay, errors }) {
  const daemonUrl = process.env.RLS_DAEMON_URL || 'http://127.0.0.1:8787';
  let liveRepos = [];
  try {
    const response = await fetch(`${daemonUrl}/api/repos`);
    if (response.ok) liveRepos = await response.json();
  } catch {}
  const liveRepo = liveRepos.find(repo => repo.id === 'home') || liveRepos[0];
  let liveTree = [];
  if (liveRepo) {
    try {
      const response = await fetch(`${daemonUrl}/api/repos/${encodeURIComponent(liveRepo.id)}/tree`);
      if (response.ok) liveTree = await response.json();
    } catch {}
  }
  const previous = await evaluate(`localStorage.getItem('rls-ui:config')`);
  const restore = previous === null
    ? `localStorage.removeItem('rls-ui:config');`
    : `localStorage.setItem('rls-ui:config', ${JSON.stringify(previous)});`;
  try {
    await send('Runtime.evaluate', {
      expression: `localStorage.setItem('rls-ui:config', ${JSON.stringify(JSON.stringify({ daemon: { baseUrl: daemonUrl, enabled: true } }))});`,
    });
    await send('Page.navigate', { url: baseUrl });

    let ready = false;
    for (let i = 0; i < 80; i++) {
      const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
      if (r.result?.result?.value) { ready = true; break; }
      await delay(250);
    }
    check('app reloads with runtime daemon config', ready);
    if (!ready) return;

    let status;
    for (let i = 0; i < 20; i++) {
      status = await evaluate('window.__RLS__.daemon()');
      if (status?.available) break;
      await delay(100);
    }
    check('daemon health probe negotiates capabilities',
      status?.available === true && status.version === '0.1.0' &&
      Array.isArray(status.capabilities) && status.capabilities.includes('files') &&
      status.capabilities.includes('graph') &&
      (!opencodeMode || status.capabilities.includes('opencode')) &&
      (!officeMode || status.capabilities.includes('office')) &&
      (!ptyMode || status.capabilities.includes('pty')), status);
    check('daemon registry exposes a live repo', !!liveRepo, liveRepos);
    check('live tree endpoint returns stable paths', liveTree.length > 0 && liveTree.every(node => typeof node.path === 'string'), liveTree.slice(0, 3));

    if (liveRepo) {
      await evaluate(`window.__RLS__.setRepo(${JSON.stringify(liveRepo.id)})`);
      let live = null;
      for (let i = 0; i < 20; i++) {
        live = await evaluate(`(() => ({
          repos: window.__RLS__.repos().map(repo => repo.id),
          repo: window.__RLS__.repo(),
          text: document.getElementById('file-tree-container').textContent || '',
        }))()`);
        if (live.repo === liveRepo.id && live.text.includes(liveTree[0]?.name)) break;
        await delay(100);
      }
      check('live repo registry is visible in the UI', live?.repos.includes(liveRepo.id), live);
      check('live tree renders a real root node', !!live?.text.includes(liveTree[0]?.name), {
        expected: liveTree[0]?.name, text: live?.text.slice(0, 200),
      });

      const marker = `rls-f02-smoke-${process.pid}.md`;
      const markerPath = path.join(liveRepo.root, marker);
      const source = `rls-f03-source-${process.pid}.md`;
      const target = `rls-f03-target-${process.pid}.md`;
      const sourcePath = path.join(liveRepo.root, source);
      const targetPath = path.join(liveRepo.root, target);
      try {
        fs.writeFileSync(markerPath, '# live smoke\n');
        let rendered = false;
        for (let i = 0; i < 30; i++) {
          const text = await evaluate(`document.getElementById('file-tree-container').textContent || ''`);
          if (text.includes(marker)) { rendered = true; break; }
          await delay(100);
        }
        check('fsnotify change re-renders the live tree', rendered, marker);

        fs.writeFileSync(sourcePath, '# source placeholder\n');
        let sourceRendered = false;
        for (let i = 0; i < 30; i++) {
          const text = await evaluate(`document.getElementById('file-tree-container').textContent || ''`);
          if (text.includes(source)) { sourceRendered = true; break; }
          await delay(100);
        }
        check('live tree renders the inspector fixture source', sourceRendered, source);
        const focused = await evaluate(`(() => {
          const row = document.querySelector('[data-file-path="${source}"]');
          if (!row) return false;
          row.click();
          return true;
        })()`);
        check('inspector fixture source can be focused', focused === true, source);

        fs.writeFileSync(sourcePath, `[[${target}]]\n`);
        fs.writeFileSync(targetPath, `[[${source}]]\n`);
        const graphResponse = await fetch(`${daemonUrl}/api/repos/${encodeURIComponent(liveRepo.id)}/graph`);
        const graph = graphResponse.ok ? await graphResponse.json() : { nodes: [], links: [] };
        const expected = [
          `${source}\x00${target}`,
          `${target}\x00${source}`,
        ];
        const actual = new Set(graph.links.map(link => `${link.source}\x00${link.target}`));
        const exact = actual.size === expected.length && expected.every(edge => actual.has(edge));
        check('daemon graph parses the exact fixture edge set', exact, {
          expected, actual: [...actual], links: graph.links.slice(0, 10),
        });
        let stats = '';
        for (let i = 0; i < 30; i++) {
          stats = await evaluate(`document.getElementById('graph-stats').textContent || ''`);
          if (stats.includes(`${graph.links.length} edges`)) break;
          await delay(100);
        }
        check('graph renders real daemon edges', stats.includes(`${graph.links.length} edges`), {
          stats, edges: graph.links.length,
        });
        let inspector = '';
        for (let i = 0; i < 30; i++) {
          inspector = await evaluate(`document.getElementById('inspector-content').textContent || ''`);
          if (inspector.includes(target) && inspector.includes('Outgoing (1)')) break;
          await delay(100);
        }
        check('inspector refreshes real outgoing links after fsnotify',
          inspector.includes(target) && inspector.includes('Outgoing (1)'), { inspector });
      } finally {
        fs.rmSync(markerPath, { force: true });
        fs.rmSync(sourcePath, { force: true });
        fs.rmSync(targetPath, { force: true });
      }
    }

    await runStudioChecks({ evaluate, delay }, liveRepo);
    if (status.capabilities.includes('telemetry')) await runTelemetryChecks({ evaluate, delay });
    if (opencodeMode) await runOpenCodeChecks({ evaluate, delay }, liveRepo);
    if (ptyMode) {
      const drawer = await evaluate(`(async () => {
        const button = document.getElementById('btn-terminal-toggle');
        const before = button?.getAttribute('aria-pressed');
        if (button && before === 'false') {
          button.click();
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        return { before, after: button?.getAttribute('aria-pressed') };
      })()`);
      check('terminal drawer starts collapsed before the PTY run',
        drawer.before === 'false' && drawer.after === 'true', drawer);
      await runPtyChecks({ evaluate, delay, daemonUrl }, liveRepo);
    }

    const settings = await evaluate(`(() => {
      const settings = [...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'Settings');
      settings.click();
      const panel = document.getElementById('rls-settings');
      const url = panel.querySelector('#rls-daemon-base-url');
      url.value = 'http://127.0.0.1:9999';
      url.dispatchEvent(new Event('change', { bubbles: true }));
      const stored = JSON.parse(localStorage.getItem('rls-ui:config') || '{}');
      settings.click();
      return { stored: stored.daemon?.baseUrl };
    })()`);
    check('Settings persists the daemon base URL to rls-ui:config',
      settings.stored === 'http://127.0.0.1:9999', settings);
  } finally {
    await send('Runtime.evaluate', { expression: restore });
  }
}

/** Gated F08 checks: real file binding, hot-reload safety, agent diffs and UI iframe. */
async function runStudioChecks({ evaluate, delay }, liveRepo) {
  const rel = 'docs/index.md';
  const abs = path.join(liveRepo.root, 'docs', 'index.md');
  const uiName = `studio-ui-smoke-${process.pid}.html`;
  const uiAbs = path.join(liveRepo.root, uiName);
  const original = fs.readFileSync(abs, 'utf8');
  const priorWorkspace = await evaluate('window.__RLS__.workspace()');
  await evaluate(`window.__RLS__.setWorkspace('studio')`);
  const studio = () => evaluate('window.__RLS__.studio()');
  const sourceText = () => evaluate(`document.querySelector('#studio-markdown-input')?.value || ''`);
  const waitFor = async (predicate, tries = 40) => {
    for (let i = 0; i < tries; i++) {
      if (await predicate()) return true;
      await delay(50);
    }
    return false;
  };
  const waitClean = (needle, tries = 60) => waitFor(async () => {
    const state = await studio();
    return state?.path === rel && !state.dirty && !state.conflict && !state.diffPending &&
      (await sourceText()).includes(needle);
  }, tries);
  try {
    const opened = await evaluate(`(async () => {
      let row = document.querySelector('[data-file-path="docs/index.md"]');
      if (!row) {
        const folder = document.querySelector('[data-folder-path="docs"]');
        if (folder) folder.click();
        // The Files pane loads one level per expansion, so wait for the level.
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && !row) {
          await new Promise(resolve => setTimeout(resolve, 50));
          row = document.querySelector('[data-file-path="docs/index.md"]');
        }
      }
      if (!row) return false;
      row.click();
      return true;
    })()`);
    const bound = await waitFor(async () => (await studio())?.path === rel &&
      (await sourceText()).includes('# Fixture index'));
    check('studio binds and opens a real repo Markdown file', opened && bound, {
      opened, bound, status: await studio(),
    });

    await evaluate(`window.__RLS__.setWorkspace('vm')`);
    await evaluate(`window.__RLS__.setWorkspace('studio')`);
    const remounted = await waitFor(async () => (await studio())?.path === rel &&
      (await sourceText()).includes('# Fixture index') &&
      !(await sourceText()).includes('Status:** draft'));
    check('a studio remount re-reads the bound file instead of the sample', remounted, {
      status: await studio(), source: (await sourceText()).slice(0, 80),
    });

    const longA = '# Hot reload A\n\n' + Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n';
    const longB = '# Hot reload B\n\n' + Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n') + '\n';
    fs.writeFileSync(abs, longA);
    const firstReload = await waitFor(async () => (await sourceText()).includes('Hot reload A'));
    const scrolled = await evaluate(`(() => {
      const input = document.querySelector('#studio-markdown-input');
      const preview = document.querySelector('#studio-markdown-preview');
      if (!input || !preview) return { input: -1, preview: -1 };
      input.style.height = '120px';
      input.scrollTop = 40;
      preview.style.height = '120px';
      preview.scrollTop = 40;
      return { input: input.scrollTop, preview: preview.scrollTop };
    })()`);
    fs.writeFileSync(abs, longB);
    const secondReload = await waitFor(async () => {
      const text = await sourceText();
      return text.includes('Hot reload B') && text.includes('row 39');
    });
    const scrollAfter = await evaluate(`(() => ({
      input: document.querySelector('#studio-markdown-input')?.scrollTop ?? -1,
      preview: document.querySelector('#studio-markdown-preview')?.scrollTop ?? -1,
    }))()`);
    const previewText = await evaluate(`document.querySelector('#studio-markdown-preview')?.textContent || ''`);
    check('external file change hot-reloads source and preview without losing scroll',
      firstReload && secondReload && scrolled.input >= 30 && scrollAfter.input >= 30 &&
      scrolled.preview >= 30 && scrollAfter.preview >= 30 && previewText.includes('Hot reload B'),
      { firstReload, secondReload, scrolled, scrollAfter, preview: previewText.slice(0, 80) });

    fs.writeFileSync(abs, original);
    await waitClean('# Fixture index');
    await evaluate(`window.__RLS__.studioEdit(${JSON.stringify('# local draft\n')})`);
    fs.writeFileSync(abs, '# external overwrite\n');
    await delay(450); // let the debounced save collide with the newer disk version
    const guarded = await studio();
    const keptLocal = (await sourceText()) === '# local draft\n';
    check('a local unsaved edit is not silently clobbered by an external change',
      guarded?.conflict === true && guarded.dirty === true && keptLocal,
      { guarded, keptLocal });
    await evaluate(`document.querySelector('[data-conflict-reload]')?.click()`);
    await waitClean('external overwrite');

    fs.writeFileSync(abs, original);
    await waitClean('# Fixture index');
    fs.writeFileSync(abs, original + '\n## Benchmarks\n\n- `agx64`: 73% NPU\n');
    await waitClean('## Benchmarks');
    await evaluate(`document.dispatchEvent(new CustomEvent('file:edited', { detail: { file: 'docs/index.md', event: 'change' } }))`);
    const diffVisible = await waitFor(async () => (await studio())?.diffPending === true);
    const diffText = await evaluate(`document.querySelector('#doc-diff-summary')?.textContent || ''`);
    const diffLines = await evaluate(`document.querySelector('#doc-diff-lines')?.textContent || ''`);
    check('an agent file change opens a real before/after diff banner',
      diffVisible && diffText.includes('docs/index.md') && /\+/.test(diffText) &&
      diffLines.includes('agx64'), { diffVisible, diffText, diffLines });
    const agentContent = original + '\n## Benchmarks\n\n- `agx64`: 73% NPU\n';
    const inoBefore = fs.statSync(abs).ino;
    await evaluate(`document.querySelector('[data-accept-diff]')?.click()`);
    const accepted = await waitFor(async () => fs.statSync(abs).ino !== inoBefore &&
      fs.readFileSync(abs, 'utf8') === agentContent &&
      (await studio())?.diffPending === false && !(await studio())?.conflict);
    check('Accept Patch writes the agent content to disk',
      accepted && (await sourceText()).includes('## Benchmarks'),
      { accepted, inoBefore, inoAfter: fs.statSync(abs).ino, status: await studio() });

    const revertedText = original + '\n## Benchmarks\n\n- `agx64`: 73% NPU\n\n## Rejected section\n';
    fs.writeFileSync(abs, revertedText);
    await waitClean('Rejected section');
    await evaluate(`document.dispatchEvent(new CustomEvent('file:edited', { detail: { file: 'docs/index.md', event: 'change' } }))`);
    await waitFor(async () => (await studio())?.diffPending === true);
    const revertIno = fs.statSync(abs).ino;
    await evaluate(`document.querySelector('[data-reject-diff]')?.click()`);
    const reverted = await waitFor(async () => fs.statSync(abs).ino !== revertIno &&
      fs.readFileSync(abs, 'utf8') === agentContent && !(await studio())?.diffPending);
    check('Revert restores the file to its pre-diff content',
      reverted && !(await sourceText()).includes('Rejected section'),
      { reverted, status: await studio() });

    const savedText = original + '\n## Benchmarks\n\n- `agx64`: 73% NPU\n\n## Saved locally\n';
    await evaluate(`window.__RLS__.studioEdit(${JSON.stringify(savedText)})`);
    const saved = await waitFor(async () => fs.readFileSync(abs, 'utf8').includes('Saved locally') &&
      (await studio())?.dirty === false && !(await studio())?.conflict, 30);
    check('debounced Studio edits save back to disk', saved, {
      disk: fs.readFileSync(abs, 'utf8').slice(-80), status: await studio(),
    });

    // A dirty editor must survive an Accept click; set the value without an
    // input event so no debounced save races the assertion.
    await evaluate(`(() => {
      const input = document.querySelector('#studio-markdown-input');
      if (input) input.value = '# unsaved local thought\\n';
      return true;
    })()`);
    await evaluate(`document.dispatchEvent(new CustomEvent('file:edited', { detail: { file: 'docs/index.md', event: 'change' } }))`);
    await waitFor(async () => (await studio())?.diffPending === true);
    const dirtyIno = fs.statSync(abs).ino;
    await evaluate(`document.querySelector('[data-accept-diff]')?.click()`);
    await delay(120);
    const dirtyGuard = await studio();
    check('Accept cannot overwrite an unsaved editor',
      dirtyGuard?.conflict === true && dirtyGuard.dirty === true && dirtyGuard.diffPending === true &&
      fs.statSync(abs).ino === dirtyIno, { dirtyGuard, ino: fs.statSync(abs).ino });
    await evaluate(`document.querySelector('[data-conflict-reload]')?.click()`);
    await waitClean('Saved locally');

    fs.writeFileSync(uiAbs, '<h1 id="rls-ui-marker">live UI v1</h1>\n');
    await waitFor(async () => evaluate(`!!document.querySelector('[data-file-path="${uiName}"]')`));
    await evaluate(`(() => {
      const row = document.querySelector('[data-file-path="${uiName}"]');
      if (row) row.click();
      return true;
    })()`);
    const framed = await waitFor(async () => {
      const state = await studio();
      const src = await evaluate(`document.querySelector('#live-ui-iframe')?.getAttribute('srcdoc') || ''`);
      return state.iframe === true && src.includes('live UI v1');
    });
    const sandbox = await evaluate(`document.querySelector('#live-ui-iframe')?.getAttribute('sandbox') || ''`);
    fs.writeFileSync(uiAbs, '<h1 id="rls-ui-marker">live UI v2</h1>\n');
    const reloaded = await waitFor(async () =>
      (await evaluate(`document.querySelector('#live-ui-iframe')?.getAttribute('srcdoc') || ''`)).includes('live UI v2'));
    check('a UI file renders in a sandboxed iframe and hot-reloads on change',
      framed && sandbox === 'allow-scripts' && reloaded, { framed, sandbox, reloaded });
  } finally {
    fs.rmSync(uiAbs, { force: true });
    fs.writeFileSync(abs, original);
    await evaluate(`window.__RLS__.setWorkspace(${JSON.stringify(priorWorkspace)})`);
  }
}

/** Gated F07 check: a live sample updates pills, popover detail and reconnect state. */
async function runTelemetryChecks({ evaluate, delay }) {
  let feed = null;
  for (let i = 0; i < 40; i++) {
    feed = await evaluate(`(() => {
      const samples = window.__RLS__.telemetrySamples();
      const pills = [...document.querySelectorAll('[data-telemetry-node]')];
      return {
        status: window.__RLS__.telemetry(),
        ids: pills.map(p => p.dataset.telemetryNode),
        cpuText: pills.map(p => p.querySelector('b[id^="cpu-"]')?.textContent || ''),
        cpu: samples.map(s => s.cpu),
        histories: samples.map(s => s.cpuHistory?.length || 0),
        bars: document.querySelectorAll('#spark-0 span').length,
      };
    })()`);
    if (feed?.status?.connected && feed.histories.length === 4 && feed.histories.every(n => n >= 2)) break;
    await delay(150);
  }
  check('live telemetry feed connects and streams samples',
    feed?.status?.available === true && feed?.status?.live === true &&
    feed?.status?.connected === true, feed?.status);
  check('live feed keeps the four named cluster nodes',
    ['raxxar', 'agx32', 'agx64', 'vmfarm'].every(id => feed?.ids.includes(id)), feed?.ids);
  check('pills show real CPU values from the feed',
    feed?.cpu.length === 4 && feed?.cpuText.every((text, i) => text === `${feed.cpu[i]}%`), {
      cpu: feed?.cpu, cpuText: feed?.cpuText,
    });
  check('sparklines use rolling history, not static bars',
    feed?.histories.every(n => n >= 2) === true && feed?.bars === 8, {
      histories: feed?.histories, bars: feed?.bars,
    });

  const detail = await evaluate(`(() => {
    document.querySelector('[data-telemetry-node]').click();
    const popover = document.getElementById('cluster-popover');
    return {
      text: popover.textContent || '',
      cores: popover.querySelectorAll('[data-core-index]').length,
      processes: popover.querySelectorAll('[data-process-pid]').length,
      throttle: popover.querySelector('[data-telemetry-throttle]')?.getAttribute('data-telemetry-throttle'),
    };
  })()`);
  check('popover lists per-core loads', detail.cores > 0, detail);
  check('popover lists running processes', detail.processes > 0, detail);
  check('popover reports thermal throttle state',
    detail.throttle === 'true' || detail.throttle === 'false', detail);

  await evaluate(`(() => {
    window.__TELEM_STALE_SEEN__ = 0;
    const strip = document.getElementById('cluster-strip');
    const observer = new MutationObserver(() => {
      window.__TELEM_STALE_SEEN__ += strip.querySelectorAll('[data-telemetry-stale]').length;
    });
    observer.observe(strip, { attributes: true, childList: true, subtree: true });
    window.__TELEM_OBS__ = observer;
    window.__RLS__.telemetryDrop();
  })()`);
  let recovered = null;
  for (let i = 0; i < 40; i++) {
    recovered = await evaluate(`(() => ({
      status: window.__RLS__.telemetry(),
      stale: window.__TELEM_STALE_SEEN__,
      stalePills: document.querySelectorAll('[data-telemetry-stale]').length,
    }))()`);
    if (recovered?.status?.reconnects >= 1 && recovered?.status?.connected === true &&
        recovered?.stalePills === 0) break;
    await delay(150);
  }
  check('socket drop marks nodes stale', recovered?.stale > 0, recovered);
  check('telemetry reconnects and clears stale state',
    recovered?.status?.reconnects >= 1 && recovered?.status?.connected === true &&
    recovered?.status?.stale === false && recovered?.stalePills === 0, recovered);
  await evaluate(`window.__TELEM_OBS__.disconnect()`);
}

/** Gated F05 check: the live shell mounts and a real command echoes over WS. */
async function runPtyChecks({ evaluate, delay, daemonUrl }, liveRepo) {
  await evaluate(`window.__RLS__.setWorkspace('cockpit')`);
  let mount = null;
  for (let i = 0; i < 40; i++) {
    mount = await evaluate(`(() => ({
      pty: window.__RLS__.pty(),
      xterm: !!document.getElementById('terminal-xterm'),
      live: document.getElementById('pane-terminal')?.dataset.live === 'true',
      simulated: !!document.getElementById('terminal-input'),
    }))()`);
    if (mount.pty?.live && mount.xterm && mount.live) break;
    await delay(100);
  }
  check('live PTY replaces the simulated terminal in cockpit',
    mount?.pty?.live === true && mount.xterm === true &&
    mount.live === true && mount.simulated === false, mount);

  // Exercise the same daemon endpoint the browser uses, directly over the
  // WebSocket protocol. A command whose output differs from its echoed input
  // proves the shell actually executed it.
  const cwd = liveRepo?.root || process.cwd();
  const token = `RLS_${process.pid}_DONE`;
  const command = `printf 'RLS_%s_DONE\\n' ${process.pid}\n`;
  const chunks = [];
  const cwds = [];
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(`${daemonUrl.replace(/^http/, 'ws')}/ws/pty`);
    const timer = setTimeout(() => { socket.close(); reject(new Error('PTY echo timed out')); }, 15000);
    let submitted = false;
    socket.addEventListener('open', () =>
      socket.send(JSON.stringify({ type: 'start', cwd, cols: 100, rows: 30 })));
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'error') {
        clearTimeout(timer); socket.close(); reject(new Error(message.error)); return;
      }
      // The OSC 7 cwd frame signals a fresh prompt regardless of uid (PS1 uses
      // "$" or "#"), so submit the command on the first cwd update.
      if (message.type === 'cwd') {
        cwds.push(message.cwd);
        if (!submitted) {
          submitted = true;
          socket.send(JSON.stringify({ type: 'data', data: Buffer.from(command).toString('base64') }));
        }
      }
      if (message.type !== 'data' || typeof message.data !== 'string') return;
      chunks.push(Buffer.from(message.data, 'base64').toString('utf8'));
      if (chunks.join('').includes(token)) {
        clearTimeout(timer); socket.close(); resolve();
      }
    });
    socket.addEventListener('error', error => { clearTimeout(timer); reject(error); });
  });
  check('daemon PTY runs a real shell and echoes a command over WebSocket',
    chunks.join('').includes(token), { tail: chunks.join('').slice(-160) });
  check('daemon PTY reports a cwd inside the configured repo',
    cwds.length > 0 && cwds[0] === cwd, { cwd, cwds: cwds.slice(0, 3) });

  // Type into the mounted xterm itself: a cockpit verb must print locally and
  // the ^U flush must keep the next real command from inheriting stale input.
  await evaluate(`window.__RLS__.terminalSend('help\\r')`);
  let helpText = '';
  for (let i = 0; i < 40; i++) {
    helpText = await evaluate('window.__RLS__.terminalText()');
    if (helpText.includes('commands:')) break;
    await delay(50);
  }
  const termToken = `RLS_TERM_${process.pid}`;
  await evaluate(`window.__RLS__.terminalSend(${JSON.stringify(`printf 'RLS_TERM_%s\\n' ${process.pid}\r`)})`);
  let termText = '';
  for (let i = 0; i < 80; i++) {
    termText = await evaluate('window.__RLS__.terminalText()');
    if (termText.includes(termToken)) break;
    await delay(50);
  }
  check('a cockpit verb and a following real command both work in the live xterm',
    helpText.includes('commands:') && termText.includes(termToken),
    { token: termToken, cockpit: helpText.includes('commands:'), tail: termText.slice(-200) });

  // A workspace swap detaches the cockpit terminal. The old terminal must
  // unsubscribe from the shared PtyProvider, otherwise every PTY frame is
  // written into stale xterms and stale cwd handlers emit duplicate switches.
  const beforeSwap = await evaluate('window.__RLS__.terminalLiveCount()');
  await evaluate(`(() => {
    window.__RLS__.setWorkspace('vm');
    window.__RLS__.setWorkspace('cockpit');
    return true;
  })()`);
  let afterSwap = -1;
  for (let i = 0; i < 40; i++) {
    await delay(50);
    afterSwap = await evaluate('window.__RLS__.terminalLiveCount()');
    if (afterSwap === 1) break;
  }
  check('a workspace round-trip leaves exactly one live terminal attached',
    beforeSwap === 1 && afterSwap === 1, { beforeSwap, afterSwap });

  // The remounted xterm must still reach the shell (the shared provider was
  // not closed by the teardown).
  const remountToken = `RLS_REMOUNT_${process.pid}`;
  await evaluate(`window.__RLS__.terminalSend(${JSON.stringify(`printf 'RLS_REMOUNT_%s\\n' ${process.pid}\r`)})`);
  let remountText = '';
  for (let i = 0; i < 80; i++) {
    remountText = await evaluate('window.__RLS__.terminalText()');
    if (remountText.includes(remountToken)) break;
    await delay(50);
  }
  check('the remounted live terminal still runs real commands',
    remountText.includes(remountToken), { tail: remountText.slice(-200) });
}

/** Gated F06 check: a recorded SSE sequence travels through the daemon proxy. */
async function runOpenCodeChecks({ evaluate, delay }, liveRepo) {
  await evaluate(`(() => {
    window.__RLS_FILE_EDITED__ = null;
    document.addEventListener('file:edited', event => { window.__RLS_FILE_EDITED__ = event.detail; }, { once: true });
    return true;
  })()`);
  const before = await evaluate('window.__RLS__.opencode()');
  check('repo switch re-scopes the live OpenCode session',
    before?.live === true && typeof before.sessionID === 'string' && before.sessionID.length > 0, before);

  await evaluate(`window.__RLS__.prompt('summarise the repository')`);
  const paneTexts = () => evaluate(`[...document.querySelectorAll('#opencode-messages [data-message-text]')].map(el => el.textContent || '')`);
  let assembled = [];
  for (let i = 0; i < 80; i++) {
    assembled = await paneTexts();
    if (assembled.includes('OpenCode live reply')) break;
    await delay(50);
  }
  check('live SSE deltas assemble out-of-order text before the final part',
    assembled.includes('OpenCode live reply'), assembled);

  let finalized = [];
  for (let i = 0; i < 80; i++) {
    finalized = await paneTexts();
    if (finalized.some(text => text.includes('· complete'))) break;
    await delay(50);
  }
  check('final SSE part replaces the assembled stream',
    finalized.some(text => text.includes('OpenCode live reply · complete')), finalized);

  const leaked = await evaluate(`(() => ({
    text: document.getElementById('opencode-messages').textContent || '',
    approvals: [...document.querySelectorAll('#opencode-messages button')].filter(b => b.textContent.trim() === 'Approve').length,
  }))()`);
  check('events from other sessions do not leak into the pane',
    !leaked.text.includes('FOREIGN LEAK') && !leaked.text.includes('foreign action') && leaked.approvals === 1, leaked);

  const edited = await evaluate('window.__RLS_FILE_EDITED__');
  check('agent file-edit event is emitted for F08/F09',
    edited?.file === 'docs/index.md' && edited?.event === 'change', edited);

  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('#opencode-messages button')].find(b => b.textContent.trim() === 'Approve');
    if (button) button.click();
    return !!button;
  })()`);
  let decision = null;
  for (let i = 0; i < 30; i++) {
    decision = await evaluate('window.__RLS__.opencode()');
    if (decision?.lastDecision === 'once') break;
    await delay(100);
  }
  check('permission approve control sends the decision upstream',
    clicked && decision?.lastDecision === 'once', { clicked, decision });

  let locations = [];
  try {
    const stubPort = process.env.RLS_OPENCODE_STUB_PORT || '4096';
    const response = await fetch(`http://127.0.0.1:${stubPort}/api/_stub/session-locations`);
    if (response.ok) locations = await response.json();
  } catch {}
  check('live session is scoped to the active repo cwd',
    locations.length > 0 && locations.at(-1) === liveRepo?.cwd, { locations, cwd: liveRepo?.cwd });
}

function check(name, ok, detail) {
  if (ok) notes.push(`  ok  ${name}`);
  else failures.push(`FAIL  ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
}

let server;
if (!targetUrl) {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = path.resolve(dist, rel);
    if (!file.startsWith(dist)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}
const baseUrl = targetUrl || `http://127.0.0.1:${server.address().port}/`;
const targetOrigin = new URL(baseUrl).origin;
notes.push(`  target ${baseUrl}`);

const chromePort = 9333;
const chrome = spawn('chromium', [
  '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  `--remote-debugging-port=${chromePort}`,
  '--user-data-dir=/tmp/opencode/rls-chrome-smoke',
  'about:blank',
], { stdio: 'ignore' });

const delay = ms => new Promise(r => setTimeout(r, ms));

async function cdp() {
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${chromePort}/json/list`)).json();
      target = list.find(t => t.type === 'page');
      if (target) break;
    } catch {}
    await delay(250);
  }
  if (!target) throw new Error('no Chromium page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  const responses = [];
  const requests = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Network.requestWillBeSent') {
      requests.push(msg.params.request.url);
    }
    if (msg.method === 'Network.responseReceived') {
      responses.push({ url: msg.params.response.url, status: msg.params.response.status });
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(`EXCEPTION ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(`CONSOLE ${msg.params.args.map(a => a.value || a.description || '').join(' ')}`);
    }
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { ws, send, errors, responses, requests };
}

let session;
try {
  session = await cdp();
  const { send } = session;
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  if (!daemonMode) {
    // The checked-in config points at the live loopback daemon, which now
    // requires auth. Keep the base offline smoke hermetic.
    await send('Network.setBlockedURLs', { urls: ['http://127.0.0.1:8787/*'] });
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: baseUrl });
  // The checked-in config points at the live loopback daemon. Keep the base
  // smoke hermetic: seed the offline override, then reload before asserting.
  await delay(400);
  await send('Runtime.evaluate', {
    expression: `localStorage.setItem('rls-ui:config', JSON.stringify({ daemon: { enabled: false } }))`,
  });
  session.requests.length = 0;
  await send('Page.navigate', { url: baseUrl });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
    if (r.result?.result?.value) { ready = true; break; }
    await delay(250);
  }
  check('app bootstraps and sets __RLS_READY__', ready);
  if (ready) {
    const evaluate = async expression => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
      return r.result?.result?.value;
    };

    const drawerDefault = await evaluate(`(() => {
      const split = document.querySelector('[data-split="cockpit-center"]');
      const button = document.getElementById('btn-terminal-toggle');
      const terminal = document.getElementById('pane-terminal')?.getBoundingClientRect();
      return {
        collapsed: split?.classList.contains('terminal-collapsed'),
        h: Math.round(terminal?.height || 0),
        pressed: button?.getAttribute('aria-pressed'),
      };
    })()`);
    if (!ptyMode) {
      check('terminal drawer starts collapsed',
        drawerDefault.collapsed === true && drawerDefault.h === 0 && drawerDefault.pressed === 'false', drawerDefault);
    }
    await evaluate(`(async () => {
      const button = document.getElementById('btn-terminal-toggle');
      if (button && button.getAttribute('aria-pressed') === 'false') {
        button.click();
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      return true;
    })()`);
    const persisted = await evaluate(`JSON.parse(localStorage.getItem('rls-ui:config') || '{}').workspaces?.cockpit?.terminalOpen`);
    check('terminal drawer persists its open state', persisted === true, persisted);
    const state = await evaluate(`(() => {
      const rect = id => document.getElementById(id)?.getBoundingClientRect();
      const box = el => el ? { w: Math.round(el.width), h: Math.round(el.height), x: Math.round(el.x), y: Math.round(el.y) } : null;
      const total = rect('workspace-container')?.width || 1;
      const pct = id => Math.round((rect(id)?.width || 0) / total * 100);
      return {
        title: document.title,
        headerH: Math.round(document.querySelector('header')?.getBoundingClientRect().height || 0),
        pills: document.querySelectorAll('[data-telemetry-node]').length,
        left: pct('pane-left'), center: pct('pane-center'), right: pct('pane-right'),
        views: [...document.querySelectorAll('[data-view]')].map(e => e.dataset.view),
        splitters: document.querySelectorAll('[data-splitter]').length,
        graphStats: document.getElementById('graph-stats')?.textContent || '',
        files: document.getElementById('file-tree-container')?.children.length || 0,
        activeWorkspace: window.__RLS__.workspace(),
        daemon: window.__RLS__.daemon(),
        paneCenterCount: document.querySelectorAll('#pane-center').length,
        centerSplit: box(document.querySelector('[data-split="cockpit-center"]')?.getBoundingClientRect()),
        graph: box(rect('pane-graph')),
        terminal: box(rect('pane-terminal')),
        activeTab: (() => {
          const selected = [...document.querySelectorAll('.mode-switcher [role="tab"]')]
            .filter(tab => tab.getAttribute('aria-selected') === 'true');
          return { count: selected.length, highlighted: selected.length === 1 && selected[0].classList.contains('bg-gh-accent') };
        })(),
        viewport: { w: innerWidth, h: innerHeight },
      };
    })()`);
    check('title is branded', /Real-Life Spark UI/.test(state.title), state.title);
    check('telemetry strip is 38px', state.headerH === 38, state.headerH);
    check('four cluster telemetry nodes', state.pills === 4, state.pills);
    const monitorForm = await evaluate(`(() => {
      document.getElementById('btn-add-monitor')?.click();
      const form = document.getElementById('monitor-form');
      const opened = !!form && !form.classList.contains('hidden');
      const host = document.getElementById('monitor-host');
      if (host) host.value = 'agx32; rm -rf /';
      form?.requestSubmit();
      const error = document.getElementById('monitor-form-error')?.textContent || '';
      document.getElementById('btn-close-monitor-form')?.click();
      return { opened, error, closed: form?.classList.contains('hidden') };
    })()`);
    check('SSH monitor form opens and rejects unsafe hosts',
      monitorForm.opened && monitorForm.closed && /Host/.test(monitorForm.error), monitorForm);
    // The simulated provider must survive the post-probe swap: a frozen strip
    // still has four pills and the right height, so liveness needs its own check.
    const cpuBefore = await evaluate(`document.querySelector('#cpu-0')?.textContent || ''`);
    let cpuAfter = cpuBefore;
    for (let i = 0; i < 40 && cpuAfter === cpuBefore; i++) {
      await delay(150);
      cpuAfter = await evaluate(`document.querySelector('#cpu-0')?.textContent || ''`);
    }
    check('offline telemetry strip keeps simulating live samples',
      cpuBefore.length > 0 && cpuAfter !== cpuBefore, { cpuBefore, cpuAfter });
    check('panes default to 18/50/32', [state.left, state.center, state.right].join('/') === '18/50/32', state);
    check('cockpit mounts the four shell views', ['file-explorer', 'graph', 'terminal', 'opencode'].every(v => state.views.includes(v)), state.views);
    check('workspace is cockpit', state.activeWorkspace === 'cockpit', state.activeWorkspace);
    check('daemon-absent fallback stays unavailable with no capabilities',
      state.daemon.available === false && state.daemon.version === '' && state.daemon.capabilities.length === 0, state.daemon);
    check('cockpit has three config-driven splitters', state.splitters === 3, state.splitters);
    check('graph reports nodes and edges', /13 nodes · 18 edges/.test(state.graphStats), state.graphStats);
    const zoomChecks = await evaluate(`(async () => {
      const readout = document.getElementById('zoom-readout');
      const initial = readout?.textContent || '';
      document.getElementById('btn-zoom-in').click();
      const zoomed = readout?.textContent || '';
      document.getElementById('btn-zoom-out').click();
      const restored = readout?.textContent || '';
      document.getElementById('btn-zoom-in').click();
      document.getElementById('btn-recenter').click();
      // Recenter now eases; wait for the glide to settle.
      await new Promise(resolve => setTimeout(resolve, 1600));
      return { initial, zoomed, restored, reset: readout?.textContent || '' };
    })()`);
    const zoomValue = value => Number((value || '').replace('%', ''));
    check('graph zoom controls and recenter work',
      zoomChecks.zoomed !== zoomChecks.initial && zoomChecks.restored === zoomChecks.initial &&
      Math.abs(zoomValue(zoomChecks.reset) - zoomValue(zoomChecks.initial)) <= 1, zoomChecks);
    const pinch = await evaluate(`(async () => {
      const readout = document.getElementById('zoom-readout');
      const canvas = document.getElementById('graph-canvas');
      const rect = canvas.getBoundingClientRect();
      const fire = (type, x, y, pointerId, isPrimary) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, isPrimary, button: 0, buttons: 1,
      }));
      const before = readout?.textContent || '';
      fire('pointerdown', rect.left + 100, rect.top + 100, 11, true);
      fire('pointerdown', rect.left + 200, rect.top + 100, 12, false);
      fire('pointermove', rect.left + 260, rect.top + 100, 12, false);
      const zoomed = readout?.textContent || '';
      fire('pointerup', rect.left + 260, rect.top + 100, 12, false);
      fire('pointerup', rect.left + 100, rect.top + 100, 11, true);
      document.getElementById('btn-recenter').click();
      await new Promise(resolve => setTimeout(resolve, 1600));
      return { before, zoomed, reset: readout?.textContent || '' };
    })()`);
    const zoomPercent = value => Number((value || '').replace('%', ''));
    check('pinch zoom tracks a secondary pointer',
      pinch.zoomed !== pinch.before && Math.abs(zoomPercent(pinch.reset) - zoomPercent(pinch.before)) <= 1, pinch);
    const styler = await evaluate(`(() => {
      const button = document.getElementById('btn-graph-style');
      const panel = document.getElementById('graph-style-panel');
      button.click();
      const result = {
        open: !panel.classList.contains('hidden'),
        controls: panel.querySelectorAll('[data-style-key]').length,
        starControls: panel.querySelectorAll('[data-star-key]').length,
        scopes: panel.querySelector('#graph-style-scope')?.options.length || 0,
        nodeTokens: [...panel.querySelectorAll('[data-style-key="nodeColor"] option')].map(o => o.value),
        edgeTokens: [...panel.querySelectorAll('[data-style-key="edgeColor"] option')].map(o => o.value),
        palettes: [...panel.querySelectorAll('[data-star-key="palette"] option')].map(o => o.value),
        layouts: [...panel.querySelectorAll('[data-star-key="layout"] option')].map(o => o.value),
        modeLabel: document.getElementById('btn-mode-2d')?.textContent?.trim() || '',
      };
      button.click();
      return result;
    })()`);
    check('graph styler exposes the full surface',
      styler.open && styler.controls >= 15 && styler.starControls >= 6 && styler.scopes >= 2, styler);
    check('graph styler colours are bounded token names',
      JSON.stringify(styler.nodeTokens) === JSON.stringify(['accent', 'purple', 'muted']) &&
      JSON.stringify(styler.edgeTokens) === JSON.stringify(['muted', 'coral']), styler);
    check('star-map styler exposes palette and layout presets',
      JSON.stringify(styler.palettes) === JSON.stringify(['wayfinder', 'token']) &&
      JSON.stringify(styler.layouts) === JSON.stringify(['rank', 'physics']) &&
      styler.modeLabel === 'Starmap', styler);
    const starStyle = await evaluate(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const button = document.getElementById('btn-graph-style');
      const panel = document.getElementById('graph-style-panel');
      if (panel.classList.contains('hidden')) button.click();
      const q = selector => panel.querySelector(selector);
      const set = (element, value) => { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); };
      const toggle = element => { element.checked = !element.checked; element.dispatchEvent(new Event('change', { bubbles: true })); };
      const initial = window.__RLS__.starmap();
      set(q('[data-star-key="palette"]'), 'token');
      await frame();
      const token = window.__RLS__.starmap();
      set(q('[data-star-key="palette"]'), 'wayfinder');
      await frame();
      toggle(q('[data-star-key="labels"]'));
      await frame();
      const labelsOff = window.__RLS__.starmap();
      toggle(q('[data-star-key="labels"]'));
      await frame();
      const labelsOn = window.__RLS__.starmap();
      toggle(q('[data-star-key="flow"]'));
      await frame();
      const canvas = document.getElementById('graph-canvas');
      const rect = canvas.getBoundingClientRect();
      const point = window.__RLS__.graph().nodes.find(node =>
        Math.abs(node.x) < rect.width / 2 - 60 && Math.abs(node.y) < rect.height / 2 - 60);
      if (point) {
        const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
        const fire = type => canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, clientX: cx + point.x, clientY: cy + point.y,
          pointerId: 31, isPrimary: true, button: 0, buttons: 1,
        }));
        fire('pointerdown');
        fire('pointerup');
        await frame();
      }
      const flowOff = window.__RLS__.starmap();
      toggle(q('[data-star-key="flow"]'));
      await frame();
      const flowOn = window.__RLS__.starmap();
      set(q('[data-star-key="layout"]'), 'physics');
      await frame(); await frame();
      const physics = window.__RLS__.starmap();
      set(q('[data-star-key="layout"]'), 'rank');
      await frame();
      const rank = window.__RLS__.starmap();
      set(q('#graph-style-scope'), 'home');
      await frame();
      set(q('[data-star-key="palette"]'), 'token');
      await frame();
      const repoToken = window.__RLS__.starmap();
      const stored = JSON.parse(localStorage.getItem('rls-ui:config') || '{}');
      set(q('#graph-style-scope'), '');
      await frame();
      const globalPalette = q('[data-star-key="palette"]')?.value || '';
      set(q('#graph-style-scope'), 'home');
      await frame();
      q('#btn-style-scope-reset').click();
      await frame();
      const reset = window.__RLS__.starmap();
      set(q('#graph-style-scope'), '');
      await frame();
      set(q('[data-star-key="density"]'), '1.5');
      await frame();
      q('#btn-style-scope-reset').click();
      await frame();
      const globalReset = window.__RLS__.starmap();
      if (!panel.classList.contains('hidden')) button.click();
      return { initial, token, labelsOff, labelsOn, flowOff, flowOn, physics, rank, repoToken, stored, globalPalette, reset, globalReset };
    })()`);
    check('star-map palette switches to the token preset', starStyle.token.palette === 'token', starStyle.token);
    check('star-map labels toggle clears and restores the declutter pass',
      starStyle.labelsOff.labelsDrawn === 0 && starStyle.labelsOn.labelsDrawn > 0,
      { off: starStyle.labelsOff.labelsDrawn, on: starStyle.labelsOn.labelsDrawn });
    check('star-map edge flow toggles on and off',
      starStyle.flowOff.flowEdges === 0 && starStyle.flowOn.flowEdges > 0,
      { off: starStyle.flowOff.flowEdges, on: starStyle.flowOn.flowEdges });
    check('star-map layout switches between rank and live physics',
      starStyle.physics.layout === 'physics' && starStyle.rank.layout === 'rank',
      { physics: starStyle.physics.layout, rank: starStyle.rank.layout });
    check('per-repo star-map overrides persist and reset to the global default',
      starStyle.repoToken.palette === 'token' &&
      starStyle.stored.graph?.starmap?.repos?.home?.palette === 'token' &&
      starStyle.globalPalette === 'wayfinder' &&
      starStyle.reset.palette === 'wayfinder' && starStyle.globalReset.density === 1,
      { repo: starStyle.repoToken.palette, stored: starStyle.stored.graph?.starmap?.repos?.home, global: starStyle.globalPalette, reset: starStyle.reset.palette, density: starStyle.globalReset.density });

    check('file tree rendered', state.files >= 10, state.files);
    check('single pane-center element', state.paneCenterCount === 1, state.paneCenterCount);
    check('center split has non-zero height', !!state.centerSplit && state.centerSplit.h > 0, state.centerSplit);
    check('graph pane has non-zero size', !!state.graph && state.graph.w > 0 && state.graph.h > 0, state.graph);
    check('terminal pane has non-zero size', !!state.terminal && state.terminal.w > 0 && state.terminal.h > 0, state.terminal);
    check('graph and terminal panes lie inside the viewport',
      [state.graph, state.terminal].every(b => b && b.x >= 0 && b.y >= 0 &&
        b.x + b.w <= state.viewport.w + 1 && b.y + b.h <= state.viewport.h + 1),
      { graph: state.graph, terminal: state.terminal, viewport: state.viewport });
    check('active mode tab is selected and highlighted',
      state.activeTab.count === 1 && state.activeTab.highlighted, state.activeTab);

    const giteaFrameExpected = new URL(baseUrl).origin === 'https://real-life.dev';
    const forge = await evaluate(`(() => {
      window.__RLS__.setWorkspace('gitea');
      return {
        workspace: window.__RLS__.workspace(),
        views: [...document.querySelectorAll('[data-view]')].map(el => el.dataset.view),
        frameSrc: document.getElementById('gitea-frame')?.getAttribute('src') || '',
        fallback: !!document.getElementById('gitea-fallback'),
        forgeTab: document.getElementById('mode-btn-gitea')?.getAttribute('aria-selected'),
      };
    })()`);
    check('gitea workspace mounts the Gitea view and keeps shared leaves',
      forge.workspace === 'gitea' &&
      ['file-explorer', 'gitea', 'opencode'].every(view => forge.views.includes(view)), forge);
    const giteaFrameOk = giteaFrameExpected
      ? forge.frameSrc === giteaUrl && !forge.fallback
      : forge.frameSrc === '' && forge.fallback;
    check(giteaFrameExpected ? 'deployed origin embeds the public Gitea URL'
                             : 'cross-origin local dev shows an explicit Gitea fallback',
      giteaFrameOk, forge);
    check('gitea tab participates in the mode-switcher tablist', forge.forgeTab === 'true', forge);

    // The active workspace is persisted, so a reload mounts the full forge tree.
    // Guard the centre-pane seam: without it the frame has zero height.
    await send('Page.navigate', { url: baseUrl });
    let forgeReady = false;
    for (let i = 0; i < 80; i++) {
      try {
        const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
        if (r.result?.result?.value) { forgeReady = true; break; }
      } catch { /* navigation in progress */ }
      await delay(250);
    }
    const forgeTargetId = giteaFrameExpected ? 'gitea-frame' : 'gitea-fallback';
    const reloadedForge = await evaluate(`(() => {
      const target = document.getElementById('${forgeTargetId}');
      return {
        workspace: window.__RLS__.workspace(),
        views: [...document.querySelectorAll('[data-view]')].map(el => el.dataset.view),
        frameH: target ? Math.round(target.getBoundingClientRect().height) : 0,
        centerH: Math.round(document.getElementById('pane-center')?.getBoundingClientRect().height || 0),
      };
    })()`);
    check('gitea survives a reload with a visible Gitea view',
      forgeReady && reloadedForge.workspace === 'gitea' &&
      ['file-explorer', 'gitea', 'opencode'].every(view => reloadedForge.views.includes(view)) &&
      reloadedForge.frameH > 0 && reloadedForge.centerH > 0,
      { forgeReady, ...reloadedForge });

    await evaluate(`window.__RLS__.setWorkspace('cockpit')`);
    const restored = await evaluate(`(() => ({
      workspace: window.__RLS__.workspace(),
      views: [...document.querySelectorAll('[data-view]')].map(el => el.dataset.view),
      graphH: Math.round(document.getElementById('pane-graph')?.getBoundingClientRect().height || 0),
      terminalH: Math.round(document.getElementById('pane-terminal')?.getBoundingClientRect().height || 0),
    }))()`);
    check('switching back restores graph and terminal with non-zero height',
      restored.workspace === 'cockpit' && ['graph', 'terminal'].every(view => restored.views.includes(view)) &&
      restored.graphH > 0 && restored.terminalH > 0, restored);

    const orbit = await evaluate(`(async () => {
      window.__RLS__.setWorkspace('cockpit');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.getElementById('btn-mode-3d').click();
      const mode3d = window.__RLS__.graph().mode;
      const canvas = document.getElementById('graph-canvas');
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const fire = (type, x, y, pointerId) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, isPrimary: true, button: 0, buttons: 1,
      }));
      const sameCam = (a, b) => ['x', 'y', 'zoom', 'rotX', 'rotY'].every(key => a[key] === b[key]);
      const moved = (a, b) => !!a && !!b && Math.hypot(b.x - a.x, b.y - a.y) > 1;
      // Physics keeps moving 3D nodes, so resolve the press point from a live
      // snapshot and retry once if the press landed on empty space.
      const dragNode = (node, pointerId) => {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const live = window.__RLS__.graph().nodes.find(item => item.id === node.id);
          if (!live) return null;
          // The centre header can reflow during the test; always use the live box.
          const box = canvas.getBoundingClientRect();
          const nx = box.left + box.width / 2 + live.x;
          const ny = box.top + box.height / 2 + live.y;
          const cameraBefore = window.__RLS__.camera();
          fire('pointerdown', nx, ny, pointerId);
          const pressed = window.__RLS__.graph();
          if (!pressed.draggingNode) {
            fire('pointerup', nx, ny, pointerId);
            continue;
          }
          const posBefore = pressed.nodes.find(item => item.id === node.id);
          fire('pointermove', nx + 30, ny + 10, pointerId);
          const posAfter = window.__RLS__.graph().nodes.find(item => item.id === node.id);
          fire('pointerup', nx + 30, ny + 10, pointerId);
          const cameraAfter = window.__RLS__.camera();
          return {
            wanted: node.id,
            selectedNode: pressed.selectedNode,
            moved: moved(posBefore, posAfter),
            cameraUnchanged: sameCam(cameraBefore, cameraAfter),
            cameraBefore,
            cameraAfter,
          };
        }
        return null;
      };
      const visibleNode = () => window.__RLS__.graph().nodes.find(item =>
        Math.abs(item.x) < rect.width / 2 - 40 && Math.abs(item.y) < rect.height / 2 - 40);
      const node = visibleNode();
      const nodeDrag = node ? dragNode(node, 1) : null;
      const before = window.__RLS__.camera();
      const ox = rect.left + 10, oy = rect.top + 10;
      fire('pointerdown', ox, oy, 2);
      const duringOrbit = window.__RLS__.graph();
      fire('pointermove', ox + 90, oy + 30, 2);
      const duringOrbitAfterMove = window.__RLS__.graph();
      fire('pointerup', ox + 90, oy + 30, 2);
      const after = window.__RLS__.camera();
      const afterRelease = window.__RLS__.graph();
      const projectionChanged = duringOrbit.nodes.some((item, i) => {
        const next = duringOrbitAfterMove.nodes[i];
        return Math.hypot(next.x - item.x, next.y - item.y) > 1;
      });
      fire('pointerdown', ox, oy, 3);
      fire('pointermove', ox, oy - 1000, 3);
      fire('pointerup', ox, oy - 1000, 3);
      const clamped = window.__RLS__.camera();
      // Dispatch lands on the canvas element regardless of where the node
      // projects, so reuse the same node instead of searching the viewport.
      const clampDrag = node ? dragNode(node, 4) : null;
      document.getElementById('btn-recenter').click();
      const reset = window.__RLS__.camera();
      document.getElementById('btn-mode-2d').click();
      return {
        mode3d, nodeDrag, clampDrag, before, after, clamped, duringOrbit: {
          orbiting: duringOrbit.orbiting,
        }, projectionChanged, afterRelease: { orbiting: afterRelease.orbiting },
        reset, mode: window.__RLS__.graph().mode,
      };
    })()`);
    check('scripted 3D node drag moves the selected node, not the camera',
      orbit.mode3d === '3d' && orbit.nodeDrag && orbit.nodeDrag.selectedNode === orbit.nodeDrag.wanted &&
      orbit.nodeDrag.moved && orbit.nodeDrag.cameraUnchanged, orbit.nodeDrag);
    check('3D node drag still works at the rotX clamp',
      orbit.clampDrag && orbit.clampDrag.selectedNode === orbit.clampDrag.wanted &&
      orbit.clampDrag.moved && orbit.clampDrag.cameraUnchanged, orbit.clampDrag);
    check('3D orbit drag changes camera rotation',
      orbit.after.rotY !== orbit.before.rotY && orbit.after.rotX !== orbit.before.rotX, orbit);
    check('orbit updates the projection live and releases on pointerup',
      orbit.duringOrbit.orbiting && orbit.projectionChanged && !orbit.afterRelease.orbiting, orbit);
    check('vertical orbit clamps rotX to the gimbal-safe limit', orbit.clamped.rotX === -1.4, orbit.clamped);
    check('recenter restores the default rotation and fits the 3D volume',
      orbit.reset.rotX === 0.35 && orbit.reset.rotY === 0.45 &&
      orbit.reset.zoom >= 0.15 && orbit.reset.zoom <= 4 &&
      Number.isFinite(orbit.reset.x) && Number.isFinite(orbit.reset.y), orbit.reset);
    check('mode toggle returns to 2D', orbit.mode === '2d', orbit.mode);

    const star = await evaluate(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.getElementById('btn-mode-2d').click();
      window.__RLS__.setStarmap({ palette: 'wayfinder', labels: true, flow: true, motion: true });
      await frame();
      const canvas = document.getElementById('graph-canvas');
      const rect = canvas.getBoundingClientRect();
      const initial = window.__RLS__.starmap();
      const target = window.__RLS__.graph().nodes.find(node =>
        Math.abs(node.x) < rect.width / 2 - 60 && Math.abs(node.y) < rect.height / 2 - 60);
      const fire = (type, x, y, pointerId) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, isPrimary: true, button: 0, buttons: 1,
      }));
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const sameCam = (a, b) => ['x', 'y', 'zoom', 'rotX', 'rotY'].every(key => a[key] === b[key]);
      let selected = null, flow = 0, labels = 0, dragMoved = false, cameraUnchanged = false;
      if (target) {
        fire('pointerdown', cx + target.x, cy + target.y, 11);
        const cameraBefore = window.__RLS__.camera();
        const posBefore = window.__RLS__.graph().nodes.find(item => item.id === target.id);
        fire('pointermove', cx + target.x + 24, cy + target.y + 12, 11);
        const posAfter = window.__RLS__.graph().nodes.find(item => item.id === target.id);
        fire('pointerup', cx + target.x + 24, cy + target.y + 12, 11);
        await frame();
        selected = window.__RLS__.graph().selectedNode;
        flow = window.__RLS__.starmap().flowEdges;
        labels = window.__RLS__.starmap().labelsDrawn;
        dragMoved = selected === target.id && !!posBefore && !!posAfter &&
          Math.hypot(posAfter.x - posBefore.x, posAfter.y - posBefore.y) > 1;
        cameraUnchanged = sameCam(cameraBefore, window.__RLS__.camera());
      }
      window.__RLS__.setStarmap({ labels: false });
      await frame();
      const labelsOff = window.__RLS__.starmap().labelsDrawn;
      window.__RLS__.setStarmap({ labels: true });
      window.__RLS__.setGraphFixture(300);
      await frame(); await frame(); await frame();
      const large = window.__RLS__.starmap();
      const largeNodes = window.__RLS__.graph().nodes.length;
      return { initial, selected, flow, labels, labelsOff, dragMoved, cameraUnchanged, large, largeNodes };
    })()`);
    check('starmap is the default 2D renderer with the wayfinder palette',
      star.initial.mode === 'starmap' && star.initial.palette === 'wayfinder', star.initial);
    check('starmap draws labels and outgoing flow on selection with no decorative starfield',
      star.labels > 0 && star.initial.starsDrawn === 0 && star.flow > 0,
      { labels: star.labels, stars: star.initial.starsDrawn, flow: star.flow });
    check('2D drag moves a star without moving the camera', star.dragMoved && star.cameraUnchanged, star);
    check('labels toggle clears the declutter pass', star.labelsOff === 0, star.labelsOff);
    check('300-node fixture renders through the star-map path',
      star.largeNodes === 300 && star.large.mode === 'starmap' && star.large.starsDrawn === 0,
      { nodes: star.largeNodes, frameMs: star.large.frameMs, fallback: star.large.fallback, labels: star.large.labelsDrawn });
    notes.push(`  starmap 300-node frame ${star.large.frameMs}ms over ${star.large.samples} samples (fallback ${star.large.fallback})`);
    await evaluate(`(async () => {
      await window.__RLS__.refreshTree();
      for (let i = 0; i < 40; i++) {
        if (window.__RLS__.graph().nodes.length === 13) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    })()`);

    const modes = await evaluate(`(() => {
      const r = {};
      window.__RLS__.setWorkspace('studio');
      r.studio = !document.querySelector('[data-view="studio"]').classList.contains('hidden') && window.__RLS__.workspace() === 'studio';
      r.studioSplitters = document.querySelectorAll('[data-splitter]').length;
      r.studioDocSplit = !!document.querySelector('#splitter-studio-split');
      r.studioPreview = (document.querySelector('#studio-markdown-preview')?.textContent || '').includes('Cluster Architecture Report');
      r.studioSandbox = (document.querySelector('#live-ui-sandbox')?.textContent || '').includes('ClusterControlWidget');
      window.__RLS__.setWorkspace('vm');
      r.vm = !document.querySelector('[data-view="vm"]').classList.contains('hidden') && window.__RLS__.workspace() === 'vm';
      window.__RLS__.setWorkspace('local-ai');
      r.localAi = !document.querySelector('[data-view="local-ai"]').classList.contains('hidden') && window.__RLS__.workspace() === 'local-ai';
      r.localAiModels = document.querySelectorAll('#view-local-ai input[name="local-ai-model"]').length;
      r.localAiTabs = document.querySelectorAll('#view-local-ai [data-local-ai-tab]').length;
      r.localAiTab = document.getElementById('mode-btn-local-ai')?.getAttribute('aria-selected');
      window.__RLS__.setWorkspace('cockpit');
      r.back = !document.querySelector('[data-view="graph"]').classList.contains('hidden') && window.__RLS__.workspace() === 'cockpit';
      return r;
    })()`);
    check('studio workspace mode mounts and switches', modes.studio, modes);
    check('studio mounts its doc/preview splitter', modes.studioDocSplit, modes);
    check('studio renders its initial doc preview', modes.studioPreview, modes);
    check('studio renders its live UI sandbox', modes.studioSandbox, modes);
    check('shared outer splitters stay mounted across workspaces', modes.studioSplitters === 2, modes);
    check('vm workspace mode mounts and switches', modes.vm, modes);
    check('local-ai workspace mounts the model catalog', modes.localAi && modes.localAiModels === 5, modes);
    check('local-ai exposes Models, Conversations, Chat and Context', modes.localAiTabs === 4, modes);
    check('local-ai tab participates in the mode-switcher tablist', modes.localAiTab === 'true', modes);
    check('mode switching returns to cockpit', modes.back, modes);

    const settingsSections = await evaluate(`(() => {
      const text = document.getElementById('rls-settings')?.textContent || '';
      return {
        connections: text.includes('Connections'),
        localAi: text.includes('Local AI'),
        cockpit: text.includes('Cockpit'),
        notifications: text.includes('Notifications'),
        security: text.includes('Security'),
        privacy: text.includes('Privacy'),
        about: text.includes('About'),
        workspace: text.includes('Active workspace'),
      };
    })()`);
    check('settings menu exposes the mobile parity sections',
      Object.values(settingsSections).every(Boolean), settingsSections);
    const notificationUi = await evaluate(`(async () => {
      const button = document.getElementById('rls-notify-permission');
      const state = document.getElementById('rls-notify-permission-state');
      button?.click();
      await new Promise(resolve => setTimeout(resolve, 150));
      button?.click();
      await new Promise(resolve => setTimeout(resolve, 150));
      return { button: !!button, state: state?.textContent || '', supported: 'Notification' in window };
    })()`);
    check('settings exposes the desktop notification permission control',
      notificationUi.button && ['granted', 'denied', 'default', 'unsupported'].includes(notificationUi.state),
      notificationUi);

    let notificationPolicy = null;
    try {
      await send('Browser.grantPermissions', {
        origin: new URL(baseUrl).origin,
        permissions: ['notifications'],
      });
      const granted = await evaluate(`Notification.permission`);
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      const focused = await evaluate(`(() => {
        window.__notifyCalls = 0;
        window.Notification = class { static permission = 'granted'; constructor() { window.__notifyCalls += 1; } };
        const result = window.__RLS__.notifyTest('errors', 'Smoke', 'Focused tab');
        return { result, calls: window.__notifyCalls };
      })()`);
      await send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      const unfocused = await evaluate(`(() => {
        const result = window.__RLS__.notifyTest('errors', 'Smoke', 'Unfocused tab');
        return { result, calls: window.__notifyCalls };
      })()`);
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      notificationPolicy = { granted, focused, unfocused };
      check('browser notification permission can be granted', granted === 'granted', notificationPolicy);
      check('notification policy suppresses the focused tab and sends when unfocused',
        focused.result === false && focused.calls === 0 && unfocused.result === true && unfocused.calls === 1,
        notificationPolicy);
    } catch (error) {
      check('browser notification permission can be granted', false, String(error));
    }

    const theme = await evaluate(`(() => {
      window.__RLS__.setThemeOverride({ accent: '#ff0000' });
      const applied = document.documentElement.style.getPropertyValue('--gh-accent').trim();
      window.__RLS__.resetOverrides();
      const reset = document.documentElement.style.getPropertyValue('--gh-accent').trim();
      return { applied, reset };
    })()`);
    check('theme override applies instantly', theme.applied === '#ff0000', theme);
    check('reset restores repo default theme token', theme.reset === '#58a6ff', theme);

    const staticHost = await evaluate(`(() => {
      const external = [...document.querySelectorAll('script[src], link[rel="stylesheet"][href]')]
        .map(el => el.src || el.href)
        .filter(href => { try { return new URL(href, location.href).origin !== location.origin; } catch { return true; } });
      return { external, href: location.href, origin: location.origin };
    })()`);
    check('page served from the target origin', staticHost.origin === targetOrigin, { origin: staticHost.origin, targetOrigin });
    check('no external-origin scripts or stylesheets', staticHost.external.length === 0, staticHost.external);

    await delay(150);
    // /wopi and /office are proxied bridge endpoints, not bundled assets; the
    // static harness has no bridge, so their 404 is expected.
    const isBridgePath = pathname => /^\/(wopi|office)(\/|$)/.test(pathname);
    const assetFailures = session.responses.filter(r => {
      if (r.status < 400) return false;
      const url = new URL(r.url);
      return url.origin === staticHost.origin && !isBridgePath(url.pathname);
    });
    check('all same-origin asset requests succeed', assetFailures.length === 0, assetFailures.slice(0, 5));
    const healthProbes = session.requests.filter(url => new URL(url).pathname === '/health');
    check('disabled daemon sends no health probe', healthProbes.length === 0, healthProbes);

    const saveBack = await evaluate(`(async () => {
      try {
        const res = await fetch('./__rls/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        return { status: res.status, ok: res.ok };
      } catch (error) { return { error: String(error) }; }
    })()`);
    check('dev save-back is unavailable on a static host', !saveBack.ok && (saveBack.status === 404 || !!saveBack.error), saveBack);

    const saveStatus = await evaluate(`(async () => {
      const settings = [...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'Settings');
      if (!settings) return { error: 'settings button missing' };
      settings.click();
      const panel = document.getElementById('rls-settings');
      panel.querySelector('[data-save]').click();
      await new Promise(resolve => setTimeout(resolve, 250));
      const text = panel.querySelector('#rls-settings-status').textContent;
      const daemonControls = !!panel.querySelector('#rls-daemon-base-url') && !!panel.querySelector('#rls-daemon-enabled');
      settings.click();
      return { text, daemonControls };
    })()`);
    check('Save to repo degrades gracefully on a static host',
      /unavailable|failed/i.test(saveStatus.text || '') && !/SyntaxError|Unexpected token/i.test(saveStatus.text || ''), saveStatus);
    check('Settings exposes daemon URL and enabled controls', saveStatus.daemonControls, saveStatus);

    const voice = await evaluate(`(() => {
      const toggle = document.getElementById('opencode-voice-toggle');
      const mute = document.getElementById('opencode-voice-mute');
      const status = document.getElementById('opencode-voice-status');
      const state = window.__RLS__.voice();
      const before = status?.textContent;
      window.__RLS__.setGlassesProfile('on');
      const glassesOn = document.documentElement.dataset.glasses === 'on';
      const menusStay = !!document.querySelector('#pane-left') && !!document.querySelector('#pane-center') && !!document.querySelector('#pane-right');
      window.__RLS__.setGlassesProfile('off');
      const glassesOff = document.documentElement.dataset.glasses === 'off';
      return { toggle: !!toggle, mute: !!mute, before, supported: state.supported, provider: state.provider, glassesOn, glassesOff, menusStay };
    })()`);
    check('OpenCode pane exposes mic and mute controls', voice.toggle && voice.mute, voice);
    check('voice state is explicit rather than assumed',
      voice.supported ? /voice (ready|error)/.test(voice.before || '') : /unavailable/.test(voice.before || ''), voice);
    check('glasses profile enlarges without removing menus', voice.glassesOn && voice.glassesOff && voice.menusStay, voice);
    const desktopTabs = await evaluate(`(() => {
      const chat = document.getElementById('opencode-tab-chat');
      const desktop = document.getElementById('opencode-tab-desktop');
      const chatPanel = document.getElementById('opencode-chat-panel');
      const desktopPanel = document.getElementById('opencode-desktop-panel');
      const frame = document.getElementById('opencode-desktop-frame');
      const status = document.getElementById('opencode-desktop-status');
      const capabilities = window.__RLS__.daemon().capabilities;
      return {
        chat: !!chat,
        desktop: !!desktop,
        chatActive: !!chat && chat.className.includes('bg-gh-accent'),
        desktopDisabled: !!desktop && desktop.disabled,
        chatVisible: !!chatPanel && chatPanel.style.display !== 'none',
        desktopVisible: !!desktopPanel && desktopPanel.style.display === 'flex',
        frameSrc: frame?.getAttribute('src') || '',
        status: status?.textContent || '',
        hasCapability: capabilities.includes('opencode-ui'),
      };
    })()`);
    check('OpenCode pane exposes Chat and Desktop tabs', desktopTabs.chat && desktopTabs.desktop, desktopTabs);
    check('Desktop tab is gated on the opencode-ui capability',
      desktopTabs.hasCapability ? !desktopTabs.desktopDisabled : desktopTabs.desktopDisabled, desktopTabs);
    check('Chat stays active when the Desktop proxy is absent',
      desktopTabs.hasCapability ? true : desktopTabs.chatVisible && !desktopTabs.desktopVisible && !desktopTabs.frameSrc, desktopTabs);
    const pickers = await evaluate(`(async () => {
      const ids = ['opencode-sessions-btn', 'opencode-model-btn', 'opencode-agent-btn', 'opencode-variant-btn'];
      const present = ids.every(id => !!document.getElementById(id));
      document.getElementById('opencode-model-btn').click();
      await new Promise(resolve => setTimeout(resolve, 150));
      const panel = document.getElementById('opencode-picker');
      const opened = !!panel && !panel.classList.contains('hidden');
      document.getElementById('opencode-model-btn').click();
      await new Promise(resolve => setTimeout(resolve, 150));
      const closed = !!panel && panel.classList.contains('hidden');
      return { present, opened, closed };
    })()`);
    check('OpenCode pane exposes session/model/agent/variant menus',
      pickers.present && pickers.opened && pickers.closed, pickers);
    const mutedSpeech = await evaluate(`(async () => {
      window.__RLS__.voiceMute(true);
      const muted = await window.__RLS__.voiceSpeak('### Title\\n**bold**\\n\`\`\`go\\nsecret\\n\`\`\`');
      window.__RLS__.voiceMute(false);
      return { muted };
    })()`);
    check('muted voice never speaks', mutedSpeech.muted === 'none', mutedSpeech);

    await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: baseUrl });
    let narrowReady = false;
    for (let i = 0; i < 80; i++) {
      const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
      if (r.result?.result?.value) { narrowReady = true; break; }
      await delay(250);
    }
    check('narrow viewport bootstraps', narrowReady);
    if (narrowReady) {
      const narrow = await evaluate(`(async () => {
        const rect = id => document.getElementById(id)?.getBoundingClientRect();
        const settings = [...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'Settings');
        const before = settings?.getAttribute('aria-expanded');
        settings?.click();
        const opened = settings?.getAttribute('aria-expanded');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const closed = settings?.getAttribute('aria-expanded');
        window.__RLS__.setWorkspace('studio');
        const studio = window.__RLS__.workspace() === 'studio'
          && !document.querySelector('[data-view="studio"]').classList.contains('hidden')
          && !!document.querySelector('#splitter-studio-split')
          && (document.querySelector('#studio-markdown-preview')?.textContent || '').includes('Cluster Architecture Report');
        window.__RLS__.setWorkspace('vm');
        const vm = window.__RLS__.workspace() === 'vm' && !document.querySelector('[data-view="vm"]').classList.contains('hidden');
        window.__RLS__.setWorkspace('cockpit');
        const cockpit = window.__RLS__.workspace() === 'cockpit' && !document.querySelector('[data-view="graph"]').classList.contains('hidden');
        const drawerButton = document.getElementById('btn-terminal-toggle');
        if (drawerButton && drawerButton.getAttribute('aria-pressed') === 'false') {
          drawerButton.click();
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        const graph = rect('pane-graph');
        const terminal = rect('pane-terminal');
        return {
          scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
          graph: { w: Math.round(graph?.width || 0), h: Math.round(graph?.height || 0) },
          terminal: { w: Math.round(terminal?.width || 0), h: Math.round(terminal?.height || 0) },
          hasPopup: settings?.getAttribute('aria-haspopup'), before, opened, closed, studio, vm, cockpit,
        };
      })()`);
      check('narrow viewport has no horizontal overflow', narrow.scrollW <= narrow.clientW, narrow);
      check('narrow viewport keeps graph and terminal visible',
        narrow.graph.w > 0 && narrow.graph.h > 0 && narrow.terminal.w > 0 && narrow.terminal.h > 0, narrow);
      check('settings trigger declares a dialog popup', narrow.hasPopup === 'dialog', narrow);
      check('Escape closes settings and resets aria-expanded',
        narrow.before === 'false' && narrow.opened === 'true' && narrow.closed === 'false', narrow);
      check('studio workspace mounts at narrow width', narrow.studio, narrow);
      check('workspace switching still works at narrow width', narrow.vm && narrow.cockpit, narrow);
    }

    check('no console errors or exceptions', session.errors.length === 0, session.errors.slice(0, 5));

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/opencode/rls-ui-preview.png', Buffer.from(shot.result.data, 'base64'));
    notes.push(`  screenshot /tmp/opencode/rls-ui-preview.png (${fs.statSync('/tmp/opencode/rls-ui-preview.png').size} bytes)`);

    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await send('Page.navigate', { url: baseUrl });
    let reducedReady = false;
    for (let i = 0; i < 80; i++) {
      const r = await send('Runtime.evaluate', { expression: 'window.__RLS_READY__ === true', returnByValue: true });
      if (r.result?.result?.value) { reducedReady = true; break; }
      await delay(250);
    }
    const reducedMotion = reducedReady ? await evaluate(`window.__RLS__.starmap().motion`) : null;
    check('prefers-reduced-motion starts the starmap still', reducedMotion === false, reducedMotion);
    await send('Emulation.setEmulatedMedia', { features: [] });

    if (authMode) await runAuthChecks({ evaluate, send, baseUrl, delay });
    if (collab) await runCollabChecks({ evaluate, send, baseUrl, delay });
    if (daemonMode) await runDaemonChecks({ evaluate, send, baseUrl, delay, errors: session.errors });
    if (desktopMode) await runDesktopChecks({ evaluate, send, baseUrl, delay, errors: session.errors });
  }
} catch (err) {
  failures.push(`FAIL  smoke harness — ${err.stack || err}`);
} finally {
  session?.ws.close();
  chrome.kill('SIGTERM');
  server?.close();
  rfbStub?.close();
}

console.log(notes.join('\n'));
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`smoke: ${notes.filter(n => n.startsWith('  ok')).length} checks passed`);
