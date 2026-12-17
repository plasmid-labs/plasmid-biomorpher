import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const legacyHtml = readFileSync(join(root, 'v3.7-single/index.html'), 'utf8');
const studioHtml = readFileSync(join(root, 'index.html'), 'utf8');
const legacyMarkup = legacyHtml.slice(0, legacyHtml.indexOf('<script type="module">'));

const DATA_ATTRS = [
  'data-tab',
  'data-part',
  'data-tool',
  'data-fluid',
  'data-view',
  'data-tex-preset',
  'data-optics-preset',
  'data-sim-preset',
  'data-breast-shape',
  'data-pec-shape',
  'data-gender-quick',
  'data-tone',
] as const;

function extractUniqueMatches(source: string, pattern: RegExp): string[] {
  const seen = new Set<string>();
  for (const match of source.matchAll(pattern)) {
    const value = match[1];
    if (value !== undefined) seen.add(value);
  }
  return [...seen];
}

describe('index.html full v3.7 modular studio markup', () => {
  it('preserves every element id from v3.7-single/index.html', () => {
    const legacyIds = extractUniqueMatches(legacyMarkup, /\bid="([^"]+)"/g);
    const studioIds = new Set(extractUniqueMatches(studioHtml, /\bid="([^"]+)"/g));

    expect(legacyIds.length).toBeGreaterThan(0);
    for (const id of legacyIds) {
      expect(studioIds.has(id), `missing id="${id}" in index.html`).toBe(true);
    }
  });

  it.each(DATA_ATTRS)(
    'preserves every %s attribute value from v3.7-single/index.html',
    (attr) => {
      const attrPattern = new RegExp(`\\b${attr}="([^"]+)"`, 'g');
      const legacyValues = extractUniqueMatches(legacyMarkup, attrPattern);
      const studioValues = new Set(extractUniqueMatches(studioHtml, attrPattern));

      expect(legacyValues.length).toBeGreaterThan(0);
      for (const value of legacyValues) {
        expect(studioValues.has(value), `missing ${attr}="${value}" in index.html`).toBe(true);
      }
    },
  );

  it('preserves [data-fem-only] markers from v3.7-single/index.html', () => {
    const legacyCount = [...legacyMarkup.matchAll(/\bdata-fem-only\b/g)].length;
    const studioCount = [...studioHtml.matchAll(/\bdata-fem-only\b/g)].length;

    expect(legacyCount).toBeGreaterThan(0);
    expect(studioCount).toBe(legacyCount);
  });

  it('keeps v3.8 title, relative Tone.js script, Vite main.ts entry, and no Three vendor/CDN/blocking calls', () => {
    expect(studioHtml).toContain('<title>BioMorph 3D v3.8');
    expect(studioHtml).toContain('<script src="./vendor/Tone.min.js" defer></script>');
    expect(studioHtml).not.toContain('three.min.js');
    expect(studioHtml).toContain('<script type="module" src="/src/main.ts"></script>');
    expect(studioHtml).not.toMatch(/<script[^>]+src="https?:/);

    const codeOnly = studioHtml.replace(/<!--[\s\S]*?-->/g, '');
    expect(codeOnly).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
  });

  it('exposes Phase 3 v3.8 Cloth tab, solver mode toggle, HUD badge, and garment OBJ export controls', () => {
    expect(studioHtml).toContain('id="tab-cloth"');
    expect(studioHtml).toContain('data-tab="cloth"');
    expect(studioHtml).toContain('id="hud-cloth-backend"');
    expect(studioHtml).toContain('id="badge-solver-mode"');
    expect(studioHtml).toContain('data-solver-mode="nedo-volumetric"');
    expect(studioHtml).toContain('id="badge-garment"');
    expect(studioHtml).toContain('data-garment="bralette"');
    expect(studioHtml).toContain('id="badge-fabric"');
    expect(studioHtml).toContain('data-fabric="compression-lycra"');
    expect(studioHtml).toContain('id="slider-cloth-fit"');
    expect(studioHtml).toContain('id="chk-cloth-heatmap"');
    expect(studioHtml).toContain('id="btn-cloth-reset"');
    expect(studioHtml).toContain('id="chk-export-garment"');
  });
});
