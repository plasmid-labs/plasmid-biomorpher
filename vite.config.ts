import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function legacyRedirectsPlugin(): Plugin {
  const redirects = [
    { dir: 'v3.7', target: '../', label: 'BioMorph 3D v3.7 is now the main studio.' },
    { dir: 'v3.7-single', target: '../singles/v3.7-single/', label: 'BioMorph 3D v3.7-single has moved.' },
    { dir: 'v3.3', target: '../singles/v3.3/', label: 'BioMorph 3D v3.3 has moved.' },
  ];

  return {
    name: 'legacy-redirects',
    closeBundle() {
      const distRoot = resolve(__dirname, 'dist');
      for (const { dir, target, label } of redirects) {
        const outDir = resolve(distRoot, dir);
        mkdirSync(outDir, { recursive: true });
        const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>BioMorph 3D — moved</title>
  <meta http-equiv="refresh" content="0; url=${target}" />
</head>
<body style="background:#090d16;color:#e2e8f0;font-family:system-ui,sans-serif">
  <p>${label} <a href="${target}" style="color:#38bdf8">Open it</a>.</p>
</body>
</html>
`;
        writeFileSync(resolve(outDir, 'index.html'), html, 'utf8');
      }
    },
  };
}

// Relative base so the build works on any GitHub Pages path
// (https://<owner>.github.io/<repo>/) without hard-coding the repo name.
export default defineConfig({
  base: './',
  plugins: [legacyRedirectsPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        singles: resolve(__dirname, 'singles/index.html'),
        v37single: resolve(__dirname, 'singles/v3.7-single/index.html'),
        v37handgrab: resolve(__dirname, 'singles/v3.7-hand-grab/index.html'),
        v36handgrab: resolve(__dirname, 'singles/v3.6-hand-grab/index.html'),
        v33: resolve(__dirname, 'singles/v3.3/index.html'),
      },
    },
  },
});
