import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SEG_U, SEG_V, createMeshBuffers, type MeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { computeSmoothNormals } from '../../src/anatomy/normals';
import { computeFluidAppearance } from '../../src/fluids/fluidAppearance';
import {
  MAX_DROPLETS,
  TRAIL_SEGMENTS,
  clearDropletTrails,
  createBioFluidSimulation,
  createMulberry32,
  surgeFluidRivulets,
  updateBioFluids,
} from '../../src/fluids/hydrodynamics';
import { createWetTrailCanvas, type WetTrailContext2D } from '../../src/fluids/wetTrailCanvas';
import type { StudioState } from '../../src/state/studioState';

interface GoldenDroplet {
  u: number;
  v: number;
  vu: number;
  vv: number;
  mass: number;
  detached: boolean;
}

interface GoldenFluidsFixture {
  format: string;
  seed: string;
  type: 'sweat' | 'oil' | 'serum' | 'none';
  secretionRate: number;
  wetness: number;
  steps: number;
  dt: number;
  maxDroplets: number;
  activeCount: number;
  droplets: GoldenDroplet[];
  trail: {
    width: number;
    height: number;
    redSha256: string;
    paintedPixels: number;
  };
}

const root = join(__dirname, '..', '..');
const defaultsJson = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/golden/defaults.json'), 'utf8'),
) as Pick<StudioState, 'part' | 'viewMode' | 'anatomy' | 'physics' | 'fluid' | 'skinOptics' | 'texture'>;

const goldenFluids = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/golden/fluids.json'), 'utf8'),
) as GoldenFluidsFixture;

function buildSettledDefaultTorso(): MeshBuffers {
  const buffers = createMeshBuffers();
  rebuildMorphology(
    buffers,
    'torso',
    defaultsJson.anatomy,
    defaultsJson.texture.baseHex,
    defaultsJson.viewMode,
    false,
  );

  // Default settled idle normalization matching stepSoftBodyPhysics at idle gravity 1:
  // normalize -0 to +0, sync seam columns i = SEG_V from i = 0 for j = 1..SEG_U - 1, recompute normals.
  for (let i = 0; i < buffers.positions.length; i++) {
    buffers.positions[i] = (buffers.positions[i] ?? 0) + 0;
  }
  for (let j = 1; j < SEG_U; j++) {
    const i0 = j * (SEG_V + 1) * 3;
    const iEnd = (j * (SEG_V + 1) + SEG_V) * 3;
    buffers.positions[iEnd] = buffers.positions[i0] ?? 0;
    buffers.positions[iEnd + 1] = buffers.positions[i0 + 1] ?? 0;
    buffers.positions[iEnd + 2] = buffers.positions[i0 + 2] ?? 0;
  }
  computeSmoothNormals(buffers.positions, buffers.indices, buffers.normals);
  return buffers;
}

describe('bio-fluid hydrodynamics golden parity & invariants', () => {
  it('matches all 132 golden droplet trajectories after 240 steps and paints wet trails', () => {
    const buffers = buildSettledDefaultTorso();
    let rng = createMulberry32(0xb10f);
    // 100 Three.js UUIDs (4 RNG calls each) generated at module init before droplets array creation in index.html
    for (let i = 0; i < 400; i++) rng();

    const sim = createBioFluidSimulation({ rng: () => rng() });

    // Reseed right before stepping, matching scripts/golden.mjs window.__goldenReseed()
    rng = createMulberry32(0xb10f);
    const fluid = {
      ...defaultsJson.fluid,
      type: goldenFluids.type,
      secretionRate: goldenFluids.secretionRate,
      wetness: goldenFluids.wetness,
    };

    let lastActiveCount = 0;
    for (let k = 0; k < goldenFluids.steps; k++) {
      const res = updateBioFluids(
        sim,
        buffers,
        goldenFluids.dt,
        fluid,
        defaultsJson.physics.gravity,
        () => rng(),
      );
      lastActiveCount = res.activeCount;
    }

    expect(lastActiveCount).toBe(goldenFluids.activeCount);
    expect(goldenFluids.activeCount).toBe(132);
    expect(sim.dropletMatrices.length).toBe(MAX_DROPLETS * 16);
    expect(sim.trailMatrices.length).toBe(MAX_DROPLETS * TRAIL_SEGMENTS * 16);

    for (let k = 0; k < goldenFluids.activeCount; k++) {
      const actual = sim.droplets[k];
      const expected = goldenFluids.droplets[k];
      expect(actual).toBeDefined();
      expect(expected).toBeDefined();
      if (!actual || !expected) continue;

      expect(actual.detached).toBe(expected.detached);
      expect(Math.abs(actual.u - expected.u)).toBeLessThan(1e-5);
      expect(Math.abs(actual.v - expected.v)).toBeLessThan(1e-5);
      expect(Math.abs(actual.vu - expected.vu)).toBeLessThan(1e-5);
      expect(Math.abs(actual.vv - expected.vv)).toBeLessThan(1e-5);
      expect(Math.abs(actual.mass - expected.mass)).toBeLessThan(1e-5);
    }

    expect(sim.wetTrail.countPaintedPixels()).toBeGreaterThan(0);
    expect(sim.wetTrail.maxRed()).toBeGreaterThan(0);
  });

  it('evaporates wet trails cleanly to 0 at droplet density 0 when fluid type stays selected (issue #19 / B1)', () => {
    const buffers = buildSettledDefaultTorso();
    const rng = createMulberry32(0xb10f);
    const onUpdate = vi.fn();
    const wetTrail = createWetTrailCanvas({ onUpdate });
    const sim = createBioFluidSimulation({ rng, wetTrail });

    const activeFluid = {
      ...defaultsJson.fluid,
      type: 'sweat' as const,
      secretionRate: 0.6,
      wetness: 0.5,
    };
    for (let i = 0; i < 120; i++) {
      updateBioFluids(sim, buffers, 1 / 60, activeFluid, defaultsJson.physics.gravity, rng);
    }
    expect(wetTrail.maxRed()).toBeGreaterThan(0);
    expect(wetTrail.countPaintedPixels()).toBeGreaterThan(0);

    onUpdate.mockClear();
    const zeroDensityFluid = {
      ...activeFluid,
      secretionRate: 0,
    };
    for (let i = 0; i < 60 * 20; i++) {
      const res = updateBioFluids(
        sim,
        buffers,
        1 / 60,
        zeroDensityFluid,
        defaultsJson.physics.gravity,
        rng,
      );
      expect(res.activeCount).toBe(0);
    }

    expect(wetTrail.maxRed()).toBe(0);
    expect(wetTrail.countPaintedPixels()).toBe(0);
    expect(onUpdate).toHaveBeenCalled();
  });

  it('rejects seam-wrap trail painting, supports clearTrails when type === none, and mirrors Canvas2D calls', () => {
    const stroke = vi.fn();
    const mockCtx: WetTrailContext2D = {
      globalCompositeOperation: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      lineCap: '',
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke,
    };
    const onUpdate = vi.fn();
    const trail = createWetTrailCanvas({ ctx: mockCtx, onUpdate });

    // Seam-wrap rejection: |vCurr - vPrev| > 0.5
    expect(trail.paintWetTrailSegment(0.99, 0.5, 0.01, 0.5, 2.5, 0.5)).toBe(false);
    expect(trail.paintWetTrailSegment(0.01, 0.5, 0.99, 0.5, 2.5, 0.5)).toBe(false);
    // Low alpha rejection
    expect(trail.paintWetTrailSegment(0.4, 0.5, 0.41, 0.49, 2.5, 0.01)).toBe(false);
    expect(stroke).not.toHaveBeenCalled();
    expect(trail.countPaintedPixels()).toBe(0);

    // Valid paint
    expect(trail.paintWetTrailSegment(0.4, 0.5, 0.42, 0.48, 2.5, 0.5)).toBe(true);
    expect(stroke).toHaveBeenCalledTimes(1);
    expect(trail.countPaintedPixels()).toBeGreaterThan(0);
    expect(trail.maxRed()).toBeGreaterThan(0);

    // Clear when fluid appearance indicates clearTrails
    const appearance = computeFluidAppearance('torso', { type: 'none', wetness: 0 }, 0.46);
    expect(appearance.clearTrails).toBe(true);
    if (appearance.clearTrails) {
      trail.clear();
    }
    expect(trail.countPaintedPixels()).toBe(0);
    expect(trail.maxRed()).toBe(0);
    expect(onUpdate).toHaveBeenCalled();
  });

  it('surgeFluidRivulets returns updated FluidState without mutating input and clears droplet trails cleanly', () => {
    const rng = createMulberry32(42);
    const sim = createBioFluidSimulation({ rng });
    const initialFluid = { ...defaultsJson.fluid };
    const frozenInput = Object.freeze({ ...initialFluid });

    const surged = surgeFluidRivulets(sim, frozenInput, rng);
    expect(frozenInput.type).toBe('none');
    expect(frozenInput.wetness).toBe(0);
    expect(frozenInput.secretionRate).toBe(0);
    expect(surged).not.toBe(frozenInput);
    expect(surged.type).toBe('sweat');
    expect(surged.wetness).toBe(0.48);
    expect(surged.secretionRate).toBe(0.68);
    expect(surged.viscosity).toBe(0.18);

    const activeCount = Math.floor(surged.secretionRate * MAX_DROPLETS);
    for (let k = 0; k < activeCount; k++) {
      expect(sim.droplets[k]?.vu ?? 0).toBeLessThan(0);
    }

    // clearDropletTrails zeroes trailCount on all droplets
    for (const d of sim.droplets) {
      d.trailCount = 3;
    }
    clearDropletTrails(sim);
    for (const d of sim.droplets) {
      expect(d.trailCount).toBe(0);
    }
  });
});
