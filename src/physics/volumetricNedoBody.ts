// Opt-In Volumetric Tetrahedral NeDO Stable Neo-Hookean Soft-Tissue Solver (Phase 3 Slice S8).
// Procedurally constructs a watertight multi-shell Kuhn-split tetrahedral lattice directly over
// BioMorph's (u, theta) rest surface (zero external scan assets, 100% det(D_m) > 0, 100:1 core/adipose
// stiffness layering, true Poisson volume conservation J ~ 1, and cloth/pointer force coupling).
import { computeSmoothNormals } from '../anatomy/normals';
import { SEG_U, SEG_V, VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import { updateVertexColors } from '../anatomy/vertexColors';
import { clamp, lerp } from '../core/math';
import type { AnatomyState, PartId, PhysicsState, ViewMode } from '../state/studioState';
import type { SoftBodyInteractionInput, SoftBodyStepPeaks } from './softBodySolver';

export const VOL_U_RINGS = 22; // 22 axial slices spanning j = 4..88 of SEG_U = 92 (exact step 4)
export const VOL_V_COLS = 28; // Divides SEG_V = 84 cleanly (exact step 3, even sagittal symmetry)
export const VOL_R_SHELLS = 3; // Core r=0.22, Mid r=0.62, Outer skin r=1.00

const KUHN_TETS: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 3, 7],
  [0, 1, 5, 7],
  [0, 2, 3, 7],
  [0, 2, 6, 7],
  [0, 4, 5, 7],
  [0, 4, 6, 7],
];

export interface VolumetricTetMesh {
  readonly part: PartId;
  readonly nodeCount: number;
  readonly tetCount: number;
  readonly positions: Float32Array;
  readonly restPos: Float32Array;
  readonly prevPos: Float32Array;
  readonly velocities: Float32Array;
  readonly nodalMass: Float32Array;
  readonly pinned: Uint8Array;
  readonly mirrorNode: Int32Array;
  readonly centerLineX: number;
  /** Mapped skin row j indices per axial ring `ju` in `0..VOL_U_RINGS-1`. */
  readonly ringJ: Int32Array;
  /** Tet vertex indices `[t0, t1, t2, t3]` * tetCount. */
  readonly tetIndices: Uint32Array;
  /** Inverse rest shape matrix `D_m^{-1}` column-major 3x3 * tetCount. */
  readonly dmInv: Float32Array;
  /** Strictly positive signed rest volumes `det(D_m) / 6` * tetCount. */
  readonly restVolumes: Float32Array;
  /** Normalized Young's modulus weight per tet (100:1 inner core vs outer adipose). */
  readonly stiffnessWeight: Float32Array;
  /** Per-outer-node mean anatomical compliance `[0..1]`. */
  readonly nodeCompliance: Float32Array;
}

function det3Columns(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  return (
    ax * (by * cz - bz * cy) +
    ay * (bz * cx - bx * cz) +
    az * (bx * cy - by * cx)
  );
}

/** Builds a clean-room multi-shell Kuhn tetrahedral mesh inside BioMorph's `(u, theta)` surface. */
export function buildVolumetricTetMesh(
  body: Pick<MeshBuffers, 'restPos' | 'compliance'>,
  part: PartId,
  anatomy: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>,
): VolumetricTetMesh {
  const stride = SEG_V + 1;
  const ringJ = new Int32Array(VOL_U_RINGS);
  for (let ju = 0; ju < VOL_U_RINGS; ju++) {
    ringJ[ju] = clamp(4 + ju * 4, 2, SEG_U - 2);
  }

  const nodeCount = VOL_R_SHELLS * VOL_U_RINGS * VOL_V_COLS;
  const positions = new Float32Array(nodeCount * 3);
  const restPos = new Float32Array(nodeCount * 3);
  const prevPos = new Float32Array(nodeCount * 3);
  const velocities = new Float32Array(nodeCount * 3);
  const nodalMass = new Float32Array(nodeCount);
  const pinned = new Uint8Array(nodeCount);
  const mirrorNode = new Int32Array(nodeCount);
  const nodeCompliance = new Float32Array(nodeCount);
  const centerLineX = (anatomy.chestOffsetX || 0) * anatomy.girth;

  const nodeIdx = (ir: number, ju: number, iv: number): number =>
    (ir * VOL_U_RINGS + ju) * VOL_V_COLS + (((iv % VOL_V_COLS) + VOL_V_COLS) % VOL_V_COLS);

  const shellFracs = [0.22, 0.62, 1.0];

  for (let ju = 0; ju < VOL_U_RINGS; ju++) {
    const j = ringJ[ju]!;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let iv = 0; iv < VOL_V_COLS; iv++) {
      const i = iv * 3;
      const b3 = (j * stride + i) * 3;
      sumX += body.restPos[b3]!;
      sumY += body.restPos[b3 + 1]!;
      sumZ += body.restPos[b3 + 2]!;
    }
    const cx = Math.abs(sumX / VOL_V_COLS - centerLineX) < 1e-6 ? centerLineX : sumX / VOL_V_COLS;
    const cy = sumY / VOL_V_COLS;
    const cz = sumZ / VOL_V_COLS;

    for (let iv = 0; iv < VOL_V_COLS; iv++) {
      const i = iv * 3;
      const bIdx = j * stride + i;
      const b3 = bIdx * 3;
      const sx = body.restPos[b3]!;
      const sy = body.restPos[b3 + 1]!;
      const sz = body.restPos[b3 + 2]!;
      const comp = body.compliance[bIdx]!;
      const ivMir = (VOL_V_COLS - iv) % VOL_V_COLS;

      for (let ir = 0; ir < VOL_R_SHELLS; ir++) {
        const r = shellFracs[ir]!;
        const n = nodeIdx(ir, ju, iv);
        const n3 = n * 3;
        const px = cx + (sx - cx) * r;
        const py = cy + (sy - cy) * r;
        const pz = cz + (sz - cz) * r;

        restPos[n3] = px;
        restPos[n3 + 1] = py;
        restPos[n3 + 2] = pz;
        positions[n3] = px;
        positions[n3 + 1] = py;
        positions[n3 + 2] = pz;
        prevPos[n3] = px;
        prevPos[n3 + 1] = py;
        prevPos[n3 + 2] = pz;

        nodeCompliance[n] = ir === 0 ? 0 : ir === 1 ? comp * 0.45 : comp;
        pinned[n] = ir === 0 || (ir === 2 && comp < 0.08) ? 1 : 0;
        mirrorNode[n] = nodeIdx(ir, ju, ivMir);
      }
    }
  }

  // Generate 6 Kuhn tetrahedra per radial prism cell and guarantee det(D_m) > 0
  const maxPrisms = (VOL_R_SHELLS - 1) * (VOL_U_RINGS - 1) * VOL_V_COLS;
  const tetTmpIdx = new Uint32Array(maxPrisms * 6 * 4);
  const dmInvTmp = new Float32Array(maxPrisms * 6 * 9);
  const volTmp = new Float32Array(maxPrisms * 6);
  const stiffTmp = new Float32Array(maxPrisms * 6);
  let tetCount = 0;

  for (let ir = 0; ir < VOL_R_SHELLS - 1; ir++) {
    for (let ju = 0; ju < VOL_U_RINGS - 1; ju++) {
      for (let iv = 0; iv < VOL_V_COLS; iv++) {
        const ivNext = (iv + 1) % VOL_V_COLS;
        const cornerNodes = [
          nodeIdx(ir, ju, iv), // 0: (0,0,0)
          nodeIdx(ir + 1, ju, iv), // 1: (1,0,0)
          nodeIdx(ir, ju + 1, iv), // 2: (0,1,0)
          nodeIdx(ir + 1, ju + 1, iv), // 3: (1,1,0)
          nodeIdx(ir, ju, ivNext), // 4: (0,0,1)
          nodeIdx(ir + 1, ju, ivNext), // 5: (1,0,1)
          nodeIdx(ir, ju + 1, ivNext), // 6: (0,1,1)
          nodeIdx(ir + 1, ju + 1, ivNext), // 7: (1,1,1)
        ];

        for (const kuhn of KUHN_TETS) {
          let i0 = cornerNodes[kuhn[0]]!;
          let i1 = cornerNodes[kuhn[1]]!;
          let i2 = cornerNodes[kuhn[2]]!;
          let i3 = cornerNodes[kuhn[3]]!;

          const p0x = restPos[i0 * 3]!;
          const p0y = restPos[i0 * 3 + 1]!;
          const p0z = restPos[i0 * 3 + 2]!;
          const e1x = restPos[i1 * 3]! - p0x;
          const e1y = restPos[i1 * 3 + 1]! - p0y;
          const e1z = restPos[i1 * 3 + 2]! - p0z;
          let e2x = restPos[i2 * 3]! - p0x;
          let e2y = restPos[i2 * 3 + 1]! - p0y;
          let e2z = restPos[i2 * 3 + 2]! - p0z;
          let e3x = restPos[i3 * 3]! - p0x;
          let e3y = restPos[i3 * 3 + 1]! - p0y;
          let e3z = restPos[i3 * 3 + 2]! - p0z;

          let det = det3Columns(e1x, e1y, e1z, e2x, e2y, e2z, e3x, e3y, e3z);
          if (det < 0) {
            const tmp = i2;
            i2 = i3;
            i3 = tmp;
            e2x = restPos[i2 * 3]! - p0x;
            e2y = restPos[i2 * 3 + 1]! - p0y;
            e2z = restPos[i2 * 3 + 2]! - p0z;
            e3x = restPos[i3 * 3]! - p0x;
            e3y = restPos[i3 * 3 + 1]! - p0y;
            e3z = restPos[i3 * 3 + 2]! - p0z;
            det = -det;
          }
          if (det <= 6e-9) continue;

          const invDet = 1 / det;
          // Matrix inverse of column matrix Dm = [e1, e2, e3]
          const c00 = e2y * e3z - e2z * e3y;
          const c01 = e3x * e2z - e2x * e3z;
          const c02 = e2x * e3y - e2y * e3x;
          const c10 = e3y * e1z - e1y * e3z;
          const c11 = e1x * e3z - e3x * e1z;
          const c12 = e3x * e1y - e1x * e3y;
          const c20 = e1y * e2z - e2y * e1z;
          const c21 = e2x * e1z - e1x * e2z;
          const c22 = e1x * e2y - e1y * e2x;

          const t4 = tetCount * 4;
          tetTmpIdx[t4] = i0;
          tetTmpIdx[t4 + 1] = i1;
          tetTmpIdx[t4 + 2] = i2;
          tetTmpIdx[t4 + 3] = i3;

          const d9 = tetCount * 9;
          dmInvTmp[d9] = c00 * invDet;
          dmInvTmp[d9 + 1] = c10 * invDet;
          dmInvTmp[d9 + 2] = c20 * invDet;
          dmInvTmp[d9 + 3] = c01 * invDet;
          dmInvTmp[d9 + 4] = c11 * invDet;
          dmInvTmp[d9 + 5] = c21 * invDet;
          dmInvTmp[d9 + 6] = c02 * invDet;
          dmInvTmp[d9 + 7] = c12 * invDet;
          dmInvTmp[d9 + 8] = c22 * invDet;

          const restVol = det / 6;
          volTmp[tetCount] = restVol;

          const meanComp =
            0.25 *
            (nodeCompliance[i0]! + nodeCompliance[i1]! + nodeCompliance[i2]! + nodeCompliance[i3]!);
          // 100:1 core/muscle shell stiffness vs soft compliant adipose outer shell
          const shellFactor = ir === 0 ? 100.0 : 1.0 + 4.5 * Math.max(0, 1 - meanComp);
          stiffTmp[tetCount] = shellFactor;

          const quarterMass = 1040 * restVol * 0.25;
          nodalMass[i0] = nodalMass[i0]! + quarterMass;
          nodalMass[i1] = nodalMass[i1]! + quarterMass;
          nodalMass[i2] = nodalMass[i2]! + quarterMass;
          nodalMass[i3] = nodalMass[i3]! + quarterMass;
          tetCount++;
        }
      }
    }
  }

  for (let n = 0; n < nodeCount; n++) {
    if (nodalMass[n]! <= 0) {
      pinned[n] = 1;
      nodalMass[n] = 1e-4;
    } else if (nodalMass[n]! < 1e-4) {
      nodalMass[n] = 1e-4;
    }
  }

  return {
    part,
    nodeCount,
    tetCount,
    positions,
    restPos,
    prevPos,
    velocities,
    nodalMass,
    pinned,
    mirrorNode,
    centerLineX,
    ringJ,
    tetIndices: tetTmpIdx.subarray(0, tetCount * 4),
    dmInv: dmInvTmp.subarray(0, tetCount * 9),
    restVolumes: volTmp.subarray(0, tetCount),
    stiffnessWeight: stiffTmp.subarray(0, tetCount),
    nodeCompliance,
  };
}

function solveSymTet3x3(
  h00: number,
  h11: number,
  h22: number,
  h01: number,
  h02: number,
  h12: number,
  gx: number,
  gy: number,
  gz: number,
  out: Float32Array,
): void {
  const reg = 1e-4;
  const a00 = h00 + reg;
  const a11 = h11 + reg;
  const a22 = h22 + reg;
  const c00 = a11 * a22 - h12 * h12;
  const c01 = h02 * h12 - h01 * a22;
  const c02 = h01 * h12 - h02 * a11;
  const c11 = a00 * a22 - h02 * h02;
  const c12 = h01 * h02 - a00 * h12;
  const c22 = a00 * a11 - h01 * h01;
  const det = a00 * c00 + h01 * c01 + h02 * c02;
  if (Math.abs(det) < 1e-12) {
    out[0] = -gx / Math.max(a00, 1e-3);
    out[1] = -gy / Math.max(a11, 1e-3);
    out[2] = -gz / Math.max(a22, 1e-3);
    return;
  }
  const invDet = 1 / det;
  out[0] = -(c00 * gx + c01 * gy + c02 * gz) * invDet;
  out[1] = -(c01 * gx + c11 * gy + c12 * gz) * invDet;
  out[2] = -(c02 * gx + c12 * gy + c22 * gz) * invDet;
}

/**
 * Evaluates & steps the 3D Stable Neo-Hookean tetrahedral solver using VBD block Newton iterations,
 * projects outer shell displacements onto BioMorph's `VERT_COUNT = 7905` surface, and updates
 * smooth normals & Stress Map colors.
 */
export class VolumetricNedoBodySolver {
  private mesh: VolumetricTetMesh | null = null;
  private meshKey = '';
  private grad = new Float32Array(0);
  private diagH = new Float32Array(0);
  private xTilde = new Float32Array(0);
  private surfaceForces = new Float32Array(0);
  private readonly tmpDx = new Float32Array(3);

  public getTetMesh(): VolumetricTetMesh | null {
    return this.mesh;
  }

  public syncAnatomy(
    body: Pick<MeshBuffers, 'restPos' | 'compliance'>,
    part: PartId,
    anatomy: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>,
    forceRebuild = false,
  ): VolumetricTetMesh {
    const key = `${part}:${anatomy.chestOffsetX.toFixed(4)}:${anatomy.girth.toFixed(4)}`;
    if (!forceRebuild && this.mesh && this.meshKey === key) {
      return this.mesh;
    }
    this.mesh = buildVolumetricTetMesh(body, part, anatomy);
    this.meshKey = key;
    const N = this.mesh.nodeCount;
    if (this.grad.length < N * 3) {
      this.grad = new Float32Array(N * 3);
      this.diagH = new Float32Array(N * 6);
      this.xTilde = new Float32Array(N * 3);
      this.surfaceForces = new Float32Array(N * 3);
    }
    return this.mesh;
  }

  public settle(): void {
    if (!this.mesh) return;
    this.mesh.positions.set(this.mesh.restPos);
    this.mesh.prevPos.set(this.mesh.restPos);
    this.mesh.velocities.fill(0);
  }

  public step(
    body: MeshBuffers,
    part: PartId,
    dt: number,
    params: {
      readonly physics: Readonly<PhysicsState>;
      readonly anatomy: Readonly<AnatomyState>;
      readonly viewMode: ViewMode;
      readonly baseHex: string;
      readonly clothReactionForces?: Float32Array;
      readonly symmetricBody?: boolean;
    },
    interaction?: SoftBodyInteractionInput,
  ): SoftBodyStepPeaks {
    const tet = this.syncAnatomy(body, part, params.anatomy);
    const N = tet.nodeCount;
    const T = tet.tetCount;
    const pos = tet.positions;
    const rest = tet.restPos;
    const vel = tet.velocities;
    const mass = tet.nodalMass;
    const pinned = tet.pinned;
    const grad = this.grad;
    const diagH = this.diagH;
    const xTilde = this.xTilde;
    const surfF = this.surfaceForces;

    const clampedDt = clamp(dt, 0.001, 0.03);
    const substeps = 2;
    const subDt = clampedDt / substeps;
    const invDt2 = 1 / (subDt * subDt);
    const damp = Math.exp(-clamp(params.physics.damping, 0.05, 1.0) * 10.0 * subDt);

    // Young's modulus E scaled by UI stiffness (`140 -> ~45 kPa` adipose, `100x` deep muscle/fascia core)
    const youngsBase = clamp(params.physics.stiffness, 10, 600) * 320.0;
    const nu = clamp(params.physics.poisson, 0.0, 0.492);
    const muNorm = 1 / (2 * (1 + nu));
    const lamNorm = nu / ((1 + nu) * (1 - 2 * nu));
    const gAcc = 9.81 * params.physics.gravity;

    // Accumulate outer-shell surface forces from pointer interaction + cloth reaction
    surfF.fill(0);
    const outerStart = (VOL_R_SHELLS - 1) * VOL_U_RINGS * VOL_V_COLS;
    const isTouching = Boolean(interaction?.active && interaction.tool !== 'orbit');
    const hitX = interaction?.hitPoint.x ?? 0;
    const hitY = interaction?.hitPoint.y ?? 0;
    const hitZ = interaction?.hitPoint.z ?? 0;
    const hnx = interaction?.hitNormal.x ?? 0;
    const hny = interaction?.hitNormal.y ?? 0;
    const hnz = interaction?.hitNormal.z ?? 1;
    const r2 = Math.max(1e-4, params.physics.radius * params.physics.radius);
    const grabDx = (interaction?.grabTargetPoint.x ?? 0) - (interaction?.grabStartPoint.x ?? 0);
    const grabDy = (interaction?.grabTargetPoint.y ?? 0) - (interaction?.grabStartPoint.y ?? 0);
    const grabDz = (interaction?.grabTargetPoint.z ?? 0) - (interaction?.grabStartPoint.z ?? 0);

    let maxForce = 0;
    const stride = SEG_V + 1;
    const react = params.clothReactionForces;

    for (let ju = 0; ju < VOL_U_RINGS; ju++) {
      const j = tet.ringJ[ju]!;
      for (let iv = 0; iv < VOL_V_COLS; iv++) {
        const n = outerStart + ju * VOL_V_COLS + iv;
        if (pinned[n] !== 0) continue;
        const n3 = n * 3;
        let fx = 0;
        let fy = 0;
        let fz = 0;

        if (react !== undefined) {
          const bIdx = j * stride + iv * 3;
          const b3 = bIdx * 3;
          fx += react[b3]! * 22.0;
          fy += react[b3 + 1]! * 22.0;
          fz += react[b3 + 2]! * 22.0;
        }

        if (isTouching && interaction) {
          const px = pos[n3]!;
          const py = pos[n3 + 1]!;
          const pz = pos[n3 + 2]!;
          const dx = px - hitX;
          const dy = py - hitY;
          const dz = pz - hitZ;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < r2 * 2.4) {
            const w = Math.exp(-d2 / (2 * r2 * 0.36));
            const effGain = params.physics.force * (0.35 + 0.65 * tet.nodeCompliance[n]!);
            if (interaction.tool === 'grab') {
              const gMag = 42.0 * effGain * w;
              fx += grabDx * gMag;
              fy += grabDy * gMag;
              fz += grabDz * gMag;
              maxForce = Math.max(maxForce, Math.hypot(grabDx, grabDy, grabDz) * gMag);
            } else {
              const pMag = (interaction.tool === 'pressure' ? 36.0 : 25.0) * effGain * w;
              fx -= hnx * pMag;
              fy -= hny * pMag;
              fz -= hnz * pMag;
              maxForce = Math.max(maxForce, pMag);
            }
          }
        }

        surfF[n3] = fx;
        surfF[n3 + 1] = fy;
        surfF[n3 + 2] = fz;
      }
    }

    const tetIndices = tet.tetIndices;
    const dmInv = tet.dmInv;
    const restVol = tet.restVolumes;
    const stiffW = tet.stiffnessWeight;

    for (let sub = 0; sub < substeps; sub++) {
      tet.prevPos.set(pos);
      for (let n = 0; n < N; n++) {
        const n3 = n * 3;
        if (pinned[n] !== 0) {
          xTilde[n3] = rest[n3]!;
          xTilde[n3 + 1] = rest[n3 + 1]!;
          xTilde[n3 + 2] = rest[n3 + 2]!;
          pos[n3] = rest[n3]!;
          pos[n3 + 1] = rest[n3 + 1]!;
          pos[n3 + 2] = rest[n3 + 2]!;
        } else {
          xTilde[n3] = pos[n3]! + vel[n3]! * subDt * damp;
          xTilde[n3 + 1] = pos[n3 + 1]! + vel[n3 + 1]! * subDt * damp;
          xTilde[n3 + 2] = pos[n3 + 2]! + vel[n3 + 2]! * subDt * damp;
        }
      }

      for (let iter = 0; iter < 10; iter++) {
        for (let n = 0; n < N; n++) {
          const n3 = n * 3;
          const n6 = n * 6;
          if (pinned[n] !== 0) {
            grad[n3] = 0;
            grad[n3 + 1] = 0;
            grad[n3 + 2] = 0;
            diagH[n6] = 1;
            diagH[n6 + 1] = 1;
            diagH[n6 + 2] = 1;
            diagH[n6 + 3] = 0;
            diagH[n6 + 4] = 0;
            diagH[n6 + 5] = 0;
            continue;
          }
          const m = mass[n]!;
          const wInert = m * invDt2;
          grad[n3] = wInert * (pos[n3]! - xTilde[n3]!) - surfF[n3]!;
          grad[n3 + 1] = wInert * (pos[n3 + 1]! - xTilde[n3 + 1]!) + m * gAcc - surfF[n3 + 1]!;
          grad[n3 + 2] = wInert * (pos[n3 + 2]! - xTilde[n3 + 2]!) - surfF[n3 + 2]!;
          diagH[n6] = wInert;
          diagH[n6 + 1] = wInert;
          diagH[n6 + 2] = wInert;
          diagH[n6 + 3] = 0;
          diagH[n6 + 4] = 0;
          diagH[n6 + 5] = 0;
        }

        // Stable Neo-Hookean TetEnergy + Gauss-Newton positive-definite block diagonal Hessian
        for (let t = 0; t < T; t++) {
          const t4 = t * 4;
          const d9 = t * 9;
          const i0 = tetIndices[t4]!;
          const i1 = tetIndices[t4 + 1]!;
          const i2 = tetIndices[t4 + 2]!;
          const i3 = tetIndices[t4 + 3]!;
          const p0 = i0 * 3;
          const p1 = i1 * 3;
          const p2 = i2 * 3;
          const p3 = i3 * 3;

          const x0 = pos[p0]!;
          const y0 = pos[p0 + 1]!;
          const z0 = pos[p0 + 2]!;
          const s1x = pos[p1]! - x0;
          const s1y = pos[p1 + 1]! - y0;
          const s1z = pos[p1 + 2]! - z0;
          const s2x = pos[p2]! - x0;
          const s2y = pos[p2 + 1]! - y0;
          const s2z = pos[p2 + 2]! - z0;
          const s3x = pos[p3]! - x0;
          const s3y = pos[p3 + 1]! - y0;
          const s3z = pos[p3 + 2]! - z0;

          const b00 = dmInv[d9]!;
          const b01 = dmInv[d9 + 3]!;
          const b02 = dmInv[d9 + 6]!;
          const b10 = dmInv[d9 + 1]!;
          const b11 = dmInv[d9 + 4]!;
          const b12 = dmInv[d9 + 7]!;
          const b20 = dmInv[d9 + 2]!;
          const b21 = dmInv[d9 + 5]!;
          const b22 = dmInv[d9 + 8]!;

          // F = [s1, s2, s3] * Dm^{-1}
          const f0x = s1x * b00 + s2x * b10 + s3x * b20;
          const f0y = s1y * b00 + s2y * b10 + s3y * b20;
          const f0z = s1z * b00 + s2z * b10 + s3z * b20;
          const f1x = s1x * b01 + s2x * b11 + s3x * b21;
          const f1y = s1y * b01 + s2y * b11 + s3y * b21;
          const f1z = s1z * b01 + s2z * b11 + s3z * b21;
          const f2x = s1x * b02 + s2x * b12 + s3x * b22;
          const f2y = s1y * b02 + s2y * b12 + s3y * b22;
          const f2z = s1z * b02 + s2z * b12 + s3z * b22;

          // Cofactor columns cof(F) = [f1 x f2, f2 x f0, f0 x f1]
          const c0x = f1y * f2z - f1z * f2y;
          const c0y = f1z * f2x - f1x * f2z;
          const c0z = f1x * f2y - f1y * f2x;
          const c1x = f2y * f0z - f2z * f0y;
          const c1y = f2z * f0x - f2x * f0z;
          const c1z = f2x * f0y - f2y * f0x;
          const c2x = f0y * f1z - f0z * f1y;
          const c2y = f0z * f1x - f0x * f1z;
          const c2z = f0x * f1y - f0y * f1x;

          const J = f0x * c0x + f0y * c0y + f0z * c0z;
          const vol = restVol[t]!;
          const eVal = youngsBase * stiffW[t]!;
          const mu = eVal * muNorm;
          const lam = eVal * lamNorm;
          const cScale = lam * (J - 1) - mu;

          // P = mu * F + cScale * cof(F)
          const p0x = vol * (mu * f0x + cScale * c0x);
          const p0y = vol * (mu * f0y + cScale * c0y);
          const p0z = vol * (mu * f0z + cScale * c0z);
          const p1x = vol * (mu * f1x + cScale * c1x);
          const p1y = vol * (mu * f1y + cScale * c1y);
          const p1z = vol * (mu * f1z + cScale * c1z);
          const p2x = vol * (mu * f2x + cScale * c2x);
          const p2y = vol * (mu * f2y + cScale * c2y);
          const p2z = vol * (mu * f2z + cScale * c2z);

          // G = P * Dm^{-T} -> [g1, g2, g3]
          const g1x = p0x * b00 + p1x * b01 + p2x * b02;
          const g1y = p0y * b00 + p1y * b01 + p2y * b02;
          const g1z = p0z * b00 + p1z * b01 + p2z * b02;
          const g2x = p0x * b10 + p1x * b11 + p2x * b12;
          const g2y = p0y * b10 + p1y * b11 + p2y * b12;
          const g2z = p0z * b10 + p1z * b11 + p2z * b12;
          const g3x = p0x * b20 + p1x * b21 + p2x * b22;
          const g3y = p0y * b20 + p1y * b21 + p2y * b22;
          const g3z = p0z * b20 + p1z * b21 + p2z * b22;

          grad[p1] = grad[p1]! + g1x;
          grad[p1 + 1] = grad[p1 + 1]! + g1y;
          grad[p1 + 2] = grad[p1 + 2]! + g1z;
          grad[p2] = grad[p2]! + g2x;
          grad[p2 + 1] = grad[p2 + 1]! + g2y;
          grad[p2 + 2] = grad[p2 + 2]! + g2z;
          grad[p3] = grad[p3]! + g3x;
          grad[p3 + 1] = grad[p3 + 1]! + g3y;
          grad[p3 + 2] = grad[p3 + 2]! + g3z;
          grad[p0] = grad[p0]! - (g1x + g2x + g3x);
          grad[p0 + 1] = grad[p0 + 1]! - (g1y + g2y + g3y);
          grad[p0 + 2] = grad[p0 + 2]! - (g1z + g2z + g3z);

          // Gauss-Newton positive diagonal Hessian blocks
          const j1x = c0x * b00 + c1x * b01 + c2x * b02;
          const j1y = c0y * b00 + c1y * b01 + c2y * b02;
          const j1z = c0z * b00 + c1z * b01 + c2z * b02;
          const j2x = c0x * b10 + c1x * b11 + c2x * b12;
          const j2y = c0y * b10 + c1y * b11 + c2y * b12;
          const j2z = c0z * b10 + c1z * b11 + c2z * b12;
          const j3x = c0x * b20 + c1x * b21 + c2x * b22;
          const j3y = c0y * b20 + c1y * b21 + c2y * b22;
          const j3z = c0z * b20 + c1z * b21 + c2z * b22;
          const j0x = -(j1x + j2x + j3x);
          const j0y = -(j1y + j2y + j3y);
          const j0z = -(j1z + j2z + j3z);

          const lamV = vol * lam;
          const mu1 = vol * mu * (b00 * b00 + b01 * b01 + b02 * b02);
          const mu2 = vol * mu * (b10 * b10 + b11 * b11 + b12 * b12);
          const mu3 = vol * mu * (b20 * b20 + b21 * b21 + b22 * b22);
          const s00 = b00 + b10 + b20;
          const s01 = b01 + b11 + b21;
          const s02 = b02 + b12 + b22;
          const mu0 = vol * mu * (s00 * s00 + s01 * s01 + s02 * s02);

          const h0 = i0 * 6;
          diagH[h0] = diagH[h0]! + mu0 + lamV * j0x * j0x;
          diagH[h0 + 1] = diagH[h0 + 1]! + mu0 + lamV * j0y * j0y;
          diagH[h0 + 2] = diagH[h0 + 2]! + mu0 + lamV * j0z * j0z;
          diagH[h0 + 3] = diagH[h0 + 3]! + lamV * j0x * j0y;
          diagH[h0 + 4] = diagH[h0 + 4]! + lamV * j0x * j0z;
          diagH[h0 + 5] = diagH[h0 + 5]! + lamV * j0y * j0z;

          const h1 = i1 * 6;
          diagH[h1] = diagH[h1]! + mu1 + lamV * j1x * j1x;
          diagH[h1 + 1] = diagH[h1 + 1]! + mu1 + lamV * j1y * j1y;
          diagH[h1 + 2] = diagH[h1 + 2]! + mu1 + lamV * j1z * j1z;
          diagH[h1 + 3] = diagH[h1 + 3]! + lamV * j1x * j1y;
          diagH[h1 + 4] = diagH[h1 + 4]! + lamV * j1x * j1z;
          diagH[h1 + 5] = diagH[h1 + 5]! + lamV * j1y * j1z;

          const h2 = i2 * 6;
          diagH[h2] = diagH[h2]! + mu2 + lamV * j2x * j2x;
          diagH[h2 + 1] = diagH[h2 + 1]! + mu2 + lamV * j2y * j2y;
          diagH[h2 + 2] = diagH[h2 + 2]! + mu2 + lamV * j2z * j2z;
          diagH[h2 + 3] = diagH[h2 + 3]! + lamV * j2x * j2y;
          diagH[h2 + 4] = diagH[h2 + 4]! + lamV * j2x * j2z;
          diagH[h2 + 5] = diagH[h2 + 5]! + lamV * j2y * j2z;

          const h3 = i3 * 6;
          diagH[h3] = diagH[h3]! + mu3 + lamV * j3x * j3x;
          diagH[h3 + 1] = diagH[h3 + 1]! + mu3 + lamV * j3y * j3y;
          diagH[h3 + 2] = diagH[h3 + 2]! + mu3 + lamV * j3z * j3z;
          diagH[h3 + 3] = diagH[h3 + 3]! + lamV * j3x * j3y;
          diagH[h3 + 4] = diagH[h3 + 4]! + lamV * j3x * j3z;
          diagH[h3 + 5] = diagH[h3 + 5]! + lamV * j3y * j3z;
        }

        const tmpDx = this.tmpDx;
        for (let n = 0; n < N; n++) {
          if (pinned[n] !== 0) continue;
          const n3 = n * 3;
          const n6 = n * 6;
          solveSymTet3x3(
            diagH[n6]!,
            diagH[n6 + 1]!,
            diagH[n6 + 2]!,
            diagH[n6 + 3]!,
            diagH[n6 + 4]!,
            diagH[n6 + 5]!,
            grad[n3]!,
            grad[n3 + 1]!,
            grad[n3 + 2]!,
            tmpDx,
          );
          let dx = tmpDx[0]! * 0.42;
          let dy = tmpDx[1]! * 0.42;
          let dz = tmpDx[2]! * 0.42;
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (len > 0.008) {
            const sc = 0.008 / len;
            dx *= sc;
            dy *= sc;
            dz *= sc;
          }
          pos[n3] = pos[n3]! + dx;
          pos[n3 + 1] = pos[n3 + 1]! + dy;
          pos[n3 + 2] = pos[n3 + 2]! + dz;
        }
      }

      for (let n = 0; n < N; n++) {
        if (pinned[n] !== 0) continue;
        const n3 = n * 3;
        vel[n3] = ((pos[n3]! - tet.prevPos[n3]!) / subDt) * 0.96;
        vel[n3 + 1] = ((pos[n3 + 1]! - tet.prevPos[n3 + 1]!) / subDt) * 0.96;
        vel[n3 + 2] = ((pos[n3 + 2]! - tet.prevPos[n3 + 2]!) / subDt) * 0.96;
      }

      if (params.symmetricBody) {
        const cx = tet.centerLineX;
        const twoCx = 2 * cx;
        for (let n = 0; n < N; n++) {
          const m = tet.mirrorNode[n]!;
          if (m < n) continue;
          const n3 = n * 3;
          if (m === n) {
            pos[n3] = cx;
            vel[n3] = 0;
          } else {
            const m3 = m * 3;
            const ax = 0.5 * (pos[n3]! + (twoCx - pos[m3]!));
            const ay = 0.5 * (pos[n3 + 1]! + pos[m3 + 1]!);
            const az = 0.5 * (pos[n3 + 2]! + pos[m3 + 2]!);
            pos[n3] = ax;
            pos[n3 + 1] = ay;
            pos[n3 + 2] = az;
            pos[m3] = twoCx - ax;
            pos[m3 + 1] = ay;
            pos[m3 + 2] = az;

            const vx = 0.5 * (vel[n3]! - vel[m3]!);
            const vy = 0.5 * (vel[n3 + 1]! + vel[m3 + 1]!);
            const vz = 0.5 * (vel[n3 + 2]! + vel[m3 + 2]!);
            vel[n3] = vx;
            vel[n3 + 1] = vy;
            vel[n3 + 2] = vz;
            vel[m3] = -vx;
            vel[m3 + 1] = vy;
            vel[m3 + 2] = vz;
          }
        }
      }
    }

    // Interpolate outer shell displacement onto all VERT_COUNT = 7905 BioMorph surface vertices
    const nodeIdxOuter = (ju: number, iv: number): number =>
      outerStart + ju * VOL_V_COLS + (((iv % VOL_V_COLS) + VOL_V_COLS) % VOL_V_COLS);

    let maxDisp = 0;
    const jFirst = tet.ringJ[0]!;
    const jLast = tet.ringJ[VOL_U_RINGS - 1]!;

    for (let j = 0; j <= SEG_U; j++) {
      let ju0 = 0;
      let ju1 = 0;
      let tu = 0;
      let poleFade = 1;
      if (j <= jFirst) {
        ju0 = 0;
        ju1 = 0;
        poleFade = j / Math.max(1, jFirst);
      } else if (j >= jLast) {
        ju0 = VOL_U_RINGS - 1;
        ju1 = VOL_U_RINGS - 1;
        poleFade = (SEG_U - j) / Math.max(1, SEG_U - jLast);
      } else {
        const fu = (j - jFirst) / 4;
        ju0 = clamp(Math.floor(fu), 0, VOL_U_RINGS - 2);
        ju1 = ju0 + 1;
        tu = fu - ju0;
      }

      const row = j * stride;
      for (let i = 0; i < SEG_V; i++) {
        const fv = i / 3;
        const iv0 = Math.floor(fv) % VOL_V_COLS;
        const iv1 = (iv0 + 1) % VOL_V_COLS;
        const tv = fv - Math.floor(fv);

        const n00 = nodeIdxOuter(ju0, iv0) * 3;
        const n01 = nodeIdxOuter(ju0, iv1) * 3;
        const n10 = nodeIdxOuter(ju1, iv0) * 3;
        const n11 = nodeIdxOuter(ju1, iv1) * 3;

        const d00x = pos[n00]! - rest[n00]!;
        const d00y = pos[n00 + 1]! - rest[n00 + 1]!;
        const d00z = pos[n00 + 2]! - rest[n00 + 2]!;
        const d01x = pos[n01]! - rest[n01]!;
        const d01y = pos[n01 + 1]! - rest[n01 + 1]!;
        const d01z = pos[n01 + 2]! - rest[n01 + 2]!;
        const d10x = pos[n10]! - rest[n10]!;
        const d10y = pos[n10 + 1]! - rest[n10 + 1]!;
        const d10z = pos[n10 + 2]! - rest[n10 + 2]!;
        const d11x = pos[n11]! - rest[n11]!;
        const d11y = pos[n11 + 1]! - rest[n11 + 1]!;
        const d11z = pos[n11 + 2]! - rest[n11 + 2]!;

        const dx = lerp(lerp(d00x, d01x, tv), lerp(d10x, d11x, tv), tu) * poleFade;
        const dy = lerp(lerp(d00y, d01y, tv), lerp(d10y, d11y, tv), tu) * poleFade;
        const dz = lerp(lerp(d00z, d01z, tv), lerp(d10z, d11z, tv), tu) * poleFade;

        const bIdx = row + i;
        const b3 = bIdx * 3;
        const prevBx = body.positions[b3]!;
        const prevBy = body.positions[b3 + 1]!;
        const prevBz = body.positions[b3 + 2]!;
        const nextBx = body.restPos[b3]! + dx;
        const nextBy = body.restPos[b3 + 1]! + dy;
        const nextBz = body.restPos[b3 + 2]! + dz;
        body.positions[b3] = nextBx;
        body.positions[b3 + 1] = nextBy;
        body.positions[b3 + 2] = nextBz;
        body.velocities[b3] = (nextBx - prevBx) / clampedDt;
        body.velocities[b3 + 1] = (nextBy - prevBy) / clampedDt;
        body.velocities[b3 + 2] = (nextBz - prevBz) / clampedDt;

        const dMag = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dMag > maxDisp) maxDisp = dMag;
      }

      // Sync closing seam column i = SEG_V with i = 0
      const i0 = row * 3;
      const iEnd = (row + SEG_V) * 3;
      body.positions[iEnd] = body.positions[i0]!;
      body.positions[iEnd + 1] = body.positions[i0 + 1]!;
      body.positions[iEnd + 2] = body.positions[i0 + 2]!;
      body.velocities[iEnd] = body.velocities[i0]!;
      body.velocities[iEnd + 1] = body.velocities[i0 + 1]!;
      body.velocities[iEnd + 2] = body.velocities[i0 + 2]!;
    }

    computeSmoothNormals(body.positions, body.indices, body.normals);
    if (params.viewMode === 'heatmap') {
      updateVertexColors(body, params.baseHex, params.viewMode);
    }

    return {
      peakDispMm: maxDisp * 1000,
      peakPressureKPa: lerp(interaction?.prevPeakPressureKPa ?? 0, maxForce * 0.42, 0.25),
    };
  }
}

export function clearVolumetricBodyState(body: Pick<MeshBuffers, 'clothPressure'>): void {
  if (body.clothPressure.length === VERT_COUNT) {
    body.clothPressure.fill(0);
  }
}
