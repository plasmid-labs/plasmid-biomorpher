import { describe, expect, it } from 'vitest';
import { createMeshBuffers, SEG_U, SEG_V } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import {
  FABRIC_PHYSICAL_PARAMS,
  computeClothNormals,
  computeDihedralAngle,
  hasTwoRingExclusion,
  hexToLinearRgb,
  type ClothBuffers,
} from '../../src/cloth/clothBuffers';
import { buildGarment } from '../../src/cloth/garments';
import {
  createDefaultState,
  FABRIC_PRESETS,
  GARMENT_IDS,
  PART_IDS,
} from '../../src/state/studioState';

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
      Math.abs((cloth.restPos[v3] ?? 0) + (cloth.restPos[m3] ?? 0) - 2 * cloth.centerLineX),
      Math.abs((cloth.restPos[v3 + 1] ?? 0) - (cloth.restPos[m3 + 1] ?? 0)),
      Math.abs((cloth.restPos[v3 + 2] ?? 0) - (cloth.restPos[m3 + 2] ?? 0)),
    );
  }
  return maxErr;
}

function closestPointOnTri(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): [number, number, number] {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az];

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz];

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + abx * v, ay + aby * v, az + abz * v];
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz];

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + acx * w, ay + acy * w, az + acz * w];
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w];
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
}

function minBodySignedGap(
  cloth: ClothBuffers,
  bodyPositions: Float32Array,
  bodyNormals: Float32Array,
  bodyIndices: Uint16Array,
): number {
  let minGap = Infinity;
  for (let v = 0; v < cloth.vertexCount; v++) {
    const v3 = v * 3;
    const vx = cloth.positions[v3] ?? 0;
    const vy = cloth.positions[v3 + 1] ?? 0;
    const vz = cloth.positions[v3 + 2] ?? 0;

    const uHint = cloth.bodyHintCell[v * 2] ?? 0;
    const vHint = cloth.bodyHintCell[v * 2 + 1] ?? 0;
    let bestD2 = Infinity;
    let bestDot = 0;

    for (let du = -4; du <= 4; du++) {
      const ju = Math.max(0, Math.min(SEG_U - 1, uHint + du));
      for (let dv = -4; dv <= 4; dv++) {
        const iv = (((vHint + dv) % SEG_V) + SEG_V) % SEG_V;
        const q = (ju * SEG_V + iv) * 2;
        for (let sub = 0; sub < 2; sub++) {
          const tri = q + sub;
          const ia = bodyIndices[tri * 3] ?? 0;
          const ib = bodyIndices[tri * 3 + 1] ?? 0;
          const ic = bodyIndices[tri * 3 + 2] ?? 0;
          const [qx, qy, qz] = closestPointOnTri(
            vx,
            vy,
            vz,
            bodyPositions[ia * 3] ?? 0,
            bodyPositions[ia * 3 + 1] ?? 0,
            bodyPositions[ia * 3 + 2] ?? 0,
            bodyPositions[ib * 3] ?? 0,
            bodyPositions[ib * 3 + 1] ?? 0,
            bodyPositions[ib * 3 + 2] ?? 0,
            bodyPositions[ic * 3] ?? 0,
            bodyPositions[ic * 3 + 1] ?? 0,
            bodyPositions[ic * 3 + 2] ?? 0,
          );
          const dx = vx - qx;
          const dy = vy - qy;
          const dz = vz - qz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            const nx =
              (bodyNormals[ia * 3] ?? 0) +
              (bodyNormals[ib * 3] ?? 0) +
              (bodyNormals[ic * 3] ?? 0);
            const ny =
              (bodyNormals[ia * 3 + 1] ?? 0) +
              (bodyNormals[ib * 3 + 1] ?? 0) +
              (bodyNormals[ic * 3 + 1] ?? 0);
            const nz =
              (bodyNormals[ia * 3 + 2] ?? 0) +
              (bodyNormals[ib * 3 + 2] ?? 0) +
              (bodyNormals[ic * 3 + 2] ?? 0);
            const nLen = Math.hypot(nx, ny, nz) || 1;
            bestDot = (dx * nx + dy * ny + dz * nz) / nLen;
          }
        }
      }
    }
    const gap = bestDot >= 0 ? Math.sqrt(bestD2) : -Math.sqrt(bestD2);
    if (gap < minGap) minGap = gap;
  }
  return minGap;
}

describe('Phase 3 S2 ClothBuffers & procedural symmetric garments', () => {
  it('returns null for garment === none and exposes all 4 linear fabric params', () => {
    const state = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(buffers, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);
    expect(buildGarment('none', 'cotton-jersey', 1.0, buffers, 'torso', state.anatomy)).toBeNull();

    for (const f of FABRIC_PRESETS) {
      const p = FABRIC_PHYSICAL_PARAMS[f];
      expect(p.arealDensity).toBeGreaterThan(0);
      expect(p.stretchKe).toBeGreaterThan(0);
      const [lr, lg, lb] = hexToLinearRgb(p.defaultHex);
      expect(lr).toBeGreaterThanOrEqual(0);
      expect(lg).toBeGreaterThanOrEqual(0);
      expect(lb).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(PART_IDS)(
    'builds finite, positive-area, zero-penetration, mirror-symmetric garments for %s',
    (part) => {
      const state = createDefaultState();
      state.anatomy.gender = 0.0;
      state.anatomy.chestVolume = 1.25;
      state.anatomy.breastAsymmetry = 0.0;
      state.anatomy.chestOffsetX = 0.0;
      const buffers = createMeshBuffers();
      const activeGarments = GARMENT_IDS.filter(
        (g): g is Exclude<typeof g, 'none'> => g !== 'none',
      );
      rebuildMorphology(buffers, part, state.anatomy, state.texture.baseHex, 'anatomical', false);

      for (const garment of activeGarments) {
        const cloth = buildGarment(garment, 'silk', 0.94, buffers, part, state.anatomy);
        expect(cloth, `${part}/${garment} should not be null`).not.toBeNull();
        if (!cloth) continue;

        expect(cloth.vertexCount).toBeGreaterThanOrEqual(100);
        expect(cloth.vertexCount).toBeLessThanOrEqual(1200);
        expect(cloth.triCount).toBeGreaterThan(0);

        let allFinite = true;
        for (let i = 0; i < cloth.positions.length; i++) {
          if (
            !Number.isFinite(cloth.positions[i]) ||
            !Number.isFinite(cloth.restPos[i]) ||
            !Number.isFinite(cloth.normals[i])
          ) {
            allFinite = false;
            break;
          }
        }
        expect(allFinite, `${part}/${garment} finiteness`).toBe(true);

        let minArea = Infinity;
        for (let f = 0; f < cloth.triCount; f++) {
          const area = cloth.faceArea[f] ?? 0;
          if (area < minArea) minArea = area;
        }
        expect(minArea, `${part}/${garment} min faceArea`).toBeGreaterThan(1e-10);

        let minMass = Infinity;
        let csrValid = true;
        for (let v = 0; v < cloth.vertexCount; v++) {
          const mass = cloth.vertexMass[v] ?? 0;
          if (mass < minMass) minMass = mass;
          const rowStart = cloth.graphRowPtr[v] ?? 0;
          const rowEnd = cloth.graphRowPtr[v + 1] ?? 0;
          if (rowEnd <= rowStart) csrValid = false;
          let hasSelf = false;
          let prev = -1;
          for (let ptr = rowStart; ptr < rowEnd; ptr++) {
            const nb = cloth.graphNeighbors[ptr] ?? -1;
            if (nb <= prev) csrValid = false;
            prev = nb;
            if (nb === v) hasSelf = true;
          }
          if (!hasSelf) csrValid = false;
        }
        expect(minMass, `${part}/${garment} min vertexMass`).toBeGreaterThanOrEqual(1e-5);
        expect(csrValid, `${part}/${garment} CSR sorted & self-looped`).toBe(true);

        if (cloth.hingeCount > 0) {
          const ang0 = computeDihedralAngle(
            cloth.restPos,
            cloth.hingeIndices[0] ?? 0,
            cloth.hingeIndices[1] ?? 0,
            cloth.hingeIndices[2] ?? 0,
            cloth.hingeIndices[3] ?? 0,
          );
          expect(Math.abs(ang0 - (cloth.hingeRestAngles[0] ?? 0))).toBeLessThan(1e-6);
        }

        let mortonMonotonic = true;
        for (let k = 1; k < cloth.triCount; k++) {
          const prevCode = cloth.mortonCodes[cloth.mortonOrder[k - 1] ?? 0] ?? 0;
          const currCode = cloth.mortonCodes[cloth.mortonOrder[k] ?? 0] ?? 0;
          if (currCode < prevCode) {
            mortonMonotonic = false;
            break;
          }
        }
        expect(cloth.mortonOrder.length).toBe(cloth.triCount);
        expect(mortonMonotonic).toBe(true);

        expect(measureClothMirrorError(cloth), `${part}/${garment} mirror error`).toBeLessThan(1e-5);

        expect(
          minBodySignedGap(cloth, buffers.restPos, buffers.normals, buffers.indices),
          `${part}/${garment} initial body gap`,
        ).toBeGreaterThan(0.002);

        if (
          garment === 'bralette' ||
          garment === 'camisole' ||
          garment === 'waistband' ||
          garment === 'compression-sleeve' ||
          garment === 'wrap-skirt'
        ) {
          expect(cloth.stitchCount, `${part}/${garment} stitches`).toBeGreaterThan(0);
          let maxSeamGap = 0;
          let twoRingOk = true;
          for (let s = 0; s < cloth.stitchCount; s++) {
            const si = cloth.stitchIndices[s * 3] ?? 0;
            const sj = cloth.stitchIndices[s * 3 + 1] ?? 0;
            const sk = cloth.stitchIndices[s * 3 + 2] ?? 0;
            const r = cloth.stitchRatios[s] ?? 0;
            if (!hasTwoRingExclusion(cloth, si, sj) || !hasTwoRingExclusion(cloth, si, sk)) {
              twoRingOk = false;
            }
            const gx =
              (cloth.positions[si * 3] ?? 0) -
              ((cloth.positions[sj * 3] ?? 0) +
                r * ((cloth.positions[sk * 3] ?? 0) - (cloth.positions[sj * 3] ?? 0)));
            const gy =
              (cloth.positions[si * 3 + 1] ?? 0) -
              ((cloth.positions[sj * 3 + 1] ?? 0) +
                r * ((cloth.positions[sk * 3 + 1] ?? 0) - (cloth.positions[sj * 3 + 1] ?? 0)));
            const gz =
              (cloth.positions[si * 3 + 2] ?? 0) -
              ((cloth.positions[sj * 3 + 2] ?? 0) +
                r * ((cloth.positions[sk * 3 + 2] ?? 0) - (cloth.positions[sj * 3 + 2] ?? 0)));
            maxSeamGap = Math.max(maxSeamGap, Math.hypot(gx, gy, gz));
          }
          expect(twoRingOk, `${part}/${garment} 2-ring seam filter`).toBe(true);
          expect(maxSeamGap, `${part}/${garment} initial stitch alignment`).toBeLessThan(0.015);
        }

        computeClothNormals(cloth);
        let maxNormalErr = 0;
        let inwardVerts = 0;
        const bodyStride = SEG_V + 1;
        for (let v = 0; v < cloth.vertexCount; v++) {
          const nx = cloth.normals[v * 3] ?? 0;
          const ny = cloth.normals[v * 3 + 1] ?? 0;
          const nz = cloth.normals[v * 3 + 2] ?? 0;
          const len = Math.hypot(nx, ny, nz);
          maxNormalErr = Math.max(maxNormalErr, Math.abs(len - 1));
          const bu = cloth.bodyHintCell[v * 2] ?? 0;
          const bv = cloth.bodyHintCell[v * 2 + 1] ?? 0;
          const bIdx = (bu * bodyStride + bv) * 3;
          const dot =
            nx * (buffers.normals[bIdx] ?? 0) +
            ny * (buffers.normals[bIdx + 1] ?? 0) +
            nz * (buffers.normals[bIdx + 2] ?? 0);
          if (dot <= 0) inwardVerts++;
        }
        expect(maxNormalErr).toBeLessThan(1e-5);
        expect(inwardVerts, `${part}/${garment} outward CCW normals`).toBe(0);
      }
    },
  );
});
