// Bidirectional Cloth <-> Body Action-Reaction Coupling & Stress Map Accumulation (Phase 3 S5).
// Enforces Newton's 3rd law across barycentric body triangles, canonicalizes closing seam
// column i = SEG_V -> i = 0, and preserves sagittal mirror symmetry when symmetricBody is enabled.
import { SEG_U, SEG_V, VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import { clamp } from '../core/math';
import type { ClothBuffers } from './clothBuffers';

export interface CouplingResult {
  readonly totalClothForce: readonly [number, number, number];
  readonly totalBodyReaction: readonly [number, number, number];
  readonly peakBodyPressure: number;
}

/**
 * Distributes `-contactForceOnCloth` barycentrically onto hosting body triangles (`bodyBuffers.indices`),
 * canonicalizes closing seam `i = SEG_V -> 0` so Newton's 3rd law holds cleanly while feeding
 * 100% of seam force into `softBodySolver.ts`, and updates `bodyBuffers.clothPressure` for heatmaps.
 */
export function accumulateBodyReactionForces(
  cloth: ClothBuffers,
  bodyBuffers: Pick<MeshBuffers, 'positions' | 'normals' | 'indices' | 'compliance' | 'clothPressure'>,
  outReactionForces: Float32Array,
  options?: { readonly symmetricBody?: boolean },
): CouplingResult {
  if (outReactionForces.length < VERT_COUNT * 3) {
    throw new Error(`Expected outReactionForces length >= ${VERT_COUNT * 3}`);
  }
  outReactionForces.fill(0);

  const pressure = bodyBuffers.clothPressure;
  for (let k = 0; k < VERT_COUNT; k++) {
    const decayed = pressure[k]! * 0.45;
    pressure[k] = decayed < 1e-4 ? 0 : decayed;
  }

  const bodyIndices = bodyBuffers.indices;
  const bodyNormals = bodyBuffers.normals;
  const stride = SEG_V + 1;
  const triCount = Math.floor(bodyIndices.length / 3);
  const V = cloth.vertexCount;

  let sumClothX = 0;
  let sumClothY = 0;
  let sumClothZ = 0;

  for (let v = 0; v < V; v++) {
    const cTri = cloth.contactBodyTri[v]!;
    if (cTri < 0 || cTri >= triCount) continue;

    const v3 = v * 3;
    const fxCloth = cloth.contactForceOnCloth[v3]!;
    const fyCloth = cloth.contactForceOnCloth[v3 + 1]!;
    const fzCloth = cloth.contactForceOnCloth[v3 + 2]!;
    if (fxCloth === 0 && fyCloth === 0 && fzCloth === 0) continue;

    sumClothX += fxCloth;
    sumClothY += fyCloth;
    sumClothZ += fzCloth;

    const b0 = cloth.contactBary[v3]!;
    const b1 = cloth.contactBary[v3 + 1]!;
    const b2 = cloth.contactBary[v3 + 2]!;
    const t3 = cTri * 3;
    const verts = [bodyIndices[t3]!, bodyIndices[t3 + 1]!, bodyIndices[t3 + 2]!];
    const barys = [b0, b1, b2];

    for (let k = 0; k < 3; k++) {
      const rawIdx = verts[k]!;
      const w = barys[k]!;
      if (w <= 0 || rawIdx >= VERT_COUNT) continue;
      // Fold seam duplicate column i = SEG_V onto canonical i = 0 integrated by softBodySolver Pass 1
      const col = rawIdx % stride;
      const canon = col === SEG_V ? rawIdx - SEG_V : rawIdx;
      const c3 = canon * 3;

      const rfx = -fxCloth * w;
      const rfy = -fyCloth * w;
      const rfz = -fzCloth * w;
      outReactionForces[c3] = outReactionForces[c3]! + rfx;
      outReactionForces[c3 + 1] = outReactionForces[c3 + 1]! + rfy;
      outReactionForces[c3 + 2] = outReactionForces[c3 + 2]! + rfz;

      // Inward compressive normal pressure scalar for Stress Map
      const inwardLoad = Math.max(
        0,
        -(rfx * bodyNormals[c3]! + rfy * bodyNormals[c3 + 1]! + rfz * bodyNormals[c3 + 2]!),
      );
      pressure[canon] = clamp(pressure[canon]! + inwardLoad * 24.0, 0, 6.0);
    }
  }

  // Exact sagittal mirror symmetrization on unique meridian columns i = 0..SEG_V-1
  if (options?.symmetricBody) {
    for (let j = 0; j <= SEG_U; j++) {
      const row = j * stride;
      // Center seam columns i = 0 and i = SEG_V / 2 lie on sagittal plane -> zero X reaction
      const c0 = row * 3;
      outReactionForces[c0] = 0;
      const halfCol = SEG_V >> 1;
      const cHalf = (row + halfCol) * 3;
      outReactionForces[cHalf] = 0;

      for (let i = 1; i < halfCol; i++) {
        const iL = row + i;
        const iR = row + (SEG_V - i);
        const l3 = iL * 3;
        const r3 = iR * 3;
        const avgFx = 0.5 * (outReactionForces[l3]! - outReactionForces[r3]!);
        const avgFy = 0.5 * (outReactionForces[l3 + 1]! + outReactionForces[r3 + 1]!);
        const avgFz = 0.5 * (outReactionForces[l3 + 2]! + outReactionForces[r3 + 2]!);
        outReactionForces[l3] = avgFx;
        outReactionForces[l3 + 1] = avgFy;
        outReactionForces[l3 + 2] = avgFz;
        outReactionForces[r3] = -avgFx;
        outReactionForces[r3 + 1] = avgFy;
        outReactionForces[r3 + 2] = avgFz;

        const avgP = 0.5 * (pressure[iL]! + pressure[iR]!);
        pressure[iL] = avgP;
        pressure[iR] = avgP;
      }
    }
  }

  // Copy closing seam column i = SEG_V from i = 0 for Stress Map heatmap & compute conserved totals
  let sumReactX = 0;
  let sumReactY = 0;
  let sumReactZ = 0;
  let peakBodyPressure = 0;

  for (let j = 0; j <= SEG_U; j++) {
    const row = j * stride;
    pressure[row + SEG_V] = pressure[row]!;
    for (let i = 0; i < SEG_V; i++) {
      const idx = row + i;
      const p3 = idx * 3;
      sumReactX += outReactionForces[p3]!;
      sumReactY += outReactionForces[p3 + 1]!;
      sumReactZ += outReactionForces[p3 + 2]!;
      if (pressure[idx]! > peakBodyPressure) peakBodyPressure = pressure[idx]!;
    }
  }

  return {
    totalClothForce: [sumClothX, sumClothY, sumClothZ],
    totalBodyReaction: [sumReactX, sumReactY, sumReactZ],
    peakBodyPressure,
  };
}
