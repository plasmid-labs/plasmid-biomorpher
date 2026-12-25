// Couples the hand-grab solver to the studio mesh. The solver runs on every second row and column of the
// SEG_U x SEG_V grid with the same quad diagonals, so the studio mesh is an exact subdivision of the solver's
// skin. Next to the hand the mesh is drawn on that skin, which the solver keeps clear of the fingers; the finer
// curvature of the studio mesh fades back in with distance. Pure numeric module: no DOM, no Three.js.
import { SEG_U, SEG_V, VERT_COUNT, type MeshBuffers } from '../../anatomy/meshBuffers';
import { clamp, smoothstep } from '../../core/math';
import { softAnchorY, softGravSag } from '../softBodySolver';
import { createGrabSolver, type GrabSolver } from './solver';

export const HAND_SCENE_TO_METERS = 0.34;
/** Millimetres per scene unit, at the scale where the hand and the limbs have real sizes. */
export const HAND_MM = HAND_SCENE_TO_METERS * 1000;
const COLS = SEG_V / 2;
const ROWS = SEG_U / 2;
const RESIDUAL_RATE = 14;
/** Distances from the hand (scene units) over which the finer curvature fades in. */
const DETAIL_NEAR = 0.03;
const DETAIL_FAR = 0.08;

export interface SkinPatch {
  readonly solver: GrabSolver;
  /** Gravity-settled rest position of every mesh vertex. */
  readonly rest: Float32Array;
  /** Adopts the current morphology. `reset` drops deformation; otherwise it is carried over. */
  setRest(gravity: number, reset: boolean): void;
  /** Starts from the deformation another tool left on the mesh and lets it fade out. */
  adoptMesh(): void;
  /** Writes the deformed skin into `buffers.positions`. */
  writeMesh(dt: number): void;
  /** True while a deformation left by another tool is still fading. */
  readonly fading: boolean;
}

export function createSkinPatch(buffers: MeshBuffers): SkinPatch {
  const solver = createGrabSolver({ segU: COLS, segV: ROWS, sceneToMeters: HAND_SCENE_TO_METERS, flipDiagonals: true });
  const rest = new Float32Array(VERT_COUNT * 3);
  const residual = new Float32Array(VERT_COUNT * 3);
  const lo = [0, 0, 0], hi = [0, 0, 0];
  let residualGain = 0;

  function setRest(gravity: number, reset: boolean): void {
    const { restPos, compliance } = buffers;
    const sag = softGravSag(gravity);
    for (let p = 0; p < rest.length; p += 3) {
      rest[p] = restPos[p]!;
      rest[p + 1] = softAnchorY(restPos, compliance, p, sag);
      rest[p + 2] = restPos[p + 2]!;
    }
    solver.setRestShape((u, v, out) => {
      const vertex = Math.round(v * SEG_U) * (SEG_V + 1) + Math.round(u * SEG_V);
      const p = vertex * 3;
      out[0] = rest[p]!;
      out[1] = rest[p + 1]!;
      out[2] = rest[p + 2]!;
      // Soft depth over bone: grows with compliance, but never past 40 % of the local limb radius.
      const depth = Math.min(0.018 + 0.1 * clamp(compliance[vertex]!, 0, 1), 0.4 * Math.hypot(out[0], out[2]));
      return clamp(1 - (depth - 0.018) / 0.115, 0, 1);
    }, reset);
  }

  function adoptMesh(): void {
    for (let k = 0; k < residual.length; k++) residual[k] = buffers.positions[k]! - rest[k]!;
    residualGain = 1;
  }

  /** 0 on the skin next to the hand, 1 away from it. */
  function detailWeight(x: number, y: number, z: number): number {
    const { capA, capB, capR, NCAP } = solver;
    let gap = DETAIL_FAR;
    for (let c = 0; c < NCAP; c++) {
      const o = c * 3;
      const ax = capA[o]!, ay = capA[o + 1]!, az = capA[o + 2]!;
      const ux = capB[o]! - ax, uy = capB[o + 1]! - ay, uz = capB[o + 2]! - az;
      const t = clamp(((x - ax) * ux + (y - ay) * uy + (z - az) * uz) / (ux * ux + uy * uy + uz * uz), 0, 1);
      const dx = x - ax - ux * t, dy = y - ay - uy * t, dz = z - az - uz * t;
      gap = Math.min(gap, Math.sqrt(dx * dx + dy * dy + dz * dz) - capR[c]!);
    }
    return smoothstep(DETAIL_NEAR, DETAIL_FAR, gap);
  }

  function writeMesh(dt: number): void {
    const { positions } = buffers;
    const { capA, capB, capR, NCAP, pos, rest: coarse } = solver;
    residualGain = residualGain < 0.002 ? 0 : residualGain * Math.exp(-RESIDUAL_RATE * dt);
    for (let k = 0; k < 3; k++) { lo[k] = Infinity; hi[k] = -Infinity; }
    for (let c = 0; c < NCAP; c++) for (let k = 0; k < 3; k++) {
      const a = capA[c * 3 + k]!, b = capB[c * 3 + k]!, r = capR[c]! + DETAIL_FAR;
      lo[k] = Math.min(lo[k]!, a - r, b - r);
      hi[k] = Math.max(hi[k]!, a + r, b + r);
    }
    for (let j = 0; j <= SEG_U; j++) {
      const row0 = j >> 1, row1 = row0 + (j & 1);
      for (let i = 0; i <= SEG_V; i++) {
        // Mesh vertex = middle of solver nodes a and b (the same node when both indices are even).
        const col = (i >> 1) % COLS, next = (col + 1) % COLS;
        let a = row0 * COLS + col, b = a;
        if (i & 1 && j & 1) {
          if (col < COLS / 2) { a = row0 * COLS + next; b = row1 * COLS + col; }
          else b = row1 * COLS + next;
        } else if (i & 1) b = row0 * COLS + next;
        else if (j & 1) b = row1 * COLS + col;
        a *= 3; b *= 3;
        const p = (j * (SEG_V + 1) + i) * 3;
        const x = 0.5 * (pos[a]! + pos[b]!), y = 0.5 * (pos[a + 1]! + pos[b + 1]!), z = 0.5 * (pos[a + 2]! + pos[b + 2]!);
        const inBox = x > lo[0]! && x < hi[0]! && y > lo[1]! && y < hi[1]! && z > lo[2]! && z < hi[2]!;
        const w = inBox ? detailWeight(x, y, z) : 1;
        const g = w * residualGain;
        positions[p] = x + w * (rest[p]! - 0.5 * (coarse[a]! + coarse[b]!)) + g * residual[p]!;
        positions[p + 1] = y + w * (rest[p + 1]! - 0.5 * (coarse[a + 1]! + coarse[b + 1]!)) + g * residual[p + 1]!;
        positions[p + 2] = z + w * (rest[p + 2]! - 0.5 * (coarse[a + 2]! + coarse[b + 2]!)) + g * residual[p + 2]!;
      }
    }
  }

  return {
    solver,
    rest,
    setRest,
    adoptMesh,
    writeMesh,
    get fading(): boolean { return residualGain > 0; },
  };
}
