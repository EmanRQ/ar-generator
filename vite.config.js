import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

const root = path.dirname(fileURLToPath(import.meta.url));
const certPath = path.join(root, '.certs', 'ts.crt');
const keyPath = path.join(root, '.certs', 'ts.key');

// A trusted Let's Encrypt certificate for the Tailscale hostname. Generate /
// renew it with:
//   tailscale cert --cert-file .certs/ts.crt --key-file .certs/ts.key desktop-iaik8jq.tail5da516.ts.net
//
// If it is missing we fall back to a self-signed cert (basicSsl). That is fine
// for WebGL, but Chrome treats a page with a certificate error as insecure —
// `navigator.mediaDevices` is undefined and the AR camera cannot start. So the
// phone link must use the trusted hostname (see README).
const https = fs.existsSync(certPath) && fs.existsSync(keyPath)
  ? { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }
  : undefined;

// Receives tiny diagnostic posts from the client (e.g. why the camera failed)
// and appends them to .diag.log so a phone on the tailnet can be debugged
// without a remote console.
function diagPlugin() {
  const handler = (req, res) => {
    if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20000) req.destroy();
    });
    req.on('end', () => {
      try {
        fs.appendFileSync(path.join(root, '.diag.log'), `${new Date().toISOString()} ${body}\n`);
      } catch { /* logging must never break the page */ }
      res.statusCode = 204;
      res.end();
    });
  };
  return {
    name: 'ar-diag',
    configureServer(server) { server.middlewares.use('/__diag', handler); },
    configurePreviewServer(server) { server.middlewares.use('/__diag', handler); },
  };
}

export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    rollupOptions: {
      input: {
        main: 'index.html',
        viewer: 'viewer.html',
      },
    },
  },
  plugins: [...(https ? [] : [basicSsl()]), diagPlugin()],
  server: {
    port: 5180, strictPort: true, host: true,
    allowedHosts: true,
    ...(https ? { https } : {}),
  },
  preview: {
    port: 5180, strictPort: true, host: true,
    allowedHosts: true,
    ...(https ? { https } : {}),
  },
});
