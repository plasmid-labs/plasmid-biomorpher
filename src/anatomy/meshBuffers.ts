// Shared mesh buffer contract for Phase 2 (index.html §6 "Parametric anatomical mesh topology").
// Anatomy (S2) fills these buffers, physics (S3) and fluids (S4) step them, I/O (S5) exports them and
// rendering (S6/S7) wraps them in a THREE.BufferGeometry. One instance is created per studio and passed
// explicitly; no module keeps its own copy.

export const SEG_U = 92; // Vertical rings (pole to pole)
export const SEG_V = 84; // Circumferential columns (posterior spine wrap)
export const VERT_COUNT = (SEG_U + 1) * (SEG_V + 1);

export interface MeshBuffers {
  /** Live (deformed) positions, xyz per vertex. */
  readonly positions: Float32Array;
  /** Rest pose from the anatomy evaluator, xyz per vertex. */
  readonly restPos: Float32Array;
  readonly velocities: Float32Array;
  /** Symmetric Jacobi shear displacement scratch buffer (physics). */
  readonly dispBuf: Float32Array;
  /** Edge-constraint correction scratch buffer (physics). */
  readonly edgeCorrBuf: Float32Array;
  /** Seam-stitched smooth vertex normals of the live positions, xyz per vertex. */
  readonly normals: Float32Array;
  /** uv per vertex: (i / SEG_V, j / SEG_U). */
  readonly uvs: Float32Array;
  /** Linear-space vertex colours, rgb per vertex. */
  readonly colors: Float32Array;
  readonly compliance: Float32Array;
  readonly shadeMod: Float32Array;
  readonly areolaMask: Float32Array;
  /** -1 left breast, +1 right breast, 0 other. */
  readonly chestSide: Int8Array;
  /** Triangle indices, outward CCW, diagonals mirrored across i = SEG_V / 2. */
  readonly indices: Uint16Array;
  /** Per-vertex compressive cloth contact pressure for Stress Map heatmap visualization. */
  readonly clothPressure: Float32Array;
}

/**
 * Outward-facing CCW triangle winding with mirror-symmetric diagonals across the sagittal midline
 * (i = SEG_V / 2). Same order as index.html, which matters for normal accumulation parity.
 */
export function buildIndices(): Uint16Array {
  const indices: number[] = [];
  const halfSegV = SEG_V >> 1;
  for (let j = 0; j < SEG_U; j++) {
    for (let i = 0; i < SEG_V; i++) {
      const a = j * (SEG_V + 1) + i;
      const b = a + 1;
      const c = (j + 1) * (SEG_V + 1) + i;
      const d = c + 1;
      if (i < halfSegV) {
        indices.push(a, b, c);
        indices.push(b, d, c);
      } else {
        indices.push(a, b, d);
        indices.push(a, d, c);
      }
    }
  }
  // VERT_COUNT (7905) < 65536, so THREE.BufferGeometry.setIndex(array) also picks Uint16 in index.html.
  return Uint16Array.from(indices);
}

export function createMeshBuffers(): MeshBuffers {
  return {
    positions: new Float32Array(VERT_COUNT * 3),
    restPos: new Float32Array(VERT_COUNT * 3),
    velocities: new Float32Array(VERT_COUNT * 3),
    dispBuf: new Float32Array(VERT_COUNT * 3),
    edgeCorrBuf: new Float32Array(VERT_COUNT * 3),
    normals: new Float32Array(VERT_COUNT * 3),
    uvs: new Float32Array(VERT_COUNT * 2),
    colors: new Float32Array(VERT_COUNT * 3),
    compliance: new Float32Array(VERT_COUNT),
    shadeMod: new Float32Array(VERT_COUNT),
    areolaMask: new Float32Array(VERT_COUNT),
    chestSide: new Int8Array(VERT_COUNT),
    indices: buildIndices(),
    clothPressure: new Float32Array(VERT_COUNT),
  };
}
