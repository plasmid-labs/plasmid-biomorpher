// Static integrity gates for the deployable prototype pages.
// These guard the hard-won rules in AGENTS.md until the code is modularised.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const pages = [
  { file: 'index.html', version: 'v3.3', vendor: './vendor/' },
  { file: 'v3.7/index.html', version: 'v3.7', vendor: '../vendor/' },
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
    expect(html).toMatch(new RegExp(`<title>BioMorph 3D ${version.replace('.', '\\.')}`));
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
