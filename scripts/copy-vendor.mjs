// Copies pinned runtime libraries from node_modules into public/vendor so the
// prototype pages load them as classic <script> tags (window.THREE / window.Tone)
// with no third-party CDN dependency at runtime.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'vendor');
mkdirSync(out, { recursive: true });

const files = [
  [require.resolve('three/build/three.min.js'), 'three.min.js'],
  [require.resolve('tone/build/Tone.js'), 'Tone.min.js'],
];
for (const [src, name] of files) {
  copyFileSync(src, join(out, name));
  console.log(`vendor: ${name}`);
}
