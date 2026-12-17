import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import {
  buildVolumetricTetMesh,
  VolumetricNedoBodySolver,
} from '../../src/physics/volumetricNedoBody';
import { createDefaultState, PART_IDS } from '../../src/state/studioState';

function measureBodyMirrorErr(body: ReturnType<typeof createMeshBuffers>, cx: number): number {
  const stride = SEG_V + 1;
  let maxErr = 0;
  for (let j = 0; j <= SEG_U; j++) {
    for (let i = 0; i <= SEG_V; i++) {
      const a = (j * stride + i) * 3;
      const b = (j * stride + (SEG_V - i)) * 3;
      maxErr = Math.max(
        maxErr,
        Math.abs(body.positions[a]! + body.positions[b]! - 2 * cx),
        Math.abs(body.positions[a + 1]! - body.positions[b + 1]!),
        Math.abs(body.positions[a + 2]! - body.positions[b + 2]!),
      );
    }
  }
  return maxErr;
}

describe('Phase 3 S8 Volumetric Tetrahedral NeDO Soft Tissue', () => {
  it('constructs strictly positive rest volume tetrahedra (det(D_m) > 0) across all 5 anatomical parts', () => {
    const state = createDefaultState();
    for (const part of PART_IDS) {
      const body = createMeshBuffers();
      rebuildMorphology(body, part, state.anatomy, state.texture.baseHex, 'anatomical', false);
      const tet = buildVolumetricTetMesh(body, part, state.anatomy);
      expect(tet.tetCount).toBeGreaterThan(2000);
      let minVol = Infinity;
      let badCount = 0;
      for (let t = 0; t < tet.tetCount; t++) {
        const v = tet.restVolumes[t]!;
        if (!Number.isFinite(v) || v <= 1e-10) badCount++;
        if (v < minVol) minVol = v;
      }
      for (let d = 0; d < tet.dmInv.length; d++) {
        if (!Number.isFinite(tet.dmInv[d])) badCount++;
      }
      expect(badCount, `${part} invalid tets`).toBe(0);
      expect(minVol, `${part} min tet volume`).toBeGreaterThan(1e-10);

      // Verify exact inverse Dm * Dm^{-1} = I_3
      const checkN = Math.min(20, tet.tetCount);
      let invErr = 0;
      for (let t = 0; t < checkN; t++) {
        const i0 = tet.tetIndices[t * 4]! * 3;
        const i1 = tet.tetIndices[t * 4 + 1]! * 3;
        const i2 = tet.tetIndices[t * 4 + 2]! * 3;
        const i3 = tet.tetIndices[t * 4 + 3]! * 3;
        const e1 = [
          tet.restPos[i1]! - tet.restPos[i0]!,
          tet.restPos[i1 + 1]! - tet.restPos[i0 + 1]!,
          tet.restPos[i1 + 2]! - tet.restPos[i0 + 2]!,
        ];
        const e2 = [
          tet.restPos[i2]! - tet.restPos[i0]!,
          tet.restPos[i2 + 1]! - tet.restPos[i0 + 1]!,
          tet.restPos[i2 + 2]! - tet.restPos[i0 + 2]!,
        ];
        const e3 = [
          tet.restPos[i3]! - tet.restPos[i0]!,
          tet.restPos[i3 + 1]! - tet.restPos[i0 + 1]!,
          tet.restPos[i3 + 2]! - tet.restPos[i0 + 2]!,
        ];
        const d9 = t * 9;
        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < 3; col++) {
            const val =
              e1[row]! * tet.dmInv[d9 + col * 3]! +
              e2[row]! * tet.dmInv[d9 + 1 + col * 3]! +
              e3[row]! * tet.dmInv[d9 + 2 + col * 3]!;
            invErr = Math.max(invErr, Math.abs(val - (row === col ? 1 : 0)));
          }
        }
      }
      expect(invErr, `${part} Dm * Dm^-1 identity error`).toBeLessThan(1e-4);
    }
  });

  it('maintains 100:1 core/adipose stiffness stability and sagittal mirror symmetry < 1e-5 under gravity', () => {
    const state = createDefaultState();
    state.anatomy.chestVolume = 1.35;
    state.anatomy.breastAsymmetry = 0;
    state.anatomy.chestOffsetX = 0;
    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);

    const solver = new VolumetricNedoBodySolver();
    for (let s = 0; s < 60; s++) {
      const peaks = solver.step(body, 'torso', 1 / 60, {
        physics: { ...state.physics, solverMode: 'nedo-volumetric' },
        anatomy: state.anatomy,
        viewMode: 'anatomical',
        baseHex: state.texture.baseHex,
        symmetricBody: true,
      });
      expect(Number.isFinite(peaks.peakDispMm)).toBe(true);
      expect(peaks.peakDispMm).toBeLessThan(80);
    }

    for (let k = 0; k < body.positions.length; k++) {
      expect(Number.isFinite(body.positions[k])).toBe(true);
    }
    expect(measureBodyMirrorErr(body, 0)).toBeLessThan(1e-5);
  }, 25_000);

  it('produces greater Poisson lateral bulge at nu = 0.48 than at nu = 0.05 under anterior poke indentation', () => {
    const runPokeAtPoisson = (poissonVal: number): number => {
      const state = createDefaultState();
      state.anatomy.chestVolume = 1.35;
      state.physics.gravity = 0.0;
      state.physics.poisson = poissonVal;
      state.physics.force = 3.0;
      state.physics.radius = 0.055;
      state.physics.stiffness = 100;

      const body = createMeshBuffers();
      rebuildMorphology(body, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);

      // Find right-breast anterior apex vertex (`chestSide > 0`, peak forward +Z)
      let hitIdx = -1;
      let bestZ = -Infinity;
      for (let idx = 0; idx < body.compliance.length; idx++) {
        if ((body.chestSide[idx] ?? 0) > 0) {
          const z = body.restPos[idx * 3 + 2]!;
          if (z > bestZ) {
            bestZ = z;
            hitIdx = idx;
          }
        }
      }
      expect(hitIdx).toBeGreaterThan(0);

      const hx = body.restPos[hitIdx * 3]!;
      const hy = body.restPos[hitIdx * 3 + 1]!;
      const hz = body.restPos[hitIdx * 3 + 2]!;
      const hitPoint = new Vector3(hx, hy, hz);
      const hitNormal = new Vector3(0, 0, 1);

      const solver = new VolumetricNedoBodySolver();
      for (let s = 0; s < 35; s++) {
        solver.step(
          body,
          'torso',
          1 / 60,
          {
            physics: { ...state.physics, solverMode: 'nedo-volumetric' },
            anatomy: state.anatomy,
            viewMode: 'anatomical',
            baseHex: state.texture.baseHex,
            symmetricBody: false,
          },
          {
            active: true,
            tool: 'pressure',
            hitPoint,
            hitNormal,
            grabStartPoint: hitPoint,
            grabTargetPoint: hitPoint,
          },
        );
      }

      // Measure outward radial lateral expansion around the poke rim (distance 0.045..0.11 m from hitPoint)
      let rimBulgeSum = 0;
      for (let idx = 0; idx < body.compliance.length; idx++) {
        const p3 = idx * 3;
        const dx = body.restPos[p3]! - hx;
        const dy = body.restPos[p3 + 1]! - hy;
        const dz = body.restPos[p3 + 2]! - hz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0.045 && dist < 0.11) {
          const radialLen = Math.hypot(dx, dy);
          if (radialLen > 1e-4) {
            const dispX = body.positions[p3]! - body.restPos[p3]!;
            const dispY = body.positions[p3 + 1]! - body.restPos[p3 + 1]!;
            rimBulgeSum += (dispX * dx + dispY * dy) / radialLen;
          }
        }
      }
      return rimBulgeSum;
    };

    const bulgeLow = runPokeAtPoisson(0.05);
    const bulgeHigh = runPokeAtPoisson(0.48);
    expect(bulgeHigh).toBeGreaterThan(bulgeLow + 0.02);
  }, 25_000);
});
