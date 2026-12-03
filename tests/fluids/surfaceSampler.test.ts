import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { sampleSurfaceContinuous } from '../../src/fluids/surfaceSampler';
import { PART_IDS, createDefaultState } from '../../src/state/studioState';

function isFiniteVec(v: Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

describe('sampleSurfaceContinuous', () => {
  it('maintains posterior UV seam continuity across v = 0, 1 and 0.0001 / 0.9999 on all 5 parts', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();

    const posA = new Vector3();
    const posB = new Vector3();
    const normA = new Vector3();
    const normB = new Vector3();
    const tuA = new Vector3();
    const tvA = new Vector3();

    for (const part of PART_IDS) {
      rebuildMorphology(
        buffers,
        part,
        defaults.anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );

      for (const u of [0.15, 0.35, 0.5, 0.72, 0.9]) {
        sampleSurfaceContinuous(buffers, u, 0.0, posA, normA, tuA, tvA);
        sampleSurfaceContinuous(buffers, u, 1.0, posB, normB);

        expect(posA.distanceTo(posB)).toBeLessThan(1e-6);
        expect(normA.distanceTo(normB)).toBeLessThan(1e-6);
        expect(isFiniteVec(posA)).toBe(true);
        expect(isFiniteVec(normA)).toBe(true);
        expect(normA.length()).toBeCloseTo(1, 5);
        expect(tuA.length()).toBeGreaterThan(0);
        expect(tvA.length()).toBeGreaterThan(0);

        sampleSurfaceContinuous(buffers, u, 0.0001, posA, normA);
        sampleSurfaceContinuous(buffers, u, 0.9999, posB, normB);
        expect(posA.distanceTo(posB)).toBeLessThan(0.002);
        expect(normA.distanceTo(normB)).toBeLessThan(0.02);
      }
    }
  });

  it('wraps negative v and v > 1 periodically onto [0, 1)', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(
      buffers,
      'torso',
      defaults.anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );

    const posBase = new Vector3();
    const normBase = new Vector3();
    const tuBase = new Vector3();
    const tvBase = new Vector3();

    const posWrapped = new Vector3();
    const normWrapped = new Vector3();
    const tuWrapped = new Vector3();
    const tvWrapped = new Vector3();

    for (const [vBase, vAlias] of [
      [0.27, -0.73],
      [0.27, 1.27],
      [0.83, -1.17],
      [0.83, 3.83],
    ] as const) {
      sampleSurfaceContinuous(buffers, 0.48, vBase, posBase, normBase, tuBase, tvBase);
      sampleSurfaceContinuous(buffers, 0.48, vAlias, posWrapped, normWrapped, tuWrapped, tvWrapped);

      expect(posBase.distanceTo(posWrapped)).toBeLessThan(1e-6);
      expect(normBase.distanceTo(normWrapped)).toBeLessThan(1e-6);
      expect(tuBase.distanceTo(tuWrapped)).toBeLessThan(1e-6);
      expect(tvBase.distanceTo(tvWrapped)).toBeLessThan(1e-6);
    }
  });

  it('clamps u near the poles to [0.02, 0.98] and falls back to (0, 0, 1) on zero-length normals', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(
      buffers,
      'torso',
      defaults.anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );

    const posClamped = new Vector3();
    const normClamped = new Vector3();
    const posOut = new Vector3();
    const normOut = new Vector3();

    sampleSurfaceContinuous(buffers, 0.02, 0.4, posClamped, normClamped);
    sampleSurfaceContinuous(buffers, -0.5, 0.4, posOut, normOut);
    expect(posOut.distanceTo(posClamped)).toBe(0);
    expect(normOut.distanceTo(normClamped)).toBe(0);

    sampleSurfaceContinuous(buffers, 0.98, 0.4, posClamped, normClamped);
    sampleSurfaceContinuous(buffers, 1.5, 0.4, posOut, normOut);
    expect(posOut.distanceTo(posClamped)).toBe(0);
    expect(normOut.distanceTo(normClamped)).toBe(0);

    // Zero normals fallback check
    buffers.normals.fill(0);
    sampleSurfaceContinuous(buffers, 0.5, 0.5, posOut, normOut);
    expect(normOut.x).toBe(0);
    expect(normOut.y).toBe(0);
    expect(normOut.z).toBe(1);
  });
});
