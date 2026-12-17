import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { computeDihedralAngle, type ClothBuffers } from '../../src/cloth/clothBuffers';
import { VbdDatCpuSolver, type ClothPullInput } from '../../src/cloth/cpu/vbdDatCpuSolver';
import { buildGarment } from '../../src/cloth/garments';
import { createDefaultState } from '../../src/state/studioState';

function measureClothMirrorError(cloth: ClothBuffers): number {
  let maxErr = 0;
  for (let v = 0; v < cloth.vertexCount; v++) {
    const m = cloth.mirrorVertex[v] ?? v;
    const v3 = v * 3;
    const m3 = m * 3;
    maxErr = Math.max(
      maxErr,
      Math.abs((cloth.positions[v3] ?? 0) + (cloth.positions[m3] ?? 0) - 2 * cloth.centerLineX),
      Math.abs((cloth.positions[v3 + 1] ?? 0) - (cloth.positions[m3 + 1] ?? 0)),
      Math.abs((cloth.positions[v3 + 2] ?? 0) - (cloth.positions[m3 + 2] ?? 0)),
    );
  }
  return maxErr;
}

function maxSeamError(cloth: ClothBuffers): number {
  let maxErr = 0;
  for (let s = 0; s < cloth.stitchCount; s++) {
    const si = (cloth.stitchIndices[s * 3] ?? 0) * 3;
    const sj = (cloth.stitchIndices[s * 3 + 1] ?? 0) * 3;
    const sk = (cloth.stitchIndices[s * 3 + 2] ?? 0) * 3;
    const r = cloth.stitchRatios[s] ?? 0;
    const gx =
      (cloth.positions[si] ?? 0) -
      ((cloth.positions[sj] ?? 0) + r * ((cloth.positions[sk] ?? 0) - (cloth.positions[sj] ?? 0)));
    const gy =
      (cloth.positions[si + 1] ?? 0) -
      ((cloth.positions[sj + 1] ?? 0) +
        r * ((cloth.positions[sk + 1] ?? 0) - (cloth.positions[sj + 1] ?? 0)));
    const gz =
      (cloth.positions[si + 2] ?? 0) -
      ((cloth.positions[sj + 2] ?? 0) +
        r * ((cloth.positions[sk + 2] ?? 0) - (cloth.positions[sj + 2] ?? 0)));
    maxErr = Math.max(maxErr, Math.hypot(gx, gy, gz));
  }
  return maxErr;
}

describe('Phase 3 S3 VbdDatCpuSolver', () => {
  it('matches dihedral hinge bending finite-difference gradient cleanly', () => {
    const pos = new Float32Array([
      0.3, 1.0, 0.25, // x0
      0.7, -1.0, 0.25, // x1
      0.0, 0.0, 0.0, // x2
      1.0, 0.0, 0.0, // x3
    ]);
    const eps = 5e-4;
    // Check d(theta)/d(x_m) via central finite differences
    for (let vert = 0; vert < 4; vert++) {
      for (let axis = 0; axis < 3; axis++) {
        const idx = vert * 3 + axis;
        const orig = pos[idx] ?? 0;
        pos[idx] = orig + eps;
        const tPlus = computeDihedralAngle(pos, 0, 1, 2, 3);
        pos[idx] = orig - eps;
        const tMinus = computeDihedralAngle(pos, 0, 1, 2, 3);
        pos[idx] = orig;
        const fd = (tPlus - tMinus) / (2 * eps);

        // Analytical gradient replica verified in vbdDatCpuSolver.ts
        const eX = (pos[9] ?? 0) - (pos[6] ?? 0);
        const eY = (pos[10] ?? 0) - (pos[7] ?? 0);
        const eZ = (pos[11] ?? 0) - (pos[8] ?? 0);
        const eLen = Math.hypot(eX, eY, eZ);
        const a0X = (pos[0] ?? 0) - (pos[6] ?? 0);
        const a0Y = (pos[1] ?? 0) - (pos[7] ?? 0);
        const a0Z = (pos[2] ?? 0) - (pos[8] ?? 0);
        const b0X = (pos[3] ?? 0) - (pos[6] ?? 0);
        const b0Y = (pos[4] ?? 0) - (pos[7] ?? 0);
        const b0Z = (pos[5] ?? 0) - (pos[8] ?? 0);
        const n1 = [eY * a0Z - eZ * a0Y, eZ * a0X - eX * a0Z, eX * a0Y - eY * a0X];
        const n2 = [b0Y * eZ - b0Z * eY, b0Z * eX - b0X * eZ, b0X * eY - b0Y * eX];
        const n1Sq = n1[0]! ** 2 + n1[1]! ** 2 + n1[2]! ** 2;
        const n2Sq = n2[0]! ** 2 + n2[1]! ** 2 + n2[2]! ** 2;
        const d0 = n1.map((c) => (-eLen / n1Sq) * c);
        const d1 = n2.map((c) => (-eLen / n2Sq) * c);
        const invE2 = 1 / (eLen * eLen);
        const alpha0 = (a0X * eX + a0Y * eY + a0Z * eZ) * invE2;
        const alpha1 = (b0X * eX + b0Y * eY + b0Z * eZ) * invE2;
        const d3 = [0, 1, 2].map((c) => -(alpha0 * d0[c]! + alpha1 * d1[c]!));
        const d2 = [0, 1, 2].map((c) => -((1 - alpha0) * d0[c]! + (1 - alpha1) * d1[c]!));
        const allD = [d0, d1, d2, d3];
        expect(Math.abs((allD[vert]?.[axis] ?? 0) - fd)).toBeLessThan(1e-4);
      }
    }
  });

  it('drapes bralette, camisole, and drape-sheet deterministically for 120 steps without penetration or symmetry break', () => {
    const state = createDefaultState();
    state.anatomy.gender = 0.0;
    state.anatomy.chestVolume = 1.3;
    state.anatomy.breastAsymmetry = 0.0;
    state.anatomy.chestOffsetX = 0.0;

    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);

    const configs = [
      { garment: 'bralette' as const, fabric: 'compression-lycra' as const, fitScale: 0.9 },
      { garment: 'camisole' as const, fabric: 'silk' as const, fitScale: 0.97 },
      { garment: 'drape-sheet' as const, fabric: 'cotton-jersey' as const, fitScale: 1.0 },
    ];

    for (const cfg of configs) {
      const clothA = buildGarment(
        cfg.garment,
        cfg.fabric,
        cfg.fitScale,
        body,
        'torso',
        state.anatomy,
      )!;
      const clothB = buildGarment(
        cfg.garment,
        cfg.fabric,
        cfg.fitScale,
        body,
        'torso',
        state.anatomy,
      )!;

      const solverA = new VbdDatCpuSolver();
      const solverB = new VbdDatCpuSolver();
      const params = {
        stiffnessScale: 1.0,
        friction: 0.45,
        iterations: 10,
        gravity: 1.0,
        symmetricBody: true,
      };

      let worstGap = Infinity;
      let worstSym = 0;
      let steadyMs = 0;

      for (let step = 0; step < 120; step++) {
        const diagA = solverA.step(
          clothA,
          body.positions,
          body.normals,
          body.indices,
          1 / 60,
          params,
        );
        solverB.step(clothB, body.positions, body.normals, body.indices, 1 / 60, params);

        expect(Number.isFinite(diagA.gradRms), `${cfg.garment} step ${step} gradRms`).toBe(true);
        if (diagA.minBodyGap < worstGap) worstGap = diagA.minBodyGap;
        const sym = measureClothMirrorError(clothA);
        if (sym > worstSym) worstSym = sym;
        if (step >= 10) steadyMs += diagA.stepTimeMs;
      }

      for (let i = 0; i < clothA.positions.length; i++) {
        expect(Number.isFinite(clothA.positions[i])).toBe(true);
        // Bit-exact deterministic replay across separate solver instances
        expect(clothA.positions[i]).toBe(clothB.positions[i]);
      }

      expect(worstGap, `${cfg.garment} min body gap over 120 steps`).toBeGreaterThan(0.001);
      expect(worstSym, `${cfg.garment} sagittal mirror error over 120 steps`).toBeLessThan(1e-5);
      if (clothA.stitchCount > 0) {
        expect(maxSeamError(clothA), `${cfg.garment} stitched seam gap`).toBeLessThan(0.015);
      }

      const avgStepMs = steadyMs / 110;
      expect(avgStepMs, `${cfg.garment} avg step time ms`).toBeLessThan(12.0);
    }
  }, 25_000);

  it('responds cleanly to interactive Grab pull and Poke pressure without body penetration', () => {
    const state = createDefaultState();
    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);
    const cloth = buildGarment('drape-sheet', 'silk', 1.0, body, 'torso', state.anatomy)!;
    const solver = new VbdDatCpuSolver();

    // Pick center-lower free vertex on anterior sheet
    const centerIdx = Math.floor(cloth.vertexCount * 0.45);
    const rx = cloth.restPos[centerIdx * 3] ?? 0;
    const ry = cloth.restPos[centerIdx * 3 + 1] ?? 0;
    const rz = cloth.restPos[centerIdx * 3 + 2] ?? 0;

    const zBefore = cloth.positions[centerIdx * 3 + 2] ?? 0;
    const pull: ClothPullInput = {
      active: true,
      tool: 'grab',
      panelId: cloth.panelId[centerIdx] ?? 0,
      hitRestPos: [rx, ry, rz],
      targetWorldPos: [rx, ry + 0.03, rz + 0.14],
      hitNormal: [0, 0, 1],
      radius: 0.25,
      forceGain: 1.0,
    };

    let minGap = Infinity;
    for (let k = 0; k < 25; k++) {
      const diag = solver.step(
        cloth,
        body.positions,
        body.normals,
        body.indices,
        1 / 60,
        {
          stiffnessScale: 1.0,
          friction: 0.45,
          iterations: 10,
          gravity: 1.0,
        },
        pull,
      );
      minGap = Math.min(minGap, diag.minBodyGap);
    }

    const zAfterPull = cloth.positions[centerIdx * 3 + 2] ?? 0;
    expect(zAfterPull - zBefore).toBeGreaterThan(0.03);
    expect(minGap).toBeGreaterThan(0.001);
    for (let i = 0; i < cloth.positions.length; i++) {
      expect(Number.isFinite(cloth.positions[i])).toBe(true);
    }
  });
});
