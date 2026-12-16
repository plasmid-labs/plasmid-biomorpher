// Static hygiene gates for all modular TypeScript and GLSL sources under src/**.
// Enforces AGENTS.md §6 and docs/PHASE2_PLAN.md 'Rules for every slice'.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const srcRoot = join(root, 'src');

const ALLOWED_DOM_PREFIXES = ['src/ui/', 'src/rendering/'];
const ALLOWED_DOM_FILES = new Set(['src/main.ts', 'src/debugHook.ts']);
const STUDIO_VERSION_RE = /const\s+STUDIO_VERSION\s*=\s*'([^']+)'/g;
const COMMENT_OR_STRING_RE =
  /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;

function collectSrcFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    const relPath = relative(root, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (relPath === 'src/styles') continue;
      files.push(...collectSrcFiles(fullPath));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.glsl'))) {
      files.push(relPath);
    }
  }
  return files.sort();
}

function stripComments(source: string): string {
  return source.replace(COMMENT_OR_STRING_RE, (match) =>
    match.startsWith('/') ? match.replace(/[^\r\n]/g, '') : match,
  );
}

function isDomAllowed(relPath: string): boolean {
  return (
    ALLOWED_DOM_FILES.has(relPath) ||
    ALLOWED_DOM_PREFIXES.some((prefix) => relPath.startsWith(prefix))
  );
}

function findUnexplainedAny(source: string): string[] {
  const withoutBlockComments = source.replace(COMMENT_OR_STRING_RE, (match) =>
    match.startsWith('/*') ? match.replace(/[^\r\n]/g, '') : match,
  );
  const violations: string[] = [];
  const lines = withoutBlockComments.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    let hasExplainingComment = false;
    const codeOnly = line.replace(COMMENT_OR_STRING_RE, (match) => {
      if (match.startsWith('//')) {
        if (/^\/\/\s*\S/.test(match)) hasExplainingComment = true;
        return '';
      }
      return '""';
    });

    if (/(?::\s*any\b|\bas\s+any\b|<\s*any\s*>)/.test(codeOnly) && !hasExplainingComment) {
      violations.push(`line ${i + 1}: ${line.trim()}`);
    }
  }
  return violations;
}

const srcFiles = collectSrcFiles(srcRoot);

describe('src hygiene', () => {
  it('collects a non-empty list of src/**/*.{ts,glsl} files', () => {
    expect(srcFiles.length).toBeGreaterThan(0);
  });

  it('declares STUDIO_VERSION exactly once across src/ matching singles/v3.7-single/index.html and index.html', () => {
    const singleHtml = readFileSync(join(root, 'singles/v3.7-single/index.html'), 'utf8');
    const htmlVersions = [...singleHtml.matchAll(STUDIO_VERSION_RE)];
    expect(htmlVersions).toHaveLength(1);
    const expectedVersion = htmlVersions[0]?.[1] ?? '';
    expect(expectedVersion).not.toBe('');

    const srcMatches: Array<{ file: string; version: string }> = [];
    for (const relPath of srcFiles) {
      const code = stripComments(readFileSync(join(root, relPath), 'utf8'));
      for (const match of code.matchAll(STUDIO_VERSION_RE)) {
        srcMatches.push({ file: relPath, version: match[1] ?? '' });
      }
    }

    expect(srcMatches).toHaveLength(1);
    expect(srcMatches[0]?.version).toBe(expectedVersion);

    const rootHtml = readFileSync(join(root, 'index.html'), 'utf8');
    const escapedVersion = expectedVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(rootHtml).toContain(`<title>BioMorph 3D ${expectedVersion}`);
    expect(rootHtml).toMatch(new RegExp(`id="app-version-badge"[^>]*>${escapedVersion}<`));
  });

  describe.each(srcFiles)('%s', (relPath) => {
    const content = readFileSync(join(root, relPath), 'utf8');
    const code = stripComments(content);

    it('has no truncated-diff placeholder comments', () => {
      expect(content).not.toMatch(/\.\.\.\s*existing code\s*\.\.\./i);
    });

    it('never uses blocking alert / confirm calls', () => {
      expect(code).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
    });

    it('never declares GLSL locals named r1 / r2 (Three.js r128 macro collision)', () => {
      expect(content).not.toMatch(/\b(?:vec[234]|float)\s+r[12]\b/);
    });

    if (relPath.endsWith('.glsl')) {
      it('avoids scientific float literals in GLSL', () => {
        expect(code).not.toMatch(/(?:\b\d+(?:\.\d*)?|\B\.\d+)[eE][+-]?\d+\b/);
      });
    }

    if (relPath.endsWith('.ts')) {
      it('has no : any / as any / <any> without a same-line // comment', () => {
        expect(findUnexplainedAny(content)).toEqual([]);
      });
    }

    if (!isDomAllowed(relPath)) {
      it('has no document. or window. references outside UI/rendering/entry modules', () => {
        expect(code).not.toMatch(/\b(?:document|window)\./);
      });
    }
  });
});
