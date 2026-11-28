// Headless smoke test of the production build (run `npm run build` first).
// Serves dist/ under a sub-path (like GitHub Pages /<repo>/), loads every page,
// exercises tabs + a canvas poke, and fails on any page error or console error.
// Requires Playwright with Chromium (pre-installed in Claude Code cloud sessions;
// locally: `npx playwright install chromium`).
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const DIST = join(process.cwd(), 'dist');
const BASE = '/plasmid-biomorpher/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!p.startsWith(BASE)) { res.writeHead(404).end(); return; }
  p = normalize(p.slice(BASE.length));
  if (p === '.' || p.endsWith('/')) p = join(p, 'index.html');
  try {
    const body = await readFile(join(DIST, p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const origin = `http://127.0.0.1:${server.address().port}${BASE}`;

const pages = [
  { name: 'v3.7', path: '?debug', invariants: true },
  { name: 'v3.3', path: 'v3.3/' },
];
// Third-party fonts may be unreachable in sandboxes; that is not an app failure.
const ignorable = (t) => /fonts\.(googleapis|gstatic)\.com|AudioContext was not allowed|GPU stall|GL Driver Message/.test(t);

await mkdir('screenshots', { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = false;
for (const { name, path, invariants } of pages) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !ignorable(m.text() + ' ' + (m.location().url ?? ''))) problems.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => { if (!ignorable(r.url())) problems.push(`requestfailed: ${r.url()}`); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(origin + path);
  await page.waitForFunction(() => window.THREE && document.querySelector('canvas'), null, { timeout: 20000 });
  await page.waitForTimeout(2500);
  for (const tab of ['physics', 'fluids', 'textures', 'anatomy']) {
    await page.click(`button[data-tab="${tab}"]`);
    await page.waitForTimeout(300);
  }
  const box = await (await page.$('canvas')).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10); await page.mouse.up();
  await page.waitForTimeout(1500);
  const shot = `screenshots/smoke-${name}.png`;
  await page.screenshot({ path: shot });
  // Check the WebGL canvas actually drew something (not a uniform clear colour).
  // The renderer has no preserveDrawingBuffer, so sample a real screenshot instead.
  const png = (await page.screenshot({ clip: box })).toString('base64');
  const drawn = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const t = document.createElement('canvas'); t.width = 64; t.height = 64;
    const g = t.getContext('2d'); g.drawImage(img, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data; const seen = new Set();
    for (let i = 0; i < d.length; i += 4) seen.add(((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4));
    return seen.size;
  }, png);
  if (drawn < 8) problems.push(`canvas looks blank (${drawn} distinct colours)`);
  if (invariants) problems.push(...(await page.evaluate(checkInvariants)));
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} -> ${shot}`);
  for (const p of problems) console.log('   ' + p);
  failed ||= problems.length > 0;
  await page.close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);

// Geometry / fluid / serialization invariants from docs/REPO_BOOTSTRAP.md Phase 5,
// evaluated in-page through the ?debug hook. Returns a list of failure strings.
async function checkInvariants() {
  const B = window.__biomorph;
  if (!B) return ['debug hook window.__biomorph missing'];
  const fails = [];
  const st = B.state;
  const saved = JSON.parse(JSON.stringify(st));
  const N = B.SEG_V, U = B.SEG_U;
  const mirrorErr = (P) => {
    let m = 0;
    for (let j = 0; j <= U; j++) for (let i = 0; i <= N; i++) {
      const a = (j * (N + 1) + i) * 3, b = (j * (N + 1) + (N - i)) * 3;
      m = Math.max(m, Math.abs(P[a] + P[b]), Math.abs(P[a + 1] - P[b + 1]), Math.abs(P[a + 2] - P[b + 2]));
    }
    return m;
  };
  const signedVolume = () => {
    const idx = B.geometry.index.array, P = B.restPos; let v = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    return v / 6;
  };
  const finite = (arr) => arr.every(Number.isFinite);
  st.anatomy.breastAsymmetry = 0; st.anatomy.chestOffsetX = 0;
  for (const part of ['torso', 'arm', 'leg', 'head', 'glutes']) {
    st.part = part; B.rebuildMorphology(false);
    if (!(signedVolume() > 0)) fails.push(`${part}: inward winding (signed volume <= 0)`);
    if (!finite(B.restPos) || !finite(B.geometry.attributes.normal.array)) fails.push(`${part}: NaN in positions/normals`);
    if (mirrorErr(B.restPos) > 1e-5) fails.push(`${part}: mirror error ${mirrorErr(B.restPos).toExponential(2)}`);
  }
  st.part = 'torso';
  const shapes = ['teardrop', 'round', 'bell', 'eastwest'], pecs = ['athletic', 'broad', 'sculpted', 'lean'];
  for (const g of [0, 0.5, 1]) for (let k = 0; k < 4; k++) {
    st.anatomy.gender = g; st.anatomy.breastShape = shapes[k]; st.anatomy.pecShape = pecs[k];
    B.rebuildMorphology(false);
    const e = mirrorErr(B.restPos);
    if (e > 1e-5) fails.push(`torso gender=${g} ${shapes[k]}/${pecs[k]}: mirror error ${e.toExponential(2)}`);
  }
  Object.assign(st.anatomy, saved.anatomy); B.rebuildMorphology(false);
  for (let k = 0; k < 120; k++) B.stepSoftBodyPhysics(1 / 60);
  if (mirrorErr(B.positions) > 1e-5) fails.push(`idle physics breaks symmetry: ${mirrorErr(B.positions).toExponential(2)}`);
  // Continuous surface sampler: no jump across the v = 0/1 UV seam.
  const T = window.THREE, p0 = new T.Vector3(), p1 = new T.Vector3(), n0 = new T.Vector3(), n1 = new T.Vector3();
  for (let u = 0.05; u < 0.95; u += 0.05) {
    B.sampleSurfaceContinuous(u, 1 - 1e-7, p0, n0); B.sampleSurfaceContinuous(u, 1e-7, p1, n1);
    if (p0.distanceTo(p1) > 1e-4 || n0.distanceTo(n1) > 1e-3) { fails.push(`sampler seam jump at u=${u.toFixed(2)}`); break; }
  }
  // Settings round-trip.
  const before = B.captureSettings();
  st.anatomy.chestVolume = 1.4; st.fluid.adhesion = 0.7; st.skinOptics.sssStrength = 0.3;
  B.applySettings(before);
  if (JSON.stringify(B.captureSettings()) !== JSON.stringify(before)) fails.push('settings JSON round-trip mismatch');
  // Fluids: droplets flow without NaN, and wet trails fully evaporate once flow stops.
  st.fluid.type = 'sweat'; st.fluid.wetness = 0.5; st.fluid.secretionRate = 0.6; B.updateFluidAppearance();
  for (let k = 0; k < 240; k++) { B.stepSoftBodyPhysics(1 / 60); B.updateBioFluids(1 / 60); }
  if (B.droplets.some((d) => !Number.isFinite(d.u) || !Number.isFinite(d.v))) fails.push('NaN droplet state');
  const wetPixels = () => {
    const c = B.fluidTrailCanvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] > 0) n++; return n;
  };
  if (wetPixels() === 0) fails.push('no wet trail painted while fluid flowing');
  // Freeze the flow (no gravity, no momentum) but keep the fluid active so evaporation keeps running.
  st.physics.gravity = 0;
  for (const d of B.droplets) { d.vu = 0; d.vv = 0; }
  for (let k = 0; k < 60 * 20; k++) B.updateBioFluids(1 / 60);
  const left = wetPixels();
  if (left > 0) fails.push(`wet trails never fully evaporate (${left} damp texels after 20 s)`);
  return fails;
}
