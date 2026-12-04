import { defineConfig } from 'vite';
// converted game assets live outside the app folder; the multiuser relay (server/mu-server.mjs) answers /mu and /script
export default defineConfig({
  publicDir: '../assets/glb',
  server: { proxy: { '/mu': { target: 'ws://127.0.0.1:5200', ws: true }, '/script': 'http://127.0.0.1:5200' } },
});
