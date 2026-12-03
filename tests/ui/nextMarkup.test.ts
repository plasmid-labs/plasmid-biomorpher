import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const legacyHtml = readFileSync(join(root, 'index.html'), 'utf8');
const nextHtml = readFileSync(join(root, 'next/index.html'), 'utf8');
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

describe('next/index.html full v3.7 studio markup', () => {
  it('preserves every element id from index.html', () => {
    const legacyIds = extractUniqueMatches(legacyMarkup, /\bid="([^"]+)"/g);
    const nextIds = new Set(extractUniqueMatches(nextHtml, /\bid="([^"]+)"/g));

    expect(legacyIds.length).toBeGreaterThan(0);
    for (const id of legacyIds) {
      expect(nextIds.has(id), `missing id="${id}" in next/index.html`).toBe(true);
    }
  });

  it.each(DATA_ATTRS)('preserves every %s attribute value from index.html', (attr) => {
    const attrPattern = new RegExp(`\\b${attr}="([^"]+)"`, 'g');
    const legacyValues = extractUniqueMatches(legacyMarkup, attrPattern);
    const nextValues = new Set(extractUniqueMatches(nextHtml, attrPattern));

    expect(legacyValues.length).toBeGreaterThan(0);
    for (const value of legacyValues) {
      expect(nextValues.has(value), `missing ${attr}="${value}" in next/index.html`).toBe(true);
    }
  });

  it('preserves [data-fem-only] markers from index.html', () => {
    const legacyCount = [...legacyMarkup.matchAll(/\bdata-fem-only\b/g)].length;
    const nextCount = [...nextHtml.matchAll(/\bdata-fem-only\b/g)].length;

    expect(legacyCount).toBeGreaterThan(0);
    expect(nextCount).toBe(legacyCount);
  });

  it('keeps v3.7 title, relative Tone.js script, Vite main.ts entry, and no Three vendor/CDN/blocking calls', () => {
    expect(nextHtml).toContain('<title>BioMorph 3D v3.7');
    expect(nextHtml).toContain('<script src="../vendor/Tone.min.js" defer></script>');
    expect(nextHtml).not.toContain('three.min.js');
    expect(nextHtml).toContain('<script type="module" src="/src/main.ts"></script>');
    expect(nextHtml).not.toMatch(/<script[^>]+src="https?:/);

    const codeOnly = nextHtml.replace(/<!--[\s\S]*?-->/g, '');
    expect(codeOnly).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
  });
});
