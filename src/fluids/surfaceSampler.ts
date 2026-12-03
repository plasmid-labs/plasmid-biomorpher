// Continuous bilinear manifold sampler for bio-fluid advection (index.html §8, L2239–2297).
import type { Vector3 } from 'three';
import { SEG_U, SEG_V, type MeshBuffers } from '../anatomy/meshBuffers';
import { clamp } from '../core/math';

/**
 * Bilinearly interpolates surface position, unit normal, and optional metric tangents
 * `(dP/du, dP/dv)` over the parametric `(u, v)` mesh grid, eliminating discrete vertex jumping.
 */
export function sampleSurfaceContinuous(
  buffers: Pick<MeshBuffers, 'positions' | 'normals'>,
  u: number,
  v: number,
  outPos: Vector3,
  outNorm: Vector3,
  outTu?: Vector3,
  outTv?: Vector3,
): void {
  const uClamped = clamp(u, 0.02, 0.98);
  const vWrapped = ((v % 1.0) + 1.0) % 1.0;

  const fu = uClamped * SEG_U;
  const j0 = Math.min(Math.floor(fu), SEG_U - 1);
  const j1 = j0 + 1;
  const tu = fu - j0;

  const fv = vWrapped * SEG_V;
  const i0 = Math.min(Math.floor(fv), SEG_V - 1);
  const i1 = i0 + 1;
  const tv = fv - i0;

  const stride = SEG_V + 1;
  const idx00 = (j0 * stride + i0) * 3;
  const idx01 = (j0 * stride + i1) * 3;
  const idx10 = (j1 * stride + i0) * 3;
  const idx11 = (j1 * stride + i1) * 3;

  const w00 = (1 - tu) * (1 - tv);
  const w01 = (1 - tu) * tv;
  const w10 = tu * (1 - tv);
  const w11 = tu * tv;

  const { positions, normals } = buffers;
  const p00x = positions[idx00] ?? 0;
  const p00y = positions[idx00 + 1] ?? 0;
  const p00z = positions[idx00 + 2] ?? 0;
  const p01x = positions[idx01] ?? 0;
  const p01y = positions[idx01 + 1] ?? 0;
  const p01z = positions[idx01 + 2] ?? 0;
  const p10x = positions[idx10] ?? 0;
  const p10y = positions[idx10 + 1] ?? 0;
  const p10z = positions[idx10 + 2] ?? 0;
  const p11x = positions[idx11] ?? 0;
  const p11y = positions[idx11 + 1] ?? 0;
  const p11z = positions[idx11 + 2] ?? 0;

  outPos.set(
    p00x * w00 + p01x * w01 + p10x * w10 + p11x * w11,
    p00y * w00 + p01y * w01 + p10y * w10 + p11y * w11,
    p00z * w00 + p01z * w01 + p10z * w10 + p11z * w11,
  );

  outNorm.set(
    (normals[idx00] ?? 0) * w00 +
      (normals[idx01] ?? 0) * w01 +
      (normals[idx10] ?? 0) * w10 +
      (normals[idx11] ?? 0) * w11,
    (normals[idx00 + 1] ?? 0) * w00 +
      (normals[idx01 + 1] ?? 0) * w01 +
      (normals[idx10 + 1] ?? 0) * w10 +
      (normals[idx11 + 1] ?? 0) * w11,
    (normals[idx00 + 2] ?? 0) * w00 +
      (normals[idx01 + 2] ?? 0) * w01 +
      (normals[idx10 + 2] ?? 0) * w10 +
      (normals[idx11 + 2] ?? 0) * w11,
  );
  const nLen = outNorm.length();
  if (nLen > 0.00001) outNorm.divideScalar(nLen);
  else outNorm.set(0, 0, 1);

  // Partial derivatives dP/du and dP/dv on the bilinear patch
  if (outTu) {
    outTu.set(
      ((p10x - p00x) * (1 - tv) + (p11x - p01x) * tv) * SEG_U,
      ((p10y - p00y) * (1 - tv) + (p11y - p01y) * tv) * SEG_U,
      ((p10z - p00z) * (1 - tv) + (p11z - p01z) * tv) * SEG_U,
    );
  }
  if (outTv) {
    outTv.set(
      ((p01x - p00x) * (1 - tu) + (p11x - p10x) * tu) * SEG_V,
      ((p01y - p00y) * (1 - tu) + (p11y - p10y) * tu) * SEG_V,
      ((p01z - p00z) * (1 - tu) + (p11z - p10z) * tu) * SEG_V,
    );
  }
}
