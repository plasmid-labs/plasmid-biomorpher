// Converts docs/wiki/*.md into GitHub Wiki pages in an output folder:
// - links between wiki pages drop the ".md" suffix (GitHub Wiki page URLs have none);
// - links that leave the wiki (../X.md, ../../AGENTS.md) become absolute blob URLs on main;
// - a _Sidebar.md is generated from the Home page tables.
// Usage: node scripts/build-wiki.mjs <outDir> [owner/repo]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, posix } from 'node:path';

const SRC = 'docs/wiki';
const out = process.argv[2] || 'wiki-out';
const repo = process.argv[3] || process.env.GITHUB_REPOSITORY || 'plasmid-labs/plasmid-biomorpher';
const blob = `https://github.com/${repo}/blob/main/`;
mkdirSync(out, { recursive: true });

const pages = readdirSync(SRC).filter((f) => f.endsWith('.md'));
const pageNames = new Set(pages.map((f) => f.slice(0, -3)));

function rewriteLink(target) {
  if (/^[a-z]+:\/\//i.test(target) || target.startsWith('#')) return target;
  const [path, hash = ''] = target.split('#');
  const anchor = hash ? `#${hash}` : '';
  if (!path.includes('/') && path.endsWith('.md') && pageNames.has(path.slice(0, -3))) return path.slice(0, -3) + anchor;
  // Outside the wiki: resolve relative to docs/wiki and point at the file on main.
  const resolved = posix.normalize(posix.join(SRC, path));
  if (resolved.startsWith('..')) throw new Error(`link escapes repo: ${target}`);
  return blob + resolved + anchor;
}

for (const file of pages) {
  const text = readFileSync(join(SRC, file), 'utf8');
  const converted = text.replace(/\]\(([^)\s]+)\)/g, (_, t) => `](${rewriteLink(t)})`);
  writeFileSync(join(out, file), converted);
}

// Sidebar: every wiki page link that appears in Home.md, grouped by its "## " heading.
const home = readFileSync(join(SRC, 'Home.md'), 'utf8');
const lines = ['**[Home](Home)**', ''];
for (const block of home.split(/^## /m).slice(1)) {
  const [heading, ...rest] = block.split('\n');
  const links = [...rest.join('\n').matchAll(/^\| \[([^\]]+)\]\(([^)]+)\)/gm)]
    .map(([, label, t]) => `- [${label}](${rewriteLink(t)})`);
  if (links.length) lines.push(`**${heading.trim()}**`, ...links, '');
}
lines.push(`_Source: [\`docs/wiki/\`](${blob}docs/wiki) — edit there; this wiki is synced automatically._`);
writeFileSync(join(out, '_Sidebar.md'), lines.join('\n') + '\n');
console.log(`wiki: ${pages.length} pages + _Sidebar.md -> ${normalize(out)}`);
