import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import {
  applyBiomechPulse,
  settleSoftTissue,
  stepSoftBodyPhysics,
  type SoftBodyInteractionInput,
} from '../../src/physics/softBodySolver';
import type { AnatomyState, PartId, PhysicsState, ViewMode } from '../../src/state/studioState';

interface GoldenDefaults {
  part: PartId;
  viewMode: ViewMode;
  anatomy: AnatomyState;
  physics: PhysicsState;
  texture: {
    baseHex: string;
  };
}

interface GoldenPokeInfo {
  count: number;
  centre: [number, number, number];
}

interface GoldenPhysicsCase {
  name: string;
  dt: number;
  steps: number;
  physics: PhysicsState;
  pulse: boolean;
  poke: GoldenPokeInfo | null;
  pokeMirrorErr: number | null;
  positions: number[];
  sha256: string;
}

interface GoldenPhysicsFixture {
  format: string;
  stride: number;
  cases: GoldenPhysicsCase[];
}

const root = join(__dirname, '..', '..');
const defaults = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/golden/defaults.json'), 'utf8'),
) as GoldenDefaults;
const fixture = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/golden/physics.json'), 'utf8'),
) as GoldenPhysicsFixture;

function r7(x: number): number {
  return Number(x.toPrecision(7));
}

function sha256Float32(arr: Float32Array): string {
  return createHash('sha256')
    .update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength))
    .digest('hex');
}

function stride7(arr: Float32Array): number[] {
  const out: number[] = [];
  const n = arr.length / 3;
  for (let v = 0; v < n; v += 7) {
    out.push(r7(arr[v * 3] ?? 0), r7(arr[v * 3 + 1] ?? 0), r7(arr[v * 3 + 2] ?? 0));
  }
  return out;
}

function mirrorErr(arr: Float32Array): number {
  let max = 0;
  for (let j = 0; j <= SEG_U; j++) {
    for (let i = 0; i <= SEG_V; i++) {
      const a = (j * (SEG_V + 1) + i) * 3;
      const b = (j * (SEG_V + 1) + (SEG_V - i)) * 3;
      max = Math.max(
        max,
        Math.abs((arr[a] ?? 0) + (arr[b] ?? 0)),
        Math.abs((arr[a + 1] ?? 0) - (arr[b + 1] ?? 0)),
        Math.abs((arr[a + 2] ?? 0) - (arr[b + 2] ?? 0)),
      );
    }
  }
  return max;
}

function applySyntheticPoke(
  restPos: Float32Array,
  positions: Float32Array,
): { count: number; centre: [number, number, number]; mirrorErr: number } {
  const n = restPos.length / 3;
  let zi = 0;
  for (let v = 1; v < n; v++) {
    if ((restPos[v * 3 + 2] ?? 0) > (restPos[zi * 3 + 2] ?? 0)) zi = v;
  }
  const cx = 0;
  const cy = restPos[zi * 3 + 1] ?? 0;
  const cz = restPos[zi * 3 + 2] ?? 0;
  let count = 0;
  for (let v = 0; v < n; v++) {
    const dx = (restPos[v * 3] ?? 0) - cx;
    const dy = (restPos[v * 3 + 1] ?? 0) - cy;
    const dz = (restPos[v * 3 + 2] ?? 0) - cz;
    if (Math.sqrt(dx * dx + dy * dy + dz * dz) < 0.08) {
      positions[v * 3 + 2] = (positions[v * 3 + 2] ?? 0) - 0.04;
      count++;
    }
  }
  return { count, centre: [cx, r7(cy), r7(cz)], mirrorErr: mirrorErr(positions) };
}

const inactiveOrbitInteraction: SoftBodyInteractionInput = {
  active: false,
  tool: 'orbit',
  hitPoint: { x: 0, y: 0, z: 0 },
  hitNormal: { x: 0, y: 0, z: 1 },
  grabStartPoint: { x: 0, y: 0, z: 0 },
  grabTargetPoint: { x: 0, y: 0, z: 0 },
};

describe('golden physics trajectory parity', () => {
  it('contains all 5 golden trajectory cases', () => {
    expect(fixture.cases.map((c) => c.name)).toEqual([
      'idle',
      'pulse',
      'poke',
      'poke-extreme',
      'poke-dt25',
    ]);
  });

  it.each(fixture.cases)(
    'reproduces golden trajectory "$name" within 1e-5 and bit-exact SHA-256',
    (cfg) => {
      const buffers = createMeshBuffers();

      rebuildMorphology(
        buffers,
        defaults.part,
        defaults.anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );
      settleSoftTissue(
        buffers,
        defaults.physics.gravity,
        defaults.texture.baseHex,
        defaults.viewMode,
      );

      if (cfg.pulse) {
        applyBiomechPulse(buffers, cfg.physics, defaults.anatomy);
      }

      if (cfg.poke) {
        const pokeResult = applySyntheticPoke(buffers.restPos, buffers.positions);
        expect(pokeResult.count).toBe(cfg.poke.count);
        expect(pokeResult.centre).toEqual(cfg.poke.centre);
        expect(pokeResult.mirrorErr).toBeLessThan(1e-5);
        expect(pokeResult.mirrorErr).toBe(cfg.pokeMirrorErr);
      }

      for (let k = 0; k < cfg.steps; k++) {
        stepSoftBodyPhysics(
          buffers,
          cfg.dt,
          {
            physics: cfg.physics,
            anatomy: defaults.anatomy,
            viewMode: defaults.viewMode,
            baseHex: defaults.texture.baseHex,
          },
          inactiveOrbitInteraction,
        );
      }

      const sampled = stride7(buffers.positions);
      expect(sampled.length).toBe(cfg.positions.length);
      let maxDiff = 0;
      for (let i = 0; i < sampled.length; i++) {
        maxDiff = Math.max(maxDiff, Math.abs((sampled[i] ?? 0) - (cfg.positions[i] ?? 0)));
      }
      expect(maxDiff).toBeLessThan(1e-5);
      expect(sha256Float32(buffers.positions)).toBe(cfg.sha256);
    },
  );
});
