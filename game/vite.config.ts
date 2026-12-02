import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: '/game/',
  publicDir: process.env.THREEBODY_ART_PROFILE === 'development'
    ? resolve(import.meta.dirname, '../assets/generated/development') : 'public',
  build: {
    outDir: '../src/threebody/web/static/game',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        game: resolve(import.meta.dirname, 'index.html'),
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8765',
    },
  },
});
