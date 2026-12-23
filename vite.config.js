import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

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
  // HTTPS is required for camera access on any device served over the LAN.
  // @vitejs/plugin-basic-ssl issues a self-signed cert for localhost; a phone
  // opening this over the LAN will see a name-mismatch warning — tap Advanced
  // → Proceed once per device. See tools/dev-https.mjs in the RIC project for
  // a version that adds a real iPAddress SAN.
  plugins: [basicSsl()],
  server: { port: 5180, strictPort: true, host: true },
  preview: { port: 5180, strictPort: true, host: true },
});
