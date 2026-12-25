// Headless smoke test of the production build (run `npm run build` first).
// Serves dist/ under a sub-path (like GitHub Pages /<repo>/), loads every page,
// exercises tabs + a canvas poke, and fails on any page error or console error.
// Pass page names to run only those, e.g. `npm run smoke -- v3.7-hand-grab v3.7-hand-grab-touch`.
// Requires Playwright with Chromium (pre-installed in Claude Code cloud sessions;
// locally: `npx playwright install chromium`).
import { createServer } from 'node:http';
import { readFile, mkdir, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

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

// Simulates a GPU whose driver rejects the multilayer skin program (link failure),
// to prove the stock-material fallback engages and is announced.
function simulateSkinShaderLinkFailure() {
  for (const Ctx of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Ctx) continue;
    const P = Ctx.prototype;
    const sources = new WeakMap();
    const attached = new WeakMap();
    const shaderSource = P.shaderSource;
    P.shaderSource = function (shader, source) { sources.set(shader, source); return shaderSource.call(this, shader, source); };
    const attachShader = P.attachShader;
    P.attachShader = function (program, shader) {
      if (!attached.has(program)) attached.set(program, []);
      attached.get(program).push(shader);
      return attachShader.call(this, program, shader);
    };
    const getProgramParameter = P.getProgramParameter;
    P.getProgramParameter = function (program, pname) {
      const isSkin = (attached.get(program) || []).some((sh) => /uFluidTrailMap/.test(sources.get(sh) || ''));
      if (pname === this.LINK_STATUS && isSkin) return false;
      return getProgramParameter.call(this, program, pname);
    };
  }
}

// Feature-specific in-page checks live in scripts/checks/*.mjs; each default-exports a
// self-contained async function that returns failure strings and runs on the desktop v3.7 page.
const CHECK_DIR = join(process.cwd(), 'scripts', 'checks');
const extraChecks = [];
for (const file of (await readdir(CHECK_DIR).catch(() => [])).filter((f) => f.endsWith('.mjs')).sort()) {
  extraChecks.push((await import(pathToFileURL(join(CHECK_DIR, file)).href)).default);
}

const pages = [
  { name: 'v3.7', path: '?debug', checks: [checkInvariants, checkFullShader, ...extraChecks] },
  { name: 'v3.7-mobile', path: '?debug', device: 'iPhone 13', checks: [checkFullShader] },
  { name: 'v3.7-hand', path: '?debug', interact: studioHandMouse },
  { name: 'v3.7-hand-touch', path: '?debug&tool=hand', device: 'iPhone 13', interact: studioHandTouch },
  { name: 'v3.7-shader-fallback', path: '?debug', initScript: simulateSkinShaderLinkFailure, expectConsole: /THREE\.WebGLProgram: shader error|multilayer skin shader unavailable/, checks: [checkFallbackEngaged] },
  { name: 'v3.3', path: 'singles/v3.3/' },
  { name: 'v3.7-single', path: 'singles/v3.7-single/?debug', checks: [checkFullShader] },
  { name: 'v3.6-hand-grab', path: 'singles/v3.6-hand-grab/?debug', checks: [checkHandGrabInvariants] },
  { name: 'v3.7-hand-grab', path: 'singles/v3.7-hand-grab/?debug&demo=0', interact: grabWithMouse, checks: [checkHandGrabV37] },
  { name: 'v3.7-hand-grab-touch', path: 'singles/v3.7-hand-grab/?debug&demo=0', device: 'iPhone 13', interact: grabWithTouch, checks: [checkHandGrabV37] },
];
const only = process.argv.slice(2);
// Third-party fonts may be unreachable in sandboxes; that is not an app failure.
const ignorable = (t) => /fonts\.(googleapis|gstatic)\.com|AudioContext was not allowed|GPU stall|GL Driver Message/.test(t);

await mkdir('screenshots', { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = false;
for (const { name, path, checks = [], device, initScript, expectConsole, interact } of pages) {
  if (only.length && !only.includes(name)) continue;
  const context = await browser.newContext(device ? devices[device] : { viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  if (initScript) await page.addInitScript(initScript);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() !== 'error' || ignorable(text + ' ' + (m.location().url ?? ''))) return;
    if (expectConsole && expectConsole.test(text)) return;
    problems.push(`console: ${text.slice(0, 300)}`);
  });
  page.on('requestfailed', (r) => { if (!ignorable(r.url())) problems.push(`requestfailed: ${r.url()}`); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(origin + path);
  await page.waitForFunction(() => (window.THREE || !document.getElementById('boot-status')) && document.querySelector('canvas'), null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  // Phones start with the studio drawer closed.
  const drawer = await page.$('.inspector.collapsed');
  if (drawer) await page.click('#btn-toggle-drawer');
  for (const tab of ['physics', 'fluids', 'textures', 'anatomy', 'tab-hand', 'tab-anatomy', 'tab-physics']) {
    if (await page.$(`button[data-tab="${tab}"]`)) {
      await page.click(`button[data-tab="${tab}"]`);
      await page.waitForTimeout(300);
    }
  }
  if (drawer) { await page.click('#btn-toggle-drawer'); await page.waitForTimeout(400); }
  const box = await (await page.$('canvas')).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10); await page.mouse.up();
  await page.waitForTimeout(1500);
  if (interact) problems.push(...(await interact(page, context)));
  const shot = `screenshots/smoke-${name}.png`;
  await page.screenshot({ path: shot, timeout: 60000 });
  // Check the WebGL canvas actually drew something (not a uniform clear colour).
  // The renderer has no preserveDrawingBuffer, so sample a real screenshot instead.
  const png = (await page.screenshot({ clip: box, timeout: 60000 })).toString('base64');
  const drawn = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const t = document.createElement('canvas'); t.width = 64; t.height = 64;
    const g = t.getContext('2d'); g.drawImage(img, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data; const seen = new Set();
    for (let i = 0; i < d.length; i += 4) seen.add(((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4));
    return seen.size;
  }, png);
  if (drawn < 8) problems.push(`canvas looks blank (${drawn} distinct colours)`);
  for (const check of checks) problems.push(...(await page.evaluate(check)));
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} -> ${shot}`);
  for (const p of problems) console.log('   ' + p);
  failed ||= problems.length > 0;
  await context.close();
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
  // Camera travels with the settings.
  const cam = B.orbitState;
  const camBefore = B.captureSettings();
  cam.theta = 0.73; cam.phi = 1.21; cam.radius = 3.1; cam.target.set(0.05, 0.1, -0.02);
  const camSaved = B.captureSettings();
  B.applySettings(camBefore);
  if (Math.abs(cam.theta - camBefore.camera.theta) > 1e-9) fails.push('camera theta not restored from settings');
  B.applySettings(camSaved);
  if (Math.abs(cam.theta - 0.73) > 1e-9 || Math.abs(cam.radius - 3.1) > 1e-9 || Math.abs(cam.target.x - 0.05) > 1e-9) fails.push('camera orbit/target not applied from settings');
  B.applySettings(camBefore);
  // OBJ: Dermis/Areola groups, mtllib, counts, valid indices, metadata round-trip, rest-pose normals.
  st.part = 'torso'; st.anatomy.gender = 0; B.rebuildMorphology(false);
  const parseObj = (text) => ({
    v: (text.match(/^v /gm) || []).length,
    vn: (text.match(/^vn /gm) || []).length,
    o: text.match(/^o .*/gm) || [],
    g: text.match(/^g .*/gm) || [],
    maxIdx: (() => {
      let max = 0;
      for (const m of text.matchAll(/^f (.*)$/gm)) for (const t of m[1].split(' ')) max = Math.max(max, +t.split('/')[0]);
      return max;
    })(),
    meta: (() => { const m = text.match(/^# BIOMORPH_META:(\{.*\})$/m); try { return m && JSON.parse(m[1]); } catch { return null; } })(),
    firstVn: (text.match(/^vn .*/m) || [''])[0],
    vnLines: text.match(/^vn .*/gm) || [],
  });
  const objRest0 = B.buildOBJ({ deformed: false, normals: true, droplets: false, baseName: 't' });
  const o1 = parseObj(objRest0);
  if (!/^mtllib t\.mtl$/m.test(objRest0)) fails.push('OBJ missing mtllib');
  if (!o1.g.includes('g BioMorph_Dermis') || !o1.g.includes('g BioMorph_Areola')) fails.push(`OBJ groups wrong: ${o1.g.join(', ')}`);
  if (o1.v !== o1.vn || o1.v !== (B.SEG_U + 1) * (B.SEG_V + 1)) fails.push(`OBJ body counts v=${o1.v} vn=${o1.vn}`);
  if (o1.maxIdx > o1.v) fails.push('OBJ face index out of range');
  if (!o1.meta || JSON.stringify(o1.meta.anatomy) !== JSON.stringify(st.anatomy)) fails.push('OBJ BIOMORPH_META does not round-trip');
  const mtl = B.buildMTL();
  for (const mat of ['BioMorph_Dermis', 'BioMorph_Areola', 'BioMorph_Fluid', 'BioMorph_FluidTrail']) if (!mtl.includes(`newmtl ${mat}`)) fails.push(`MTL missing ${mat}`);
  // Deform the live mesh, then rest-pose export must keep rest normals while deformed export changes.
  for (let k = 0; k < B.positions.length; k += 3) B.positions[k + 2] += 0.03 * Math.sin(B.positions[k + 1] * 40);
  B.geometry.attributes.position.needsUpdate = true; B.geometry.computeVertexNormals();
  const o2 = parseObj(B.buildOBJ({ deformed: false, normals: true, droplets: false, baseName: 't' }));
  const o3 = parseObj(B.buildOBJ({ deformed: true, normals: true, droplets: false, baseName: 't' }));
  if (o2.vnLines.join() !== o1.vnLines.join()) fails.push('rest-pose OBJ normals follow the live deformation');
  if (o3.vnLines.join() === o1.vnLines.join()) fails.push('deformed OBJ normals ignore the live deformation');
  B.rebuildMorphology(false);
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
  // Fluid export: one merged object with droplet + rivulet groups.
  st.physics.gravity = 1; st.fluid.secretionRate = 0.6;
  for (let k = 0; k < 120; k++) B.updateBioFluids(1 / 60);
  const of = parseObj(B.buildOBJ({ deformed: true, normals: true, droplets: true, baseName: 't' }));
  if (of.o.length !== 2 || of.o[1] !== 'o BioMorph_BioFluid') fails.push(`fluid export objects: ${of.o.length} (${of.o.slice(0, 3).join(', ')})`);
  if (!of.g.includes('g BioMorph_Droplets')) fails.push('fluid export missing droplet group');
  if (of.maxIdx > of.v) fails.push('fluid export face index out of range');
  return fails;
}

// The multilayer skin program is compiled and in use (no fallback), e.g. on phones.
async function checkFullShader() {
  const B = window.__biomorph;
  if (!B) return ['debug hook window.__biomorph missing'];
  const fails = [];
  if (B.skinShaderFallback) fails.push('skin shader fell back to standard material');
  const keys = (B.renderer.info.programs || []).map((p) => p.cacheKey || '');
  if (!keys.some((k) => k.includes('biomorph-multilayer-skin'))) fails.push('multilayer skin program not compiled');
  return fails;
}

// After a simulated link failure the stock material is used, and the user is told.
async function checkFallbackEngaged() {
  const B = window.__biomorph;
  if (!B) return ['debug hook window.__biomorph missing'];
  const fails = [];
  if (!B.skinShaderFallback) fails.push('fallback did not engage after skin shader link failure');
  const badge = document.getElementById('hud-shader-fallback');
  if (!badge || badge.classList.contains('hidden')) fails.push('fallback HUD badge not shown');
  if (B.state.fluid.wetness === 0 && B.skinMaterial.clearcoat !== 0) fails.push(`fallback dry skin clearcoat is ${B.skinMaterial.clearcoat}, expected 0`);
  const keys = (B.renderer.info.programs || []).map((p) => p.cacheKey || '');
  if (!keys.some((k) => k.includes('biomorph-skin-safe'))) fails.push('standard skin program not compiled after fallback');
  return fails;
}

// Hand-grab XPBD & capsule-SDF invariants for singles/v3.6-hand-grab/?debug.
async function checkHandGrabInvariants() {
  const H = window.__biomorphHandGrab;
  if (!H) return ['debug hook window.__biomorphHandGrab missing'];
  const fails = [];
  const finite = (arr) => Boolean(arr) && arr.length > 0 && Array.prototype.every.call(arr, Number.isFinite);

  H.state.autoDemo = false;
  if (H.state.proof) H.state.proof.active = false;

  if (H.version !== 'v3.6-grab') fails.push(`unexpected version: ${H.version}`);
  if (H.renderer?.outputEncoding !== window.THREE?.sRGBEncoding) {
    fails.push(`renderer.outputEncoding is ${H.renderer?.outputEncoding}, expected sRGBEncoding`);
  }

  for (const part of ['torso', 'arm', 'thigh', 'glute', 'organ']) {
    H.state.part = part;
    H.rebuildRestShape(true);
    if (!(H.signedVolume() > 0)) fails.push(`${part}: inward winding (signedVolume <= 0)`);
    const norms = H.normals || H.geometry?.attributes?.normal?.array;
    if (!finite(H.restPos) || !finite(norms) || !finite(H.voronoiArea)) {
      fails.push(`${part}: non-finite restPos/normals/voronoiArea`);
    }
    const U = H.SEG_U, V = H.SEG_V;
    const uvArr = H.geometry?.attributes?.uv?.array;
    const uIsInner = uvArr && uvArr.length >= 4 ? Math.abs(uvArr[2]) > 1e-9 : true;
    let maxSeam = 0;
    for (let iv = 0; iv <= V; iv++) {
      const a = (uIsInner ? iv * (U + 1) : iv) * 3;
      const b = (uIsInner ? iv * (U + 1) + U : U * (V + 1) + iv) * 3;
      maxSeam = Math.max(
        maxSeam,
        Math.abs(H.restPos[a] - H.restPos[b]),
        Math.abs(H.restPos[a + 1] - H.restPos[b + 1]),
        Math.abs(H.restPos[a + 2] - H.restPos[b + 2]),
      );
    }
    if (!(maxSeam <= 1e-6)) fails.push(`${part}: posterior seam mismatch ${maxSeam.toExponential(2)}`);
  }

  // Reset to torso with default calibration preset and run a 45-frame grasp sequence.
  H.state.part = 'torso';
  if (typeof H.applyCalibrationPreset === 'function') H.applyCalibrationPreset('default');
  else if (typeof H.applyCalibration === 'function') H.applyCalibration('default');
  else if (typeof H.setCalibrationPreset === 'function') H.setCalibrationPreset('default');
  H.rebuildRestShape(true);

  H.state.gripClosure = 0.80;
  H.state.approachDepth = 0.098;
  H.state.wristTwistDeg = 0;
  for (let k = 0; k < 45; k++) {
    H.updateHandPose(1 / 60);
    H.stepXPBDPhysics(1 / 60);
  }
  if (!finite(H.pos) || !finite(H.vel) || !finite(H.pressureKPa)) {
    fails.push('NaN in pos/vel/pressureKPa after grasp');
  }
  if (!(H.state.telemetry.activeContacts >= 8)) {
    fails.push(`activeContacts ${H.state.telemetry.activeContacts} < 8`);
  }
  if (!(H.state.telemetry.peakKPa >= 8.0)) {
    fails.push(`peakKPa ${H.state.telemetry.peakKPa} < 8.0`);
  }

  // Stationary settling with wristTwistDeg = 0 must not exhibit false residual torque.
  H.state.gripClosure = 0.70;
  H.state.wristTwistDeg = 0;
  for (let k = 0; k < 20; k++) {
    H.updateHandPose(1 / 60);
    H.stepXPBDPhysics(1 / 60);
  }
  if (!(H.state.telemetry.torqueNCm < 0.25)) {
    fails.push(`residual torqueNCm ${H.state.telemetry.torqueNCm} >= 0.25 with wristTwistDeg=0`);
  }

  // Substep invariance: peakKPa(12) / peakKPa(4) must stay within [0.75, 1.35].
  const savedSubsteps = H.state.substeps;
  const runSubsteps = (substeps) => {
    H.rebuildRestShape(true);
    H.state.substeps = substeps;
    H.state.gripClosure = 0.80;
    H.state.approachDepth = 0.098;
    H.state.wristTwistDeg = 0;
    for (let k = 0; k < 45; k++) {
      H.updateHandPose(1 / 60);
      H.stepXPBDPhysics(1 / 60);
    }
    return H.state.telemetry.peakKPa;
  };
  const peak4 = runSubsteps(4);
  const peak12 = runSubsteps(12);
  H.state.substeps = savedSubsteps;
  const ratio = peak4 > 0 ? peak12 / peak4 : NaN;
  if (!(ratio >= 0.75 && ratio <= 1.35)) {
    fails.push(`substep invariance failed: peakKPa(12)=${peak12}, peakKPa(4)=${peak4}, ratio=${ratio}`);
  }

  // Full 3-stage Stability Proof passes cleanly without NaNs.
  if (typeof H.startStabilityProof !== 'function' || typeof H.updateStabilityProof !== 'function') {
    fails.push('H.startStabilityProof or H.updateStabilityProof missing');
  } else {
    H.startStabilityProof();
    for (let k = 0; k < 455; k++) {
      H.updateStabilityProof(1 / 60);
      H.updateHandPose(1 / 60);
      H.stepXPBDPhysics(1 / 60);
    }
    if (!finite(H.pos) || !finite(H.vel) || !finite(H.pressureKPa)) {
      fails.push('NaN during startStabilityProof');
    }
    if (!H.state.proof.passed) {
      fails.push(`Stability proof did not pass (${H.state.proof.stageLabel})`);
    }
  }

  return fails;
}

// ---- Hand tool of the main studio: real mouse / multi-touch input ----------------------------------------------
function studioProbe(page) { return page.evaluate(() => {
  const H = window.__biomorph, s = H.hand.solver, box = H.renderer.domElement.getBoundingClientRect();
  const panel = document.getElementById('hud-toolbar').getBoundingClientRect(), view = document.getElementById('viewport-container').getBoundingClientRect();
  const tools = document.querySelector('[data-tool="hand"]').parentElement.getBoundingClientRect();
  return {
    x: box.left + box.width / 2, y: box.top + box.height * 0.45, tool: H.state.tool, part: H.state.part,
    contacts: s.stats.contacts, pen: s.measurePenetrationMM(), theta: H.orbitState.theta, radius: H.orbitState.radius, ...H.hand.settings,
    fits: panel.left >= view.left && panel.right <= view.right + 0.5 && panel.top >= view.top && tools.left >= view.left && tools.right <= view.right + 0.5,
  };
}); }
async function waitStudioHand(page, touching, fails, what) {
  const ok = await page.waitForFunction((t) => (window.__biomorph.hand.solver.stats.contacts > 0) === t, touching, { timeout: 30000 }).then(() => true, () => false);
  if (!ok) fails.push(what);
}

async function studioHandMouse(page) {
  const fails = [];
  await page.click('[data-tool="hand"]');
  const at = await studioProbe(page);
  if (at.tool !== 'hand' || at.part !== 'arm') fails.push(`Hand on the torso should show the arm, got ${at.tool} / ${at.part}`);
  if (!at.fits) fails.push('hand controls leave the viewport');
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await waitStudioHand(page, true, fails, 'mouse drag did not grab the arm');
  await page.mouse.move(at.x + 25, at.y - 20, { steps: 5 });
  await page.mouse.wheel(0, -120);
  await page.keyboard.press('KeyE');
  const held = await studioProbe(page);
  if (!(held.grip > at.grip)) fails.push('wheel did not squeeze while grabbing');
  if (!(held.twistDeg > at.twistDeg)) fails.push('E did not twist');
  if (held.radius !== at.radius || held.theta !== at.theta) fails.push('the camera moved while grabbing');
  if (held.pen > 0.05) fails.push(`penetration ${held.pen.toFixed(2)} mm`);
  await page.mouse.up();
  await waitStudioHand(page, false, fails, 'the hand did not let go');
  await page.click('#btn-hand-hold');
  await waitStudioHand(page, true, fails, 'Hold did not grab');
  await page.click('button[data-part="torso"]');
  if ((await studioProbe(page)).tool !== 'grab') fails.push('leaving the limbs did not switch the tool back to Grab');
  if (await page.isVisible('#hand-panel')) fails.push('hand controls stayed visible');
  return fails;
}

async function studioHandTouch(page, context) {
  const fails = [];
  const cdp = await context.newCDPSession(page);
  const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const at = await studioProbe(page), a = [at.x, at.y];
  if (at.tool !== 'hand') fails.push('?tool=hand did not select the hand');
  if (!at.fits) fails.push('hand controls leave the viewport');
  await touch('touchStart', a);
  await waitStudioHand(page, true, fails, 'touch did not grab the arm');
  await touch('touchStart', a, [at.x + 110, at.y]);
  for (let k = 1; k <= 5; k++) await touch('touchMove', a, [at.x + 110 - k * 10, at.y + k * 6]);
  const held = await studioProbe(page);
  if (!(held.grip > at.grip + 0.1)) fails.push('pinch did not squeeze');
  if (!(Math.abs(held.twistDeg) > 5)) fails.push('two-finger rotation did not twist');
  if (held.radius !== at.radius) fails.push('the camera zoomed during a squeeze');
  if (held.pen > 0.05) fails.push(`penetration ${held.pen.toFixed(2)} mm`);
  await touch('touchEnd');
  await waitStudioHand(page, false, fails, 'lifting the fingers did not release');
  return fails;
}

// ---- singles/v3.7-hand-grab: real mouse / multi-touch input, not synthetic state changes -----------------------
function grabProbe(page) { return page.evaluate(() => {
  const H = window.__biomorphHandGrab;
  const p = H.ctrl.wantPoint.clone().project(H.camera), s = H.solver.stats;
  return {
    x: ((p.x + 1) / 2) * innerWidth, y: ((1 - p.y) / 2) * innerHeight,
    phase: H.ctrl.phase, contacts: s.contacts, pen: H.solver.measurePenetrationMM(), grip: H.state.gripClosure,
    twist: H.state.wristTwistDeg, theta: H.orbit.targetTheta,
  };
}); }
async function waitGrab(page, wanted, fails, what) {
  const ok = await page.waitForFunction((touching) => {
    const H = window.__biomorphHandGrab;
    return touching ? H.solver.stats.contacts > 0 && H.ctrl.engage === 1 : H.solver.stats.contacts === 0;
  }, wanted, { timeout: 30000 }).then(() => true, () => false);
  if (!ok) fails.push(what);
}
async function layoutProblems(page, label) {
  return (await page.evaluate(() => {
    const box = (id) => ({ id, r: document.querySelector(id).getBoundingClientRect() });
    const boxes = ['.brand-bar', '#telemetry-card', '#btn-toggle-drawer', '.bottom-dock'].map(box), out = [];
    for (const { id, r } of boxes) if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(`${id} leaves the screen`);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].r, b = boxes[j].r;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${boxes[i].id} overlaps ${boxes[j].id}`);
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
    const small = [...document.querySelectorAll('.tool-btn')].filter((b) => matchMedia('(pointer: coarse)').matches && (b.offsetHeight < 40 || b.offsetWidth < 38));
    if (small.length) out.push(`${small.length} dock buttons are too small to touch`);
    return out;
  })).map((p) => `layout ${label}: ${p}`);
}

async function grabWithMouse(page) {
  const fails = [];
  for (const [width, height] of [[1024, 700], [1920, 1080], [1400, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400); // CSS transitions
    fails.push(...(await layoutProblems(page, `${width}x${height}`)));
  }
  await page.keyboard.press('Escape');
  const at = await grabProbe(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await waitGrab(page, true, fails, 'mouse drag did not grab the body');
  await page.mouse.move(at.x + 30, at.y - 25, { steps: 6 });
  const before = await grabProbe(page);
  await page.mouse.wheel(0, -120);
  await page.keyboard.press('KeyE');
  const held = await grabProbe(page);
  if (!(held.grip > before.grip)) fails.push('wheel did not squeeze while grabbing');
  if (!(held.twist > before.twist)) fails.push('E did not twist the wrist');
  if (held.pen > 0.05) fails.push(`penetration ${held.pen.toFixed(2)} mm while dragging`);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await waitGrab(page, false, fails, 'the hand did not let go');
  await page.mouse.move(at.x, at.y + 5);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(at.x + 80, at.y + 5, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  const orbited = await grabProbe(page);
  if (orbited.phase !== 'free' || orbited.theta === held.theta) fails.push('right-drag did not orbit');
  return fails;
}

async function grabWithTouch(page, context) {
  const fails = await layoutProblems(page, 'portrait');
  const cdp = await context.newCDPSession(page);
  const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await page.keyboard.press('Escape');
  await waitGrab(page, false, fails, 'the hand did not start free');
  const at = await grabProbe(page), a = [at.x, at.y];
  await touch('touchStart', a);
  await waitGrab(page, true, fails, 'one-finger touch did not grab the body');
  await touch('touchStart', a, [at.x, at.y + 170]);
  for (let k = 1; k <= 5; k++) await touch('touchMove', a, [at.x + k * 10, at.y + 170 - k * 14]);
  const held = await grabProbe(page);
  if (!(held.grip > at.grip + 0.1)) fails.push('pinch did not squeeze');
  if (!(Math.abs(held.twist) > 5)) fails.push('two-finger rotation did not twist');
  if (held.theta !== at.theta) fails.push('the camera moved during a two-finger squeeze');
  if (held.pen > 0.05) fails.push(`penetration ${held.pen.toFixed(2)} mm while squeezing`);
  await touch('touchEnd');
  await waitGrab(page, false, fails, 'lifting the fingers did not release');
  await page.tap('#btn-hold');
  await waitGrab(page, true, fails, 'Hold did not keep the grip');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(500); // CSS transitions
  fails.push(...(await layoutProblems(page, 'landscape')));
  await page.setViewportSize({ width: 390, height: 664 });
  return fails;
}

async function checkHandGrabV37() {
  const H = window.__biomorphHandGrab;
  if (!H) return ['debug hook window.__biomorphHandGrab missing'];
  const fails = [];
  if (H.version !== 'v3.7-grab') fails.push(`unexpected version: ${H.version}`);
  if (H.renderer.outputEncoding !== window.THREE.sRGBEncoding) fails.push('outputEncoding is not sRGB');
  if (H.skinMaterial.clearcoat !== 0) fails.push('dry skin clearcoat is not 0');
  if ((H.renderer.info.programs || []).some((p) => (p.cacheKey || '').includes('skin-safe'))) fails.push('skin shader fell back');
  H.setAutoDemo(false);
  for (const part of ['torso', 'arm', 'thigh', 'glute', 'organ']) {
    H.state.part = part;
    H.rebuildRestShape(true);
    if (!(H.signedVolume(H.softBody.restPos) > 0)) fails.push(`${part}: inward winding`);
    H.setHold(true);
    let worst = 0;
    for (let k = 0; k < 40; k++) { H.stepFrame(1 / 60); worst = Math.max(worst, H.solver.measurePenetrationMM()); }
    if (!H.solver.stats.contacts) fails.push(`${part}: hold made no contact`);
    if (worst > 0.05) fails.push(`${part}: penetration ${worst.toFixed(2)} mm`);
    H.setHold(false);
  }
  return fails;
}
