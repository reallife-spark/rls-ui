import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Dev-only write-back for the Save to repo action. Static builds stay read-only. */
function configWriteback(): Plugin {
  return {
    name: 'rls-config-writeback',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__rls/config', (req, res, next) => {
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body) as { files?: Record<string, string> };
            const root = path.resolve(server.config.root);
            const configDir = path.resolve(root, 'config');
            const allowed = new Set([
              'config/workspaces.json',
              'config/theme.json',
              'config/office.json',
              'config/daemon.json',
              'config/graph.json',
              'config/collaboration.json',
              'config/desktop.json',
              'config/monitor.json',
              'config/preferences.json',
              'config/connections.json',
              'config/local-ai.json',
              'config/snippets/base.css',
            ]);
            for (const [name, content] of Object.entries(payload.files || {})) {
              if (!allowed.has(name)) throw new Error(`refused path: ${name}`);
              const target = path.resolve(root, name);
              if (!target.startsWith(configDir + path.sep)) throw new Error(`outside config dir: ${name}`);
              fs.mkdirSync(path.dirname(target), { recursive: true });
              fs.writeFileSync(target, content);
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch (error) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String(error) }));
          }
        });
      });
    },
  };
}

// The office bridge and Collabora live on loopback services; dev and preview
// serve them under the same ./wopi and ./office paths nginx exposes in production.
const officeProxy = {
  '/wopi': {
    target: 'http://127.0.0.1:8092',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/wopi/, ''),
  },
  '/office': {
    target: 'http://127.0.0.1:9982',
    changeOrigin: true,
    ws: true,
    rewrite: (path: string) => path.replace(/^\/office/, ''),
  },
};

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? 'dev'),
  },
  plugins: [configWriteback()],
  server: { port: 5173, proxy: officeProxy },
  preview: { port: 4173, proxy: officeProxy },
});
