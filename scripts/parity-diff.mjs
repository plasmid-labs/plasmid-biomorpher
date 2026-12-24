// Headless screenshot parity diff harness (docs/PHASE2_PLAN.md, Slice S8a / #49).
// Serves dist/ under BASE = '/plasmid-biomorpher/' on 127.0.0.1, renders two builds
// (--a vs --b) across desktop and iPhone 13 with a deterministic virtual clock + rAF queue,
// captures 6 UI/anatomy views per device (12 pairs total), and fails if mean or 64x64-tile
// RGB channel diffs exceed thresholds or any page/console/request error occurs.
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const BASE = '/plasmid-biomorpher/';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const MAX_MEAN_DIFF = 1.5;
const MAX_TILE_DIFF = 6.0;
const TILE_SIZE = 64;

const VIEWS = [
  'tab-anatomy-torso',
  'tab-physics',
  'tab-fluids',
  'tab-textures',
  'part-arm',
  'part-head',
];

// Third-party fonts may be unreachable in sandboxes; that is not an app failure (same filter as smoke.mjs).
const ignorable = (t) =>
  /fonts\.(googleapis|gstatic)\.com|AudioContext was not allowed|GPU stall|GL Driver Message/.test(t);

function printUsage() {
  console.log(
    [
      'Usage: node scripts/parity-diff.mjs [options]',
      '',
      'Options:',
      "  --a <relPath>      Baseline relative path under BASE (default: 'singles/v3.7-single/?debug')",
      "  --b <relPath>      Candidate relative path under BASE (default: '?debug')",
      "  --out-dir <dir>    Directory for captured PNGs (default: 'screenshots/parity')",
      '  --json-out <file>  Optional JSON report output path',
      '  -h, --help         Show this help message',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const opts = {
    a: 'singles/v3.7-single/?debug',
    b: '?debug',
    outDir: 'screenshots/parity',
    jsonOut: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const readValue = () => {
      if (eq !== -1) return arg.slice(eq + 1);
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return argv[i];
    };
    if (flag === '--a') {
      opts.a = readValue();
    } else if (flag === '--b') {
      opts.b = readValue();
    } else if (flag === '--out-dir') {
      opts.outDir = readValue();
    } else if (flag === '--json-out') {
      opts.jsonOut = readValue();
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  if (!opts.outDir) {
    throw new Error('--out-dir cannot be empty');
  }
  if (opts.jsonOut !== null && !opts.jsonOut) {
    throw new Error('--json-out cannot be empty');
  }
  return opts;
}

async function assertDist() {
  try {
    const info = await stat(DIST);
    if (!info.isDirectory()) {
      throw new Error(`${DIST} is not a directory`);
    }
  } catch {
    throw new Error(`no build at ${DIST}; run "npm run build" first`);
  }
}

async function startStaticServer() {
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (!p.startsWith(BASE)) {
      res.writeHead(404).end();
      return;
    }
    p = normalize(p.slice(BASE.length));
    if (p === '.' || p.endsWith('/')) p = join(p, 'index.html');
    try {
      const body = await readFile(join(DIST, p));
      res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    server,
    origin: `http://127.0.0.1:${server.address().port}${BASE}`,
  };
}

// Runs before any page script. Locks performance.now() to a virtual monotonic clock starting
// at 1000 ms and captures window.requestAnimationFrame callbacks in rafQueue so both builds
// step identical dt = 1/60 frames and preserve initial #hud-fps = 60, while real wall-time
// setTimeout continues driving toast auto-hide transitions.
function installDeterministicClock() {
  let virtualNow = 1000;
  let nextRafId = 1;
  const rafQueue = [];
  const cancelledRafIds = new Set();
  const nowFn = () => virtualNow;

  if (typeof Performance !== 'undefined' && Performance.prototype) {
    try {
      Object.defineProperty(Performance.prototype, 'now', {
        configurable: true,
        writable: true,
        value: nowFn,
      });
    } catch {
      Performance.prototype.now = nowFn;
    }
  }
  if (window.performance) {
    try {
      Object.defineProperty(window.performance, 'now', {
        configurable: true,
        writable: true,
        value: nowFn,
      });
    } catch {
      window.performance.now = nowFn;
    }
  }

  window.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    cancelledRafIds.add(id);
  };
  window.__stepDeterministicFrame = () => {
    virtualNow += 1000 / 60;
    const entries = rafQueue.splice(0, rafQueue.length);
    for (const entry of entries) {
      if (cancelledRafIds.has(entry.id)) {
        cancelledRafIds.delete(entry.id);
        continue;
      }
      entry.cb(virtualNow);
    }
  };
}

function joinOriginPath(origin, relPath) {
  const clean = relPath.startsWith('/') ? relPath.slice(1) : relPath;
  return origin + clean;
}

// Uses timer polling (not default 'raf') because window.requestAnimationFrame is queued.
async function waitForToastFade(page) {
  await page.waitForTimeout(2800);
  await page.waitForFunction(
    () => {
      const el = document.getElementById('toast-banner');
      return !el || el.classList.contains('opacity-0');
    },
    null,
    { polling: 50, timeout: 10000 },
  );
  await page.waitForTimeout(350);
}

async function stepAndCapture(page, outPath) {
  await page.evaluate(() => {
    if (typeof window.__stepDeterministicFrame !== 'function') {
      throw new Error('window.__stepDeterministicFrame is missing');
    }
    window.__stepDeterministicFrame();
  });
  await page.screenshot({ path: outPath, fullPage: true, timeout: 60000 });
}

async function captureDeviceSide({ browser, origin, relPath, deviceName, contextOptions, side, outDir, errors }) {
  const captured = new Map();
  const context = await browser.newContext(contextOptions);
  try {
    const page = await context.newPage();
    await page.addInitScript(installDeterministicClock);

    page.on('pageerror', (e) => errors.push(`[${deviceName}] pageerror: ${e.message}`));
    page.on('console', (m) => {
      const text = m.text();
      if (m.type() !== 'error' || ignorable(`${text} ${m.location().url ?? ''}`)) return;
      errors.push(`[${deviceName}] console: ${text.slice(0, 300)}`);
    });
    page.on('requestfailed', (r) => {
      if (!ignorable(r.url())) errors.push(`[${deviceName}] requestfailed: ${r.url()}`);
    });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());

    const url = joinOriginPath(origin, relPath);
    const response = await page.goto(url, { timeout: 60000 });
    if (!response || !response.ok()) {
      errors.push(`[${deviceName}] http ${response ? response.status() : 'no-response'}: ${url}`);
      return captured;
    }

    await page.waitForFunction(
      () =>
        Boolean(window.__biomorph) &&
        !document.getElementById('boot-status') &&
        Boolean(document.querySelector('canvas')),
      null,
      { polling: 50, timeout: 60000 },
    );
    await waitForToastFade(page);
    // The Hand tool was added after the port, and phones drop the tool icons to make room for it.
    await page.addStyleTag({ content: '[data-tool="hand"], .tool-btn svg { display: none !important; }' });

    const shotPath = (viewName) => join(outDir, `${deviceName}-${viewName}-${side}.png`);

    // 1. tab-anatomy-torso
    await page.click('button[data-tab="anatomy"]');
    await page.waitForTimeout(300);
    await stepAndCapture(page, shotPath('tab-anatomy-torso'));
    captured.set('tab-anatomy-torso', shotPath('tab-anatomy-torso'));

    // 2. tab-physics
    await page.click('button[data-tab="physics"]');
    await page.waitForTimeout(300);
    await stepAndCapture(page, shotPath('tab-physics'));
    captured.set('tab-physics', shotPath('tab-physics'));

    // 3. tab-fluids
    await page.click('button[data-tab="fluids"]');
    await page.waitForTimeout(300);
    await stepAndCapture(page, shotPath('tab-fluids'));
    captured.set('tab-fluids', shotPath('tab-fluids'));

    // 4. tab-textures
    await page.click('button[data-tab="textures"]');
    await page.waitForTimeout(300);
    await stepAndCapture(page, shotPath('tab-textures'));
    captured.set('tab-textures', shotPath('tab-textures'));

    // 5. part-arm
    await page.click('button[data-tab="anatomy"]');
    await page.waitForTimeout(200);
    await page.click('button[data-part="arm"]');
    await waitForToastFade(page);
    await stepAndCapture(page, shotPath('part-arm'));
    captured.set('part-arm', shotPath('part-arm'));

    // 6. part-head
    await page.click('button[data-part="head"]');
    await waitForToastFade(page);
    await stepAndCapture(page, shotPath('part-head'));
    captured.set('part-head', shotPath('part-head'));
  } catch (err) {
    errors.push(`[${deviceName}] capture failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await context.close();
  }
  return captured;
}

async function diffPngPair(diffPage, fileA, fileB, tileSize) {
  const [bufA, bufB] = await Promise.all([readFile(fileA), readFile(fileB)]);
  const b64A = bufA.toString('base64');
  const b64B = bufB.toString('base64');

  return diffPage.evaluate(
    async ({ b64A: a, b64B: b, tile }) => {
      const decodePng = async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        return img;
      };
      const [imgA, imgB] = await Promise.all([decodePng(a), decodePng(b)]);
      const width = imgA.naturalWidth;
      const height = imgA.naturalHeight;
      if (width !== imgB.naturalWidth || height !== imgB.naturalHeight) {
        return {
          error: `dimension mismatch (${width}x${height} vs ${imgB.naturalWidth}x${imgB.naturalHeight})`,
          widthA: width,
          heightA: height,
          widthB: imgB.naturalWidth,
          heightB: imgB.naturalHeight,
        };
      }
      if (width === 0 || height === 0) {
        return { error: `empty image (${width}x${height})` };
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        return { error: '2D canvas context unavailable' };
      }

      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(imgA, 0, 0);
      const dataA = ctx.getImageData(0, 0, width, height).data;

      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(imgB, 0, 0);
      const dataB = ctx.getImageData(0, 0, width, height).data;

      let totalAbsDiff = 0;
      let maxTileDiff = 0;
      for (let ty = 0; ty < height; ty += tile) {
        const yEnd = Math.min(height, ty + tile);
        const tileH = yEnd - ty;
        for (let tx = 0; tx < width; tx += tile) {
          const xEnd = Math.min(width, tx + tile);
          const tileW = xEnd - tx;
          let tileSum = 0;
          for (let y = ty; y < yEnd; y++) {
            let offset = (y * width + tx) * 4;
            for (let x = tx; x < xEnd; x++) {
              tileSum +=
                Math.abs(dataA[offset] - dataB[offset]) +
                Math.abs(dataA[offset + 1] - dataB[offset + 1]) +
                Math.abs(dataA[offset + 2] - dataB[offset + 2]);
              offset += 4;
            }
          }
          totalAbsDiff += tileSum;
          const tileMean = tileSum / (3 * tileW * tileH);
          if (tileMean > maxTileDiff) {
            maxTileDiff = tileMean;
          }
        }
      }

      const meanAbsDiff = totalAbsDiff / (3 * width * height);
      return { width, height, meanAbsDiff, maxTileDiff };
    },
    { b64A, b64B, tile: tileSize },
  );
}

function formatTable(rows) {
  const headers = ['device', 'view', 'meanAbsDiff (/255)', 'maxTileDiff (/255)', 'status'];
  const cells = rows.map((row) => [
    row.device,
    row.view,
    row.meanAbsDiff === null ? 'N/A' : row.meanAbsDiff.toFixed(4),
    row.maxTileDiff === null ? 'N/A' : row.maxTileDiff.toFixed(4),
    row.error ? `${row.status} (${row.error})` : row.status,
  ]);
  const widths = headers.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const formatLine = (cols, rightAlign = false) =>
    cols
      .map((col, i) => {
        if (rightAlign && (i === 2 || i === 3)) return col.padStart(widths[i]);
        return col.padEnd(widths[i]);
      })
      .join(' | ');

  const lines = [
    formatLine(headers, false),
    widths.map((w) => '-'.repeat(w)).join('-+-'),
    ...cells.map((c) => formatLine(c, true)),
  ];
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return 0;
  }

  if (!devices['iPhone 13']) {
    throw new Error("Playwright device descriptor 'iPhone 13' is unavailable");
  }

  await assertDist();
  const outDir = resolve(process.cwd(), opts.outDir);
  await mkdir(outDir, { recursive: true });

  const errorsA = [];
  const errorsB = [];
  const views = [];
  let server;
  let browser;

  try {
    const started = await startStaticServer();
    server = started.server;
    const origin = started.origin;
    browser = await chromium.launch({
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });

    const deviceSpecs = [
      { name: 'desktop', contextOptions: { viewport: { width: 1400, height: 900 } } },
      { name: 'iphone13', contextOptions: devices['iPhone 13'] },
    ];

    const capturedPairs = [];
    for (const { name: deviceName, contextOptions } of deviceSpecs) {
      const filesA = await captureDeviceSide({
        browser,
        origin,
        relPath: opts.a,
        deviceName,
        contextOptions,
        side: 'a',
        outDir,
        errors: errorsA,
      });
      const filesB = await captureDeviceSide({
        browser,
        origin,
        relPath: opts.b,
        deviceName,
        contextOptions,
        side: 'b',
        outDir,
        errors: errorsB,
      });
      capturedPairs.push({ deviceName, filesA, filesB });
    }

    const diffContext = await browser.newContext();
    try {
      const diffPage = await diffContext.newPage();
      for (const { deviceName, filesA, filesB } of capturedPairs) {
        for (const viewName of VIEWS) {
          const fileA = filesA.get(viewName) ?? null;
          const fileB = filesB.get(viewName) ?? null;
          if (!fileA || !fileB) {
            views.push({
              device: deviceName,
              view: viewName,
              width: null,
              height: null,
              meanAbsDiff: null,
              maxTileDiff: null,
              passed: false,
              status: 'FAIL',
              error: !fileA && !fileB ? 'missing screenshots A and B' : !fileA ? 'missing screenshot A' : 'missing screenshot B',
              fileA,
              fileB,
            });
            continue;
          }

          const diff = await diffPngPair(diffPage, fileA, fileB, TILE_SIZE);
          if (diff.error) {
            views.push({
              device: deviceName,
              view: viewName,
              width: diff.widthA ?? null,
              height: diff.heightA ?? null,
              meanAbsDiff: null,
              maxTileDiff: null,
              passed: false,
              status: 'FAIL',
              error: diff.error,
              fileA,
              fileB,
            });
            continue;
          }

          const viewPassed = diff.meanAbsDiff <= MAX_MEAN_DIFF && diff.maxTileDiff <= MAX_TILE_DIFF;
          views.push({
            device: deviceName,
            view: viewName,
            width: diff.width,
            height: diff.height,
            meanAbsDiff: diff.meanAbsDiff,
            maxTileDiff: diff.maxTileDiff,
            passed: viewPassed,
            status: viewPassed ? 'PASS' : 'FAIL',
            fileA,
            fileB,
          });
        }
      }
    } finally {
      await diffContext.close();
    }
  } finally {
    if (browser) await browser.close();
    if (server) {
      server.close();
      server.closeAllConnections?.();
    }
  }

  const passed = views.length === 12 && views.every((v) => v.passed) && errorsA.length === 0 && errorsB.length === 0;
  const summary = {
    maxMeanAllowed: MAX_MEAN_DIFF,
    maxTileAllowed: MAX_TILE_DIFF,
    passed,
    errorsA,
    errorsB,
    views,
  };

  console.log(`Parity diff: A='${opts.a}' vs B='${opts.b}' (maxMean=${MAX_MEAN_DIFF}, maxTile=${MAX_TILE_DIFF})`);
  console.log(formatTable(views));
  if (errorsA.length > 0) {
    console.log(`Errors on A (${errorsA.length}):`);
    for (const err of errorsA) console.log(`  - ${err}`);
  }
  if (errorsB.length > 0) {
    console.log(`Errors on B (${errorsB.length}):`);
    for (const err of errorsB) console.log(`  - ${err}`);
  }
  console.log(`Overall: ${passed ? 'PASS' : 'FAIL'} (${views.filter((v) => v.passed).length}/${views.length} views passed)`);

  if (opts.jsonOut) {
    const jsonPath = resolve(process.cwd(), opts.jsonOut);
    await mkdir(dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }

  return passed ? 0 : 1;
}

try {
  const exitCode = await main();
  process.exit(exitCode);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
