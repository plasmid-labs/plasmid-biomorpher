// Smooth vertex normals and posterior UV seam stitching (index.html §7, L2018–2041, L3610–3618).
import { BufferAttribute, BufferGeometry } from 'three';
import { SEG_U, SEG_V, VERT_COUNT, type MeshBuffers } from './meshBuffers';

// Average the duplicated seam columns (i = 0 and i = SEG_V) so the posterior UV seam shades smoothly.
export function stitchSeamColumns(nArr: Float32Array): void {
  for (let j = 0; j <= SEG_U; j++) {
    const i0 = (j * (SEG_V + 1)) * 3;
    const i1 = (j * (SEG_V + 1) + SEG_V) * 3;
    let nx = (nArr[i0] ?? 0) + (nArr[i1] ?? 0);
    let ny = (nArr[i0 + 1] ?? 0) + (nArr[i1 + 1] ?? 0);
    let nz = (nArr[i0 + 2] ?? 0) + (nArr[i1 + 2] ?? 0);
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    nArr[i0] = nArr[i1] = nx;
    nArr[i0 + 1] = nArr[i1 + 1] = ny;
    nArr[i0 + 2] = nArr[i1 + 2] = nz;
  }
}

// Compute smooth area/angle-weighted normals via Three.js r128 BufferGeometry and stitch the seam.
export function computeSmoothNormals(
  positions: Float32Array,
  indices: Uint16Array,
  out: Float32Array,
): void {
  const geometry = new BufferGeometry();
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(out, 3));
  geometry.computeVertexNormals();
  stitchSeamColumns(out);
}

// Smooth, seam-stitched normals of the undeformed rest pose (for rest-pose OBJ export).
export function computeRestNormals(buffers: Pick<MeshBuffers, 'restPos' | 'indices'>): Float32Array {
  const out = new Float32Array(VERT_COUNT * 3);
  computeSmoothNormals(buffers.restPos, buffers.indices, out);
  return out;
}
