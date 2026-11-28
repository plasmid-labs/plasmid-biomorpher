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
  { name: 'v3.3', path: '' },
  { name: 'v3.7', path: 'v3.7/' },
];
// Third-party fonts may be unreachable in sandboxes; that is not an app failure.
const ignorable = (t) => /fonts\.(googleapis|gstatic)\.com|AudioContext was not allowed|GPU stall|GL Driver Message/.test(t);

await mkdir('screenshots', { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = false;
for (const { name, path } of pages) {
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
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} -> ${shot}`);
  for (const p of problems) console.log('   ' + p);
  failed ||= problems.length > 0;
  await page.close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
