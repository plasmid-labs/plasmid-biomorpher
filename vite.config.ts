import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Relative base so the build works on any GitHub Pages path
// (https://<owner>.github.io/<repo>/) without hard-coding the repo name.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        v37single: resolve(__dirname, 'v3.7-single/index.html'),
        v33: resolve(__dirname, 'v3.3/index.html'),
        v37redirect: resolve(__dirname, 'v3.7/index.html'),
      },
    },
  },
});
