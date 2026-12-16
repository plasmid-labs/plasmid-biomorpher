// Parity tests verifying labels and presets against v3.7-single/index.html (§1, §12/§16) and studioState keys.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BREAST_SHAPE_LABELS,
  FLUID_LABELS,
  PART_LABELS,
  PEC_SHAPE_LABELS,
  TOOL_HINTS,
} from '../../src/state/labels';
import { OPTICS_PRESETS, SIM_PRESETS } from '../../src/state/presets';
import {
  BREAST_SHAPES,
  FLUID_TYPES,
  PART_IDS,
  PEC_SHAPES,
  TOOL_IDS,
  createDefaultState,
} from '../../src/state/studioState';

const root = join(__dirname, '..', '..');
const singleHtml = readFileSync(join(root, 'v3.7-single/index.html'), 'utf8');

function extractObjectLiteral(html: string, name: string): unknown {
  const marker = `const ${name} = {`;
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error(`Could not locate "${marker}" in v3.7-single/index.html`);
  }

  const startBrace = html.indexOf('{', markerIdx);
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let i = startBrace; i < html.length; i++) {
    const ch = html[i] ?? '';
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const src = html.slice(startBrace, i + 1);
        const evaluate = new Function('return (' + src + ')') as () => unknown;
        return evaluate();
      }
    }
  }

  throw new Error(`Unterminated object literal for "${name}" in v3.7-single/index.html`);
}

function sortedKeys(obj: object): string[] {
  return Object.keys(obj).sort();
}

describe('labels', () => {
  it('matches v3.7-single/index.html verbatim for all label and hint maps', () => {
    expect(PART_LABELS).toEqual(extractObjectLiteral(singleHtml, 'PART_LABELS'));
    expect(FLUID_LABELS).toEqual(extractObjectLiteral(singleHtml, 'FLUID_LABELS'));
    expect(BREAST_SHAPE_LABELS).toEqual(extractObjectLiteral(singleHtml, 'BREAST_SHAPE_LABELS'));
    expect(PEC_SHAPE_LABELS).toEqual(extractObjectLiteral(singleHtml, 'PEC_SHAPE_LABELS'));
    expect(TOOL_HINTS).toEqual(extractObjectLiteral(singleHtml, 'TOOL_HINTS'));
  });

  it('has key sets matching studioState union ID arrays', () => {
    expect(sortedKeys(PART_LABELS)).toEqual([...PART_IDS].sort());
    expect(sortedKeys(FLUID_LABELS)).toEqual([...FLUID_TYPES].sort());
    expect(sortedKeys(BREAST_SHAPE_LABELS)).toEqual([...BREAST_SHAPES].sort());
    expect(sortedKeys(PEC_SHAPE_LABELS)).toEqual([...PEC_SHAPES].sort());
    expect(sortedKeys(TOOL_HINTS)).toEqual([...TOOL_IDS].sort());
  });
});

describe('presets', () => {
  it('matches v3.7-single/index.html verbatim for SIM_PRESETS and OPTICS_PRESETS', () => {
    expect(SIM_PRESETS).toEqual(extractObjectLiteral(singleHtml, 'SIM_PRESETS'));
    expect(OPTICS_PRESETS).toEqual(extractObjectLiteral(singleHtml, 'OPTICS_PRESETS'));
  });

  it('SIM_PRESETS anatomy and biomechanical physics key sets match createDefaultState()', () => {
    const defaults = createDefaultState();
    const expectedAnatomyKeys = sortedKeys(defaults.anatomy);
    const expectedPhysicsKeys = sortedKeys(defaults.physics).filter((k) => k !== 'solverMode');

    expect(expectedPhysicsKeys).toEqual([
      'damping',
      'force',
      'gravity',
      'poisson',
      'radius',
      'stiffness',
    ]);
    expect(defaults.physics.solverMode).toBe('spring-heuristic');

    for (const preset of Object.values(SIM_PRESETS)) {
      expect(sortedKeys(preset.anatomy)).toEqual(expectedAnatomyKeys);
      expect(sortedKeys(preset.physics)).toEqual(expectedPhysicsKeys);
    }
  });

  it('OPTICS_PRESETS key sets match createDefaultState().skinOptics', () => {
    const defaults = createDefaultState();
    const expectedOpticsKeys = sortedKeys(defaults.skinOptics);

    for (const preset of Object.values(OPTICS_PRESETS)) {
      expect(sortedKeys(preset)).toEqual(expectedOpticsKeys);
    }
  });
});
