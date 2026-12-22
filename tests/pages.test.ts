// Static integrity gates for the deployable prototype and studio pages.
// These guard the hard-won rules in AGENTS.md across single-file archives and the modular root.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const pages = [
  { file: 'singles/v3.7-single/index.html', version: 'v3.7', vendor: '../../vendor/' },
  { file: 'singles/v3.3/index.html', version: 'v3.3', vendor: '../../vendor/' },
  { file: 'singles/v3.6-hand-grab/index.html', version: 'v3.6-grab', vendor: '../../vendor/' },
  { file: 'singles/v3.7-hand-grab/index.html', version: 'v3.7-grab', vendor: '../../vendor/' },
];

describe.each(pages)('$file', ({ file, version, vendor }) => {
  const html = readFileSync(join(root, file), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));

  it('has no truncated-diff placeholder comments', () => {
    expect(html).not.toMatch(/\.\.\.\s*existing code\s*\.\.\./i);
  });

  it('declares exactly one STUDIO_VERSION matching the <title>', () => {
    const decls = [...html.matchAll(/const\s+STUDIO_VERSION\s*=\s*'([^']+)'/g)];
    expect(decls).toHaveLength(1);
    expect(decls[0]?.[1]).toBe(version);
    const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(html).toMatch(new RegExp(`<title>BioMorph 3D ${escapedVersion}`));
  });

  it('loads Three.js r128 and Tone.js from the local vendor dir, not a CDN', () => {
    expect(head).toContain(`src="${vendor}three.min.js"`);
    expect(head).toContain(`src="${vendor}Tone.min.js"`);
    expect(head).not.toMatch(/<script[^>]+src="https?:/);
    expect(html).not.toContain('tailwind.config');
  });

  it('declares exactly one skinMaterial', () => {
    expect([...html.matchAll(/(?:const|let|var)\s+skinMaterial\b/g)]).toHaveLength(1);
  });

  it('never uses blocking window.alert / window.confirm', () => {
    const code = html.replace(/<!--[\s\S]*?-->/g, '');
    expect(code).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
  });

  it('never declares GLSL locals named r1 / r2 (Three.js r128 macro collision)', () => {
    expect(html).not.toMatch(/\b(?:vec[234]|float)\s+r[12]\b/);
  });
});

describe('singles/index.html (single-file editions hub)', () => {
  const html = readFileSync(join(root, 'singles/index.html'), 'utf8');

  it('has no truncated-diff placeholder comments', () => {
    expect(html).not.toMatch(/\.\.\.\s*existing code\s*\.\.\./i);
  });

  it('has no CDN <script> tags', () => {
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it('never uses blocking window.alert / window.confirm', () => {
    const code = html.replace(/<!--[\s\S]*?-->/g, '');
    expect(code).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
  });

  it('links to main studio, v3.7-hand-grab, v3.6-hand-grab, v3.7-single, and v3.3', () => {
    expect(html).toContain('href="../"');
    expect(html).toContain('href="./v3.7-hand-grab/"');
    expect(html).toContain('href="./v3.6-hand-grab/"');
    expect(html).toContain('href="./v3.7-single/"');
    expect(html).toContain('href="./v3.3/"');
  });
});

describe('index.html (modular studio root)', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));

  it('has no truncated-diff placeholder comments', () => {
    expect(html).not.toMatch(/\.\.\.\s*existing code\s*\.\.\./i);
  });

  it('loads Tone.js locally with no Three vendor script, no CDN <script>, and no tailwind.config', () => {
    expect(head).toContain('src="./vendor/Tone.min.js"');
    expect(html).not.toContain('three.min.js');
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
    expect(html).not.toContain('tailwind.config');
  });

  it('never uses blocking window.alert / window.confirm', () => {
    const code = html.replace(/<!--[\s\S]*?-->/g, '');
    expect(code).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
  });

  it('uses the v3.7 title and modular Vite /src/main.ts entry', () => {
    expect(html).toContain('<title>BioMorph 3D v3.7');
    expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
  });
});
