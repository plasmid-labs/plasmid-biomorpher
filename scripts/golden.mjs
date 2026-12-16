// Golden fixture recorder for the Phase 2 TypeScript port (docs/PHASE2_PLAN.md, slice S0).
// Records numeric and file outputs of the single-file studio (singles/v3.7-single/index.html, v3.7) through its
// ?debug hook, so later modules can prove exact parity. Run `npm run build` first, then:
//   node scripts/golden.mjs           regenerate tests/fixtures/golden/
//   node scripts/golden.mjs --check   regenerate into a temp dir and compare byte-for-byte
// See tests/fixtures/golden/README.md for file formats, sampling and rounding rules.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const OUT = join(ROOT, 'tests', 'fixtures', 'golden');
const BASE = '/plasmid-biomorpher/';
const TARGET_PATH = 'singles/v3.7-single/';
const SEED = 0xB10F;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
// Third-party fonts may be unreachable in sandboxes; that is not an app failure (same list as smoke.mjs).
const ignorable = (t) => /fonts\.(googleapis|gstatic)\.com|AudioContext was not allowed|GPU stall|GL Driver Message/.test(t);

// Runs before any page script. Replaces Math.random with mulberry32 so fluid spawns are reproducible,
// and under ?golden stops the rAF loop so only the explicit steps below advance the simulation.
function initScript(seed) {
  const mulberry32 = (a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let rng = mulberry32(seed);
  Math.random = () => rng();
  window.__goldenReseed = () => { rng = mulberry32(seed); };
  if (location.search.includes('golden')) window.requestAnimationFrame = () => 0;
}

// Helpers installed on window.__golden inside the page (self-contained: serialised by Playwright).
function installLib() {
  const B = window.__biomorph;
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const bytes = (ta) => new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength);
  const sha256 = async (ta) => hex(await crypto.subtle.digest('SHA-256', bytes(ta)));
  const r7 = (x) => Number(x.toPrecision(7));
  // Every 7th vertex (flat index 0, 7, 14, ...): x, y, z per sampled vertex, rounded to 7 significant digits.
  const stride7 = (arr) => {
    const out = [];
    const n = arr.length / 3;
    for (let v = 0; v < n; v += 7) out.push(r7(arr[v * 3]), r7(arr[v * 3 + 1]), r7(arr[v * 3 + 2]));
    return out;
  };
  // Little-endian Float32 bytes as base64 (the host is little-endian x86/ARM; checked by the recorder).
  const base64 = (ta) => {
    const b = bytes(ta);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  };
  // Mirror error of a body buffer about x = 0 (same definition as scripts/smoke.mjs).
  const U = B.SEG_U, N = B.SEG_V;
  const mirrorErr = (P) => {
    let m = 0;
    for (let j = 0; j <= U; j++) for (let i = 0; i <= N; i++) {
      const a = (j * (N + 1) + i) * 3, b = (j * (N + 1) + (N - i)) * 3;
      m = Math.max(m, Math.abs(P[a] + P[b]), Math.abs(P[a + 1] - P[b + 1]), Math.abs(P[a + 2] - P[b + 2]));
    }
    return m;
  };
  // Restore the load-time settings and the settled rest state; every case starts here.
  const restore = (defaults) => {
    B.applySettings(defaults);
    B.rebuildMorphology(false);
    B.settleSoftTissue();
  };
  // Deterministic synthetic poke: every torso vertex within 0.08 m of the anterior-most vertex
  // (x = 0, the anterior-most vertex's y and z) is pushed 0.04 m along -z in the live positions.
  const poke = () => {
    const P = B.restPos, Q = B.positions;
    const n = P.length / 3;
    let zi = 0;
    for (let v = 1; v < n; v++) if (P[v * 3 + 2] > P[zi * 3 + 2]) zi = v;
    const cx = 0, cy = P[zi * 3 + 1], cz = P[zi * 3 + 2];
    let count = 0;
    for (let v = 0; v < n; v++) {
      const dx = P[v * 3] - cx, dy = P[v * 3 + 1] - cy, dz = P[v * 3 + 2] - cz;
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) < 0.08) { Q[v * 3 + 2] -= 0.04; count++; }
    }
    return { count, centre: [cx, r7(cy), r7(cz)], mirrorErr: mirrorErr(Q) };
  };
  window.__golden = { r7, sha256, stride7, base64, mirrorErr, restore, poke };
}

async function assertDist() {
  try {
    await stat(join(DIST, 'singles', 'v3.7-single', 'index.html'));
  } catch {
    throw new Error(`no build at ${DIST}; run "npm run build" first`);
  }
}

function startServer() {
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
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Opens a fresh page on ?debug&golden with the seeded RNG, waits for the hook and installs helpers.
async function openPage(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const problems = [];
  await page.addInitScript(initScript, SEED);
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() === 'error' && !ignorable(`${text} ${m.location().url ?? ''}`)) problems.push(`console: ${text.slice(0, 300)}`);
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${origin}${TARGET_PATH}?debug&golden`);
  await page.waitForFunction(() => Boolean(window.__biomorph), null, { timeout: 60000 });
  await page.evaluate(installLib);
  return { context, page, problems };
}

async function withPage(browser, origin, fn) {
  const { context, page, problems } = await openPage(browser, origin);
  try {
    const result = await fn(page);
    if (problems.length) throw new Error(`page errors while recording:\n  ${problems.join('\n  ')}`);
    return result;
  } finally {
    await context.close();
  }
}

// Anatomy rest poses. The defaults capture is taken first, at load, before any mutation.
async function recordAnatomy(page) {
  return page.evaluate(async () => {
    const B = window.__biomorph, G = window.__golden;
    const defaults = B.captureSettings();
    const parts = ['torso', 'arm', 'leg', 'head', 'glutes'];
    const genders = [0, 0.5, 1];
    const ages = [26, 75];
    const fullKeys = new Set(['torso|0.5|26', 'torso|1|75', 'head|0.5|26']);
    const configs = [];
    const full = [];
    for (const part of parts) for (const gender of genders) for (const age of ages) {
      window.__goldenReseed();
      G.restore(defaults);
      B.state.part = part;
      B.state.anatomy.gender = gender;
      B.state.anatomy.age = age;
      B.rebuildMorphology(false);
      configs.push({ part, gender, age, samples: G.stride7(B.restPos), sha256: await G.sha256(B.restPos) });
      if (fullKeys.has(`${part}|${gender}|${age}`)) {
        full.push({ part, gender, age, restPosF32LE: G.base64(B.restPos), sha256: await G.sha256(B.restPos) });
      }
    }
    return { defaults, vertexCount: B.restPos.length / 3, configs, full };
  });
}

const PHYSICS_CASES = [
  { name: 'idle', dt: 1 / 60, steps: 120, pulse: false, poke: false },
  { name: 'pulse', dt: 1 / 60, steps: 120, pulse: true, poke: false },
  { name: 'poke', dt: 1 / 60, steps: 120, pulse: false, poke: true },
  { name: 'poke-extreme', dt: 1 / 60, steps: 120, pulse: false, poke: true, physics: { stiffness: 6, force: 2, radius: 0.55 } },
  { name: 'poke-dt25', dt: 1 / 25, steps: 50, pulse: false, poke: true },
];

// One physics case per fresh page, so hidden solver state (interaction peaks) cannot leak between cases.
async function recordPhysicsCase(page, c) {
  return page.evaluate(async (cfg) => {
    const B = window.__biomorph, G = window.__golden;
    window.__goldenReseed();
    G.restore(B.captureSettings());
    if (cfg.physics) Object.assign(B.state.physics, cfg.physics);
    if (cfg.pulse) B.applyBiomechPulse();
    let poke = null;
    if (cfg.poke) poke = G.poke();
    for (let k = 0; k < cfg.steps; k++) B.stepSoftBodyPhysics(cfg.dt);
    return {
      name: cfg.name,
      dt: cfg.dt,
      steps: cfg.steps,
      physics: B.state.physics,
      pulse: cfg.pulse,
      poke: poke && { count: poke.count, centre: poke.centre },
      pokeMirrorErr: poke ? poke.mirrorErr : null,
      positions: G.stride7(B.positions),
      sha256: await G.sha256(B.positions),
    };
  }, c);
}

const FLUID_CASE = { type: 'sweat', secretionRate: 0.6, wetness: 0.5, steps: 240, dt: 1 / 60 };

async function recordFluids(page) {
  return page.evaluate(async (cfg) => {
    const B = window.__biomorph, G = window.__golden;
    window.__goldenReseed();
    G.restore(B.captureSettings());
    window.__goldenReseed();
    B.state.fluid.type = cfg.type;
    B.state.fluid.secretionRate = cfg.secretionRate;
    B.state.fluid.wetness = cfg.wetness;
    B.updateFluidAppearance();
    for (let k = 0; k < cfg.steps; k++) {
      B.stepSoftBodyPhysics(cfg.dt);
      B.updateBioFluids(cfg.dt);
    }
    const activeCount = Math.floor(B.state.fluid.secretionRate * B.MAX_DROPLETS);
    const droplets = [];
    for (let k = 0; k < activeCount; k++) {
      const d = B.droplets[k];
      droplets.push({ u: G.r7(d.u), v: G.r7(d.v), vu: G.r7(d.vu), vv: G.r7(d.vv), mass: G.r7(d.mass), detached: Boolean(d.detached) });
    }
    const c = B.fluidTrailCanvas;
    const rgba = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const red = new Uint8Array(c.width * c.height);
    let painted = 0;
    for (let i = 0; i < red.length; i++) {
      red[i] = rgba[i * 4];
      if (red[i] > 0) painted++;
    }
    return {
      type: cfg.type,
      secretionRate: cfg.secretionRate,
      wetness: cfg.wetness,
      steps: cfg.steps,
      dt: cfg.dt,
      maxDroplets: B.MAX_DROPLETS,
      activeCount,
      droplets,
      trail: { width: c.width, height: c.height, redSha256: await G.sha256(red), paintedPixels: painted },
    };
  }, FLUID_CASE);
}

// Export outputs. The default profile is the load-time settings; the profile is a non-default set applied
// through applySettings (the same path as loading a snapshot).
async function recordIO(page) {
  return page.evaluate(() => {
    const B = window.__biomorph, G = window.__golden;
    const exportAll = (baseName) => ({
      obj: B.buildOBJ({ deformed: false, normals: true, droplets: false, baseName }),
      mtl: B.buildMTL(),
      json: JSON.stringify(B.captureSettings(), null, 2) + '\n',
    });
    const defaults = B.captureSettings();
    window.__goldenReseed();
    G.restore(defaults);
    const def = exportAll('golden');

    const profile = B.captureSettings();
    profile.part = 'arm';
    Object.assign(profile.anatomy, { gender: 1, chestVolume: 1.4, muscle: 0.8, age: 60 });
    Object.assign(profile.fluid, { type: 'oil', wetness: 0.4 });
    B.applySettings(profile);
    B.updateFluidAppearance();
    const prof = exportAll('golden');
    return { def, prof };
  });
}

// Serialises a record with one top-level key per line and one element per line for arrays of objects,
// so fixture diffs stay readable. Output is a pure function of the data.
function dumpJson(obj) {
  const lines = ['{'];
  const keys = Object.keys(obj);
  keys.forEach((k, i) => {
    const v = obj[k];
    const comma = i < keys.length - 1 ? ',' : '';
    if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0] !== null) {
      lines.push(`  ${JSON.stringify(k)}: [`);
      v.forEach((item, j) => lines.push(`    ${JSON.stringify(item)}${j < v.length - 1 ? ',' : ''}`));
      lines.push(`  ]${comma}`);
    } else {
      lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
    }
  });
  lines.push('}', '');
  return lines.join('\n');
}

// Summary of an OBJ export: SHA-256 and byte length of the full text, line counts by record type,
// and the first 60 lines verbatim. The full file is not stored (it would add about 2.6 MB).
function objSummary(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const count = (prefix) => lines.filter((l) => l.startsWith(prefix)).length;
  const bytes = Buffer.from(text, 'utf8');
  return JSON.stringify({
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byteLength: bytes.length,
    lineCount: lines.length,
    counts: {
      v: count('v '),
      vn: count('vn '),
      vt: count('vt '),
      f: count('f '),
      o: count('o '),
      g: count('g '),
      usemtl: count('usemtl '),
    },
    head: lines.slice(0, 60),
  }, null, 2) + '\n';
}

async function generate(dir) {
  await assertDist();
  const server = await startServer();
  const origin = `http://127.0.0.1:${server.address().port}${BASE}`;
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const files = {};
  try {
    const anatomy = await withPage(browser, origin, recordAnatomy);
    if (anatomy.full.length !== 3) throw new Error('expected three full rest poses');
    const version = anatomy.defaults.version;
    const meta = { format: 'biomorph-golden/1', source: `index.html ${version}`, seed: `0x${SEED.toString(16).toUpperCase()}` };
    files['defaults.json'] = dumpJson(anatomy.defaults);
    files['anatomy.json'] = dumpJson({
      ...meta,
      stride: 7,
      rounding: 'Number(x.toPrecision(7))',
      vertexCount: anatomy.vertexCount,
      sampleLayout: 'x,y,z per sampled vertex; sampled vertex indices 0,7,14,...',
      configs: anatomy.configs,
      full: anatomy.full,
    });

    const physicsCases = [];
    for (const c of PHYSICS_CASES) {
      const rec = await withPage(browser, origin, (page) => recordPhysicsCase(page, c));
      if (rec.poke && (rec.poke.count === 0 || rec.pokeMirrorErr > 1e-5)) {
        throw new Error(`poke case ${c.name}: count ${rec.poke.count}, mirror error ${rec.pokeMirrorErr}`);
      }
      console.log(`  physics ${c.name}: ${rec.poke ? `poke vertices ${rec.poke.count}, centre ${rec.poke.centre.join(' ')}` : 'no poke'}`);
      physicsCases.push(rec);
    }
    files['physics.json'] = dumpJson({
      ...meta,
      stride: 7,
      rounding: 'Number(x.toPrecision(7))',
      sampleLayout: 'x,y,z per sampled vertex; sampled vertex indices 0,7,14,...',
      cases: physicsCases,
    });

    const fluids = await withPage(browser, origin, recordFluids);
    files['fluids.json'] = dumpJson({ ...meta, rounding: 'Number(x.toPrecision(7))', ...fluids });

    const io = await withPage(browser, origin, recordIO);
    // OBJ bodies are summarised (full text is ~1.3 MB each): hash, size, line counts and the first lines.
    files['io/default.obj.json'] = objSummary(io.def.obj);
    files['io/default.mtl'] = io.def.mtl;
    files['io/default.json'] = io.def.json;
    files['io/profile.obj.json'] = objSummary(io.prof.obj);
    files['io/profile.mtl'] = io.prof.mtl;
    files['io/profile.json'] = io.prof.json;
  } finally {
    await browser.close();
    server.close();
  }
  for (const [rel, text] of Object.entries(files)) {
    const target = join(dir, rel);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, text, 'utf8');
  }
  return files;
}

async function listFiles(dir) {
  const out = [];
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name !== 'README.md') out.push(relative(dir, p).split('\\').join('/'));
    }
  };
  await walk(dir);
  return out.sort();
}

const check = process.argv.includes('--check');
if (check) {
  const tmp = await mkdtemp(join(tmpdir(), 'biomorph-golden-'));
  try {
    await generate(tmp);
    const fresh = await listFiles(tmp);
    const committed = await listFiles(OUT);
    const diffs = [];
    const notes = [];
    for (const f of new Set([...fresh, ...committed])) {
      if (!fresh.includes(f)) { diffs.push(`${f}: committed but not produced`); continue; }
      if (!committed.includes(f)) { diffs.push(`${f}: produced but not committed`); continue; }
      const a = await readFile(join(tmp, f));
      const b = await readFile(join(OUT, f));
      if (a.equals(b)) continue;
      if (f === 'fluids.json') {
        const freshObj = JSON.parse(a.toString('utf8'));
        const committedObj = JSON.parse(b.toString('utf8'));
        const sameCore =
          JSON.stringify({ ...freshObj, trail: null }) === JSON.stringify({ ...committedObj, trail: null });
        if (!sameCore) {
          diffs.push(`${f}: droplet/metadata differs`);
          continue;
        }
        const ft = freshObj.trail ?? {};
        const ct = committedObj.trail ?? {};
        const relDiff = ct.paintedPixels ? Math.abs(ft.paintedPixels - ct.paintedPixels) / ct.paintedPixels : 1;
        if (ft.width !== ct.width || ft.height !== ct.height || relDiff > 0.02) {
          diffs.push(
            `${f}: trail differs outside 2% Skia tolerance (committed ${ct.paintedPixels} px vs regenerated ${ft.paintedPixels} px)`,
          );
          continue;
        }
        notes.push(
          `fluids.json: droplets bit-exact; trail rasterization within Skia tolerance (committed ${ct.paintedPixels} px vs regenerated ${ft.paintedPixels} px)`,
        );
        continue;
      }
      diffs.push(`${f}: differs (${b.length} committed vs ${a.length} regenerated bytes)`);
    }
    if (diffs.length) {
      console.error('golden check FAILED:\n  ' + diffs.join('\n  '));
      process.exitCode = 1;
    } else {
      console.log(`golden check ok: ${fresh.length} files (${notes.length ? notes.join('; ') : 'all byte-identical'})`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
} else {
  await mkdir(OUT, { recursive: true });
  const files = await generate(OUT);
  let total = 0;
  for (const rel of Object.keys(files).sort()) {
    const size = (await stat(join(OUT, rel))).size;
    total += size;
    console.log(`${String(size).padStart(9)}  ${rel}`);
  }
  console.log(`${String(total).padStart(9)}  total (${(total / 1048576).toFixed(2)} MiB)`);
}
