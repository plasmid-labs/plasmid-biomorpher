// Exports a deterministic wet-trail mask sample from the v3.7 studio for external engines:
// docs/export/wetness/wet_trail_mask_256.png (R = wetness 0..1, cylindrical UV space of the
// BioMorph body: u = vertical pole-to-pole, v = around the body, seam at the posterior spine).
// Run after `npm run build`: node scripts/export-wetness.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const DIST = join(process.cwd(), 'dist');
const OUT = join(process.cwd(), 'docs', 'export', 'wetness');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const server = createServer(async (req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p.endsWith('/')) p = join(p, 'index.html');
  try { res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(await readFile(join(DIST, p))); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
// Deterministic: seeded Math.random (mulberry32, same seed as the golden fixtures) and no rAF loop.
await page.addInitScript(() => {
  let a = 0xB10F;
  Math.random = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  window.requestAnimationFrame = () => 0;
});
await page.goto(`http://127.0.0.1:${server.address().port}/?debug`);
await page.waitForFunction(() => window.__biomorph, null, { timeout: 120000 });
const result = await page.evaluate(() => {
  const B = window.__biomorph;
  const st = B.state;
  st.part = 'torso';
  B.rebuildMorphology(false);
  B.settleSoftTissue();
  st.fluid.type = 'sweat'; st.fluid.secretionRate = 0.6; st.fluid.wetness = 0.5;
  B.updateFluidAppearance();
  for (let k = 0; k < 600; k++) { B.stepSoftBodyPhysics(1 / 60); B.updateBioFluids(1 / 60); }
  const c = B.fluidTrailCanvas;
  // Copy R into a grey PNG (R=G=B, A=255) so any tool reads it; the shader samples .r only.
  const src = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
  const og = o.getContext('2d'); const img = og.createImageData(c.width, c.height);
  let painted = 0, sum = 0, max = 0;
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i]; img.data[i] = img.data[i + 1] = img.data[i + 2] = r; img.data[i + 3] = 255;
    if (r > 0) painted++; sum += r; if (r > max) max = r;
  }
  og.putImageData(img, 0, 0);
  return { png: o.toDataURL('image/png').split(',')[1], w: c.width, h: c.height, painted, meanR: sum / (c.width * c.height) / 255, maxR: max / 255 };
});
await browser.close(); server.close();
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, 'wet_trail_mask_256.png'), Buffer.from(result.png, 'base64'));
console.log(JSON.stringify({ w: result.w, h: result.h, paintedTexels: result.painted, meanR: +result.meanR.toFixed(4), maxR: +result.maxR.toFixed(4) }));
