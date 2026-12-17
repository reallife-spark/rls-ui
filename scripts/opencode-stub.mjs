// Minimal loopback OpenCode API stub for the gated F06 smoke. No model/provider
// is involved: it emits a recorded SSE sequence so the browser path is tested.
import http from 'node:http';

const port = Number(process.env.RLS_OPENCODE_STUB_PORT || 4096);
const clients = new Set();
const pending = [];
const sessionLocations = [];

function send(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function broadcast(event) {
  const payload = JSON.stringify(event);
  if (clients.size === 0) {
    pending.push(payload);
    return;
  }
  clients.forEach(client => client.write(`data: ${payload}\n\n`));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/api/event') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    send(res, { type: 'server.connected', data: {} });
    pending.splice(0).forEach(payload => res.write(`data: ${payload}\n\n`));
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/_stub/session-locations') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(sessionLocations));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/session') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const directory = JSON.parse(body).location?.directory || '';
        sessionLocations.push(directory);
      } catch { /* invalid stub request */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { id: 'rls-smoke-session', location: { directory: '/tmp' } } }));
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/session/rls-smoke-session/prompt') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: { id: 'prompt-1' } }));
    setTimeout(() => {
      broadcast({ type: 'session.text.started', data: { sessionID: 'rls-smoke-session', assistantMessageID: 'm-1', ordinal: 0 } });
      broadcast({ type: 'session.text.delta', data: { sessionID: 'rls-smoke-session', assistantMessageID: 'm-1', ordinal: 2, delta: 'reply' } });
      broadcast({ type: 'session.text.delta', data: { sessionID: 'rls-smoke-session', assistantMessageID: 'm-1', ordinal: 0, delta: 'OpenCode ' } });
      broadcast({ type: 'session.text.delta', data: { sessionID: 'rls-smoke-session', assistantMessageID: 'm-1', ordinal: 1, delta: 'live ' } });
      // Leave the delta-assembled text visible long enough for the smoke to
      // prove assembly, then send a distinct final part from the real v2 schema.
      setTimeout(() => {
        broadcast({ type: 'session.text.ended', data: { sessionID: 'rls-smoke-session', assistantMessageID: 'm-1', ordinal: 2, text: 'reply · complete' } });
        broadcast({ type: 'session.text.started', data: { sessionID: 'other-session', assistantMessageID: 'm-foreign', ordinal: 0 } });
        broadcast({ type: 'session.text.delta', data: { sessionID: 'other-session', assistantMessageID: 'm-foreign', ordinal: 0, delta: 'FOREIGN LEAK' } });
        broadcast({ type: 'permission.asked', data: { id: 'p-foreign', sessionID: 'other-session', action: 'foreign action', resources: [] } });
        broadcast({ type: 'permission.asked', data: { id: 'p-1', sessionID: 'rls-smoke-session', action: 'write file', resources: ['docs/index.md'] } });
        broadcast({ type: 'filesystem.changed', data: { file: 'docs/index.md', event: 'change' } });
      }, 500);
    }, 50);
    return;
  }

  const reply = url.pathname.match(/^\/api\/session\/[^/]+\/permission\/([^/]+)\/reply$/);
  if (req.method === 'POST' && reply) {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let decision = '';
      try { decision = JSON.parse(body).decision || ''; } catch { /* invalid stub request */ }
      broadcast({ type: 'permission.replied', data: { sessionID: 'rls-smoke-session', requestID: reply[1], reply: decision } });
      res.writeHead(204);
      res.end();
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'stub: unknown path ' + url.pathname }));
});

server.listen(port, '127.0.0.1', () => console.log(`opencode stub on http://127.0.0.1:${port}`));
