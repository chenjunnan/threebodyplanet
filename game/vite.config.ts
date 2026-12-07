import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const commit = process.env.THREEBODY_GAME_GIT_COMMIT ??
  (spawnSync('git', ['rev-parse', 'HEAD'], {cwd: import.meta.dirname, encoding: 'utf8'}).stdout?.trim() || 'UNKNOWN');

export default defineConfig({
  base: '/game/',
  define: {__GAME_GIT_COMMIT__: JSON.stringify(commit)},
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
