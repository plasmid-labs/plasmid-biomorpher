// Deterministic Pure-TypeScript VBD-DAT Fallback Cloth Solver (Phase 3 Slice S3).
// Implements Implicit Euler incremental potential (inertia, gravity, membrane elasticity,
// dihedral hinge bending, StitchEnergy seams, pointer pull/poke, body (u,theta) contact + Coulomb friction,
// spatial-hash self-contact DAT, and action-reaction readout) with zero per-step heap allocations
// and zero DOM/window dependencies.
import { SEG_U, SEG_V, type MeshBuffers } from '../../anatomy/meshBuffers';
import { clamp } from '../../core/math';
import { computeClothNormals, FABRIC_PHYSICAL_PARAMS, type ClothBuffers } from '../clothBuffers';

export type ClothSolverBackend = 'webgpu' | 'cpu-vbd';

export interface ClothPullInput {
  readonly active: boolean;
  readonly tool: 'grab' | 'poke' | 'pressure';
  readonly panelId: number;
  readonly hitRestPos: readonly [number, number, number];
  readonly targetWorldPos: readonly [number, number, number];
  readonly hitNormal: readonly [number, number, number];
  readonly radius: number;
  readonly forceGain: number;
}

export interface ClothStepParams {
  readonly stiffnessScale: number;
  readonly friction: number;
  readonly iterations: number;
  readonly gravity: number;
  readonly damping?: number;
  readonly symmetricBody?: boolean;
}

export interface ClothSolverDiagnostics {
  readonly backend: ClothSolverBackend;
  readonly iterations: number;
  readonly gradRms: number;
  readonly maxSpeed: number;
  readonly minBodyGap: number;
  readonly activeContacts: number;
  readonly stepTimeMs: number;
}

const CONTACT_RADIUS = 0.0045;
const MIN_CLEARANCE = 0.0014;
const DAT_GAMMA = 0.85;
const DAT_TRUST_RADIUS = 0.0085;
const CONTACT_STIFFNESS = 7800;
const SELF_CONTACT_RADIUS = 0.0032;
const HASH_BUCKETS = 2048;

/** Solves a 3x3 symmetric positive semi-definite linear system `(H + eps I) dx = -g`. */
function solveSym3x3(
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
    const d0 = Math.max(a00, 1e-3);
    const d1 = Math.max(a11, 1e-3);
    const d2 = Math.max(a22, 1e-3);
    out[0] = -gx / d0;
    out[1] = -gy / d1;
    out[2] = -gz / d2;
    return;
  }

  const invDet = 1 / det;
  out[0] = -(c00 * gx + c01 * gy + c02 * gz) * invDet;
  out[1] = -(c01 * gx + c11 * gy + c12 * gz) * invDet;
  out[2] = -(c02 * gx + c12 * gy + c22 * gz) * invDet;
}

/** Exact closest point & barycentric weights on 3D triangle `(a, b, c)` to point `p`. */
function closestPointBaryOnTri(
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
  out: Float32Array,
): void {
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
  if (d1 <= 0 && d2 <= 0) {
    out[0] = ax;
    out[1] = ay;
    out[2] = az;
    out[3] = 1;
    out[4] = 0;
    out[5] = 0;
    return;
  }

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = bx;
    out[1] = by;
    out[2] = bz;
    out[3] = 0;
    out[4] = 1;
    out[5] = 0;
    return;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + abx * v;
    out[1] = ay + aby * v;
    out[2] = az + abz * v;
    out[3] = 1 - v;
    out[4] = v;
    out[5] = 0;
    return;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = cx;
    out[1] = cy;
    out[2] = cz;
    out[3] = 0;
    out[4] = 0;
    out[5] = 1;
    return;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[0] = ax + acx * w;
    out[1] = ay + acy * w;
    out[2] = az + acz * w;
    out[3] = 1 - w;
    out[4] = 0;
    out[5] = w;
    return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = bx + (cx - bx) * w;
    out[1] = by + (cy - by) * w;
    out[2] = bz + (cz - bz) * w;
    out[3] = 0;
    out[4] = 1 - w;
    out[5] = w;
    return;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  out[0] = ax + abx * v + acx * w;
  out[1] = ay + aby * v + acy * w;
  out[2] = az + abz * v + acz * w;
  out[3] = u;
  out[4] = v;
  out[5] = w;
}

/** Deterministic pure-TS Vertex Block Descent + Divide-and-Truncate cloth solver. */
export class VbdDatCpuSolver {
  private capacity = 0;
  private grad = new Float32Array(0);
  private diagH = new Float32Array(0);
  private xTilde = new Float32Array(0);
  private xPrevSub = new Float32Array(0);
  private pullWeights = new Float32Array(0);
  private strainSum = new Float32Array(0);
  private strainCount = new Uint16Array(0);

  // Per-vertex cached body contact manifold state
  private contactPoint = new Float32Array(0);
  private contactNormal = new Float32Array(0);
  private selfPush = new Float32Array(0);
  private hashNext = new Int32Array(0);
  private readonly hashHead = new Int32Array(HASH_BUCKETS);

  private readonly tmpDx = new Float32Array(3);
  private readonly tmpTri = new Float32Array(6);

  private ensureCapacity(vertexCount: number): void {
    if (vertexCount <= this.capacity) return;
    this.capacity = vertexCount;
    this.grad = new Float32Array(vertexCount * 3);
    this.diagH = new Float32Array(vertexCount * 6);
    this.xTilde = new Float32Array(vertexCount * 3);
    this.xPrevSub = new Float32Array(vertexCount * 3);
    this.pullWeights = new Float32Array(vertexCount);
    this.strainSum = new Float32Array(vertexCount);
    this.strainCount = new Uint16Array(vertexCount);
    this.contactPoint = new Float32Array(vertexCount * 3);
    this.contactNormal = new Float32Array(vertexCount * 3);
    this.selfPush = new Float32Array(vertexCount * 3);
    this.hashNext = new Int32Array(vertexCount);
  }

  /** Finds closest point on BioMorph's live `(SEG_U, SEG_V)` surface around warm-start `bodyHintCell`. */
  private queryVertexBodyContact(
    cloth: ClothBuffers,
    v: number,
    bodyPositions: Float32Array,
    bodyNormals: Float32Array,
    bodyIndices: Uint16Array,
  ): number {
    const v2 = v * 2;
    const v3 = v * 3;
    const pos = cloth.positions;
    const px = pos[v3]!;
    const py = pos[v3 + 1]!;
    const pz = pos[v3 + 2]!;
    const bodyStride = SEG_V + 1;

    let bestU = clamp(cloth.bodyHintCell[v2]!, 0, SEG_U);
    let bestV = ((cloth.bodyHintCell[v2 + 1]! % SEG_V) + SEG_V) % SEG_V;

    // 1. Greedy 3x3 grid vertex hill-climb to find closest mesh node in O(1)
    let bestVertD2: number;
    {
      const b0 = (bestU * bodyStride + bestV) * 3;
      const dx = px - bodyPositions[b0]!;
      const dy = py - bodyPositions[b0 + 1]!;
      const dz = pz - bodyPositions[b0 + 2]!;
      bestVertD2 = dx * dx + dy * dy + dz * dz;
    }
    for (let hop = 0; hop < 6; hop++) {
      let nextU = bestU;
      let nextV = bestV;
      for (let du = -1; du <= 1; du++) {
        const ju = bestU + du;
        if (ju < 0 || ju > SEG_U) continue;
        for (let dv = -1; dv <= 1; dv++) {
          if (du === 0 && dv === 0) continue;
          const rawV = bestV + dv;
          const iv = rawV < 0 ? rawV + SEG_V : rawV >= SEG_V ? rawV - SEG_V : rawV;
          const bIdx = (ju * bodyStride + iv) * 3;
          const dx = px - bodyPositions[bIdx]!;
          const dy = py - bodyPositions[bIdx + 1]!;
          const dz = pz - bodyPositions[bIdx + 2]!;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestVertD2) {
            bestVertD2 = d2;
            nextU = ju;
            nextV = iv;
          }
        }
      }
      if (nextU === bestU && nextV === bestV) break;
      bestU = nextU;
      bestV = nextV;
    }

    // 2. Exact closest point over only the <= 4 quads (8 triangles) sharing `(bestU, bestV)`
    const tmpTri = this.tmpTri;
    let minD2 = Infinity;
    let winTri = -1;
    let winQx = 0;
    let winQy = 0;
    let winQz = 0;
    let winB0 = 1;
    let winB1 = 0;
    let winB2 = 0;

    for (let du = -1; du <= 0; du++) {
      const ju = bestU + du;
      if (ju < 0 || ju >= SEG_U) continue;
      for (let dv = -1; dv <= 0; dv++) {
        const rawV = bestV + dv;
        const iv = rawV < 0 ? rawV + SEG_V : rawV >= SEG_V ? rawV - SEG_V : rawV;
        const qBase = (ju * SEG_V + iv) * 2;
        for (let sub = 0; sub < 2; sub++) {
          const tri = qBase + sub;
          const t3 = tri * 3;
          const ia3 = bodyIndices[t3]! * 3;
          const ib3 = bodyIndices[t3 + 1]! * 3;
          const ic3 = bodyIndices[t3 + 2]! * 3;

          closestPointBaryOnTri(
            px,
            py,
            pz,
            bodyPositions[ia3]!,
            bodyPositions[ia3 + 1]!,
            bodyPositions[ia3 + 2]!,
            bodyPositions[ib3]!,
            bodyPositions[ib3 + 1]!,
            bodyPositions[ib3 + 2]!,
            bodyPositions[ic3]!,
            bodyPositions[ic3 + 1]!,
            bodyPositions[ic3 + 2]!,
            tmpTri,
          );

          const qx = tmpTri[0]!;
          const qy = tmpTri[1]!;
          const qz = tmpTri[2]!;
          const dx = px - qx;
          const dy = py - qy;
          const dz = pz - qz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < minD2) {
            minD2 = d2;
            winTri = tri;
            winQx = qx;
            winQy = qy;
            winQz = qz;
            winB0 = tmpTri[3]!;
            winB1 = tmpTri[4]!;
            winB2 = tmpTri[5]!;
          }
        }
      }
    }

    if (winTri < 0) {
      cloth.contactBodyTri[v] = -1;
      cloth.contactGap[v] = 0.05;
      return 0.05;
    }

    cloth.bodyHintCell[v2] = bestU;
    cloth.bodyHintCell[v2 + 1] = bestV;

    const w3 = winTri * 3;
    const ia = bodyIndices[w3]!;
    const ib = bodyIndices[w3 + 1]!;
    const ic = bodyIndices[w3 + 2]!;
    const ia3 = ia * 3;
    const ib3 = ib * 3;
    const ic3 = ic * 3;

    let nx = bodyNormals[ia3]! * winB0 + bodyNormals[ib3]! * winB1 + bodyNormals[ic3]! * winB2;
    let ny =
      bodyNormals[ia3 + 1]! * winB0 + bodyNormals[ib3 + 1]! * winB1 + bodyNormals[ic3 + 1]! * winB2;
    let nz =
      bodyNormals[ia3 + 2]! * winB0 + bodyNormals[ib3 + 2]! * winB1 + bodyNormals[ic3 + 2]! * winB2;
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nLen > 1e-8) {
      const invN = 1 / nLen;
      nx *= invN;
      ny *= invN;
      nz *= invN;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    // Interpolate exact BioMorph grid `(vFrac, u)` inside this triangle (seam-free)
    const invSegU = 1 / SEG_U;
    const invSegV = 1 / SEG_V;
    const uA = ((ia / bodyStride) | 0) * invSegU;
    const uB = ((ib / bodyStride) | 0) * invSegU;
    const uC = ((ic / bodyStride) | 0) * invSegU;
    const vA = (ia % bodyStride) * invSegV;
    const vB = (ib % bodyStride) * invSegV;
    const vC = (ic % bodyStride) * invSegV;

    const bodyU = uA * winB0 + uB * winB1 + uC * winB2;
    const bodyVFrac = vA * winB0 + vB * winB1 + vC * winB2;

    cloth.contactBodyTri[v] = winTri;
    cloth.contactBary[v3] = winB0;
    cloth.contactBary[v3 + 1] = winB1;
    cloth.contactBary[v3 + 2] = winB2;
    cloth.contactBodyUV[v2] = bodyVFrac;
    cloth.contactBodyUV[v2 + 1] = bodyU;

    this.contactPoint[v3] = winQx;
    this.contactPoint[v3 + 1] = winQy;
    this.contactPoint[v3 + 2] = winQz;
    this.contactNormal[v3] = nx;
    this.contactNormal[v3 + 1] = ny;
    this.contactNormal[v3 + 2] = nz;

    const signedGap = (px - winQx) * nx + (py - winQy) * ny + (pz - winQz) * nz;
    cloth.contactGap[v] = signedGap;
    return signedGap;
  }

  /** Resolves non-adjacent cloth self-contact via order-independent spatial hash (`cellSize = 0.012 m`). */
  private resolveSelfContact(cloth: ClothBuffers): void {
    const V = cloth.vertexCount;
    const pos = cloth.positions;
    const pinned = cloth.pinned;
    const hashHead = this.hashHead;
    const hashNext = this.hashNext;
    const selfPush = this.selfPush;
    const invCell = 1 / 0.012;
    const mask = HASH_BUCKETS - 1;
    hashHead.fill(-1);
    selfPush.fill(0);

    for (let v = 0; v < V; v++) {
      const v3 = v * 3;
      const ix = Math.floor(pos[v3]! * invCell) | 0;
      const iy = Math.floor(pos[v3 + 1]! * invCell) | 0;
      const iz = Math.floor(pos[v3 + 2]! * invCell) | 0;
      const h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
      hashNext[v] = hashHead[h]!;
      hashHead[h] = v;
    }

    const twoRingSet = cloth.twoRingPairSet;
    const rSelf2 = SELF_CONTACT_RADIUS * SELF_CONTACT_RADIUS;
    for (let v = 0; v < V; v++) {
      const v3 = v * 3;
      const vx = pos[v3]!;
      const vy = pos[v3 + 1]!;
      const vz = pos[v3 + 2]!;
      const ixMin = Math.floor((vx - SELF_CONTACT_RADIUS) * invCell) | 0;
      const ixMax = Math.floor((vx + SELF_CONTACT_RADIUS) * invCell) | 0;
      const iyMin = Math.floor((vy - SELF_CONTACT_RADIUS) * invCell) | 0;
      const iyMax = Math.floor((vy + SELF_CONTACT_RADIUS) * invCell) | 0;
      const izMin = Math.floor((vz - SELF_CONTACT_RADIUS) * invCell) | 0;
      const izMax = Math.floor((vz + SELF_CONTACT_RADIUS) * invCell) | 0;

      for (let iz = izMin; iz <= izMax; iz++) {
        const hz = Math.imul(iz, 83492791);
        for (let iy = iyMin; iy <= iyMax; iy++) {
          const hyz = Math.imul(iy, 19349663) ^ hz;
          for (let ix = ixMin; ix <= ixMax; ix++) {
            const h = (Math.imul(ix, 73856093) ^ hyz) & mask;
            let other = hashHead[h]!;
            while (other >= 0) {
              if (other > v) {
                const o3 = other * 3;
                const rx = vx - pos[o3]!;
                const ry = vy - pos[o3 + 1]!;
                const rz = vz - pos[o3 + 2]!;
                const d2 = rx * rx + ry * ry + rz * rz;
                if (d2 > 1e-12 && d2 < rSelf2 && !twoRingSet.has(v * V + other)) {
                  const d = Math.sqrt(d2);
                  const push = (0.35 * (SELF_CONTACT_RADIUS - d)) / d;
                  const pinV = pinned[v] !== 0;
                  const pinO = pinned[other] !== 0;
                  if (!pinV && !pinO) {
                    selfPush[v3]! += rx * push;
                    selfPush[v3 + 1]! += ry * push;
                    selfPush[v3 + 2]! += rz * push;
                    selfPush[o3]! -= rx * push;
                    selfPush[o3 + 1]! -= ry * push;
                    selfPush[o3 + 2]! -= rz * push;
                  } else if (!pinV) {
                    selfPush[v3]! += rx * push * 2;
                    selfPush[v3 + 1]! += ry * push * 2;
                    selfPush[v3 + 2]! += rz * push * 2;
                  } else if (!pinO) {
                    selfPush[o3]! -= rx * push * 2;
                    selfPush[o3 + 1]! -= ry * push * 2;
                    selfPush[o3 + 2]! -= rz * push * 2;
                  }
                }
              }
              other = hashNext[other]!;
            }
          }
        }
      }
    }

    for (let v = 0; v < V; v++) {
      if (pinned[v] !== 0) continue;
      const v3 = v * 3;
      pos[v3] = pos[v3]! + clamp(selfPush[v3]!, -0.004, 0.004);
      pos[v3 + 1] = pos[v3 + 1]! + clamp(selfPush[v3 + 1]!, -0.004, 0.004);
      pos[v3 + 2] = pos[v3 + 2]! + clamp(selfPush[v3 + 2]!, -0.004, 0.004);
    }
  }

  /** Steps `cloth` forward by `dt` seconds against live BioMorph body buffers. */
  public step(
    cloth: ClothBuffers,
    bodyPositions: Float32Array,
    bodyNormals: Float32Array,
    bodyIndices: Uint16Array,
    dt: number,
    params: ClothStepParams,
    pull?: ClothPullInput,
  ): ClothSolverDiagnostics {
    const t0 = performance.now();
    const V = cloth.vertexCount;
    const F = cloth.triCount;
    const H = cloth.hingeCount;
    const S = cloth.stitchCount;
    this.ensureCapacity(V);

    const grad = this.grad;
    const diagH = this.diagH;
    const xTilde = this.xTilde;
    const xPrevSub = this.xPrevSub;
    const pullWeights = this.pullWeights;
    const cPt = this.contactPoint;
    const cNrm = this.contactNormal;
    const dmInv = cloth.dmInv;
    const faceArea = cloth.faceArea;
    const clothIdx = cloth.indices;
    const hingeIdx = cloth.hingeIndices;
    const hingeW = cloth.hingeWeights;
    const hingeRest = cloth.hingeRestAngles;
    const stitchIdx = cloth.stitchIndices;
    const stitchRat = cloth.stitchRatios;
    const stitchK = cloth.stitchStiffness;
    const pinned = cloth.pinned;

    const fabric = FABRIC_PHYSICAL_PARAMS[cloth.fabric];
    const clampedDt = clamp(dt, 0.001, 0.035);
    const substeps = clampedDt > 0.022 ? 2 : 1;
    const subDt = clampedDt / substeps;
    const iterPerSub = Math.max(3, Math.round(clamp(params.iterations, 4, 32) / substeps));

    const mu = fabric.stretchKe * clamp(params.stiffnessScale, 0.2, 4.5);
    const kBulk = (fabric.areaKa + fabric.stretchKe) * clamp(params.stiffnessScale, 0.2, 4.5);
    const bendScale = clamp(params.stiffnessScale, 0.2, 4.5);
    const stitchScale = clamp(params.stiffnessScale, 0.2, 4.5);
    const gAcc = 9.81 * params.gravity;
    const dampCoeff = params.damping ?? 3.2;
    const velDamp = Math.exp(-dampCoeff * subDt);

    const pullActive = Boolean(pull?.active);
    if (pullActive && pull) {
      const pullR2 = Math.max(0.0036, Math.pow(pull.radius * 0.52, 2));
      const invTwoR2 = 1 / (2 * pullR2);
      const hx = pull.hitRestPos[0];
      const hy = pull.hitRestPos[1];
      const hz = pull.hitRestPos[2];
      for (let v = 0; v < V; v++) {
        if (pull.panelId >= 0 && cloth.panelId[v] !== pull.panelId) {
          pullWeights[v] = 0;
          continue;
        }
        const v3 = v * 3;
        const dx = cloth.restPos[v3]! - hx;
        const dy = cloth.restPos[v3 + 1]! - hy;
        const dz = cloth.restPos[v3 + 2]! - hz;
        pullWeights[v] = Math.exp(-(dx * dx + dy * dy + dz * dz) * invTwoR2);
      }
    }

    const pos = cloth.positions;
    const vel = cloth.velocities;
    cloth.prevPos.set(pos);
    cloth.contactForceOnCloth.fill(0);

    let lastGradRms = 0;
    let activeContacts = 0;
    let minGap = Infinity;

    for (let sub = 0; sub < substeps; sub++) {
      xPrevSub.set(pos);

      // Pin kinematic anchors to live deformed body triangles & set inertial predictor
      for (let v = 0; v < V; v++) {
        const v3 = v * 3;
        if (pinned[v] !== 0 && cloth.pinBodyTri[v]! >= 0) {
          const t3 = cloth.pinBodyTri[v]! * 3;
          const ia = bodyIndices[t3]! * 3;
          const ib = bodyIndices[t3 + 1]! * 3;
          const ic = bodyIndices[t3 + 2]! * 3;
          const b0 = cloth.pinBodyBary[v3]!;
          const b1 = cloth.pinBodyBary[v3 + 1]!;
          const b2 = cloth.pinBodyBary[v3 + 2]!;
          const tx =
            bodyPositions[ia]! * b0 +
            bodyPositions[ib]! * b1 +
            bodyPositions[ic]! * b2 +
            cloth.pinOffset[v3]!;
          const ty =
            bodyPositions[ia + 1]! * b0 +
            bodyPositions[ib + 1]! * b1 +
            bodyPositions[ic + 1]! * b2 +
            cloth.pinOffset[v3 + 1]!;
          const tz =
            bodyPositions[ia + 2]! * b0 +
            bodyPositions[ib + 2]! * b1 +
            bodyPositions[ic + 2]! * b2 +
            cloth.pinOffset[v3 + 2]!;
          pos[v3] = tx;
          pos[v3 + 1] = ty;
          pos[v3 + 2] = tz;
          xTilde[v3] = tx;
          xTilde[v3 + 1] = ty;
          xTilde[v3 + 2] = tz;
        } else {
          xTilde[v3] = pos[v3]! + vel[v3]! * subDt * velDamp;
          xTilde[v3 + 1] = pos[v3 + 1]! + vel[v3 + 1]! * subDt * velDamp;
          xTilde[v3 + 2] = pos[v3 + 2]! + vel[v3 + 2]! * subDt * velDamp;
        }

        // Refresh contact point/normal in O(1) from live body triangle if already tracked, else run full query
        const cTri = cloth.contactBodyTri[v]!;
        if (cTri >= 0) {
          const t3 = cTri * 3;
          const ia = bodyIndices[t3]! * 3;
          const ib = bodyIndices[t3 + 1]! * 3;
          const ic = bodyIndices[t3 + 2]! * 3;
          const b0 = cloth.contactBary[v3]!;
          const b1 = cloth.contactBary[v3 + 1]!;
          const b2 = cloth.contactBary[v3 + 2]!;
          cPt[v3] = bodyPositions[ia]! * b0 + bodyPositions[ib]! * b1 + bodyPositions[ic]! * b2;
          cPt[v3 + 1] =
            bodyPositions[ia + 1]! * b0 + bodyPositions[ib + 1]! * b1 + bodyPositions[ic + 1]! * b2;
          cPt[v3 + 2] =
            bodyPositions[ia + 2]! * b0 + bodyPositions[ib + 2]! * b1 + bodyPositions[ic + 2]! * b2;
          let nx = bodyNormals[ia]! * b0 + bodyNormals[ib]! * b1 + bodyNormals[ic]! * b2;
          let ny = bodyNormals[ia + 1]! * b0 + bodyNormals[ib + 1]! * b1 + bodyNormals[ic + 1]! * b2;
          let nz = bodyNormals[ia + 2]! * b0 + bodyNormals[ib + 2]! * b1 + bodyNormals[ic + 2]! * b2;
          const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
          if (nLen > 1e-8) {
            const invN = 1 / nLen;
            nx *= invN;
            ny *= invN;
            nz *= invN;
          } else {
            nx = 0;
            ny = 0;
            nz = 1;
          }
          cNrm[v3] = nx;
          cNrm[v3 + 1] = ny;
          cNrm[v3 + 2] = nz;
        } else {
          this.queryVertexBodyContact(cloth, v, bodyPositions, bodyNormals, bodyIndices);
        }
      }

      for (let iter = 0; iter < iterPerSub; iter++) {
        grad.fill(0);
        diagH.fill(0);

        // 1. Inertia & gravity
        const invDt2 = 1 / (subDt * subDt);
        for (let v = 0; v < V; v++) {
          if (pinned[v] !== 0) continue;
          const v3 = v * 3;
          const v6 = v * 6;
          const mWet = cloth.vertexMass[v]! * (1 + 0.35 * cloth.wetness[v]!);
          const wInert = mWet * invDt2;
          grad[v3] = wInert * (pos[v3]! - xTilde[v3]!);
          grad[v3 + 1] = wInert * (pos[v3 + 1]! - xTilde[v3 + 1]!) + mWet * gAcc;
          grad[v3 + 2] = wInert * (pos[v3 + 2]! - xTilde[v3 + 2]!);
          diagH[v6] = wInert;
          diagH[v6 + 1] = wInert;
          diagH[v6 + 2] = wInert;
        }

        // 2. Triangle membrane elasticity (Neo-Hookean shell energy + Gauss-Newton diagonal Hessian)
        for (let f = 0; f < F; f++) {
          const f3 = f * 3;
          const f4 = f * 4;
          const ia = clothIdx[f3]!;
          const ib = clothIdx[f3 + 1]!;
          const ic = clothIdx[f3 + 2]!;
          const a3 = ia * 3;
          const b3 = ib * 3;
          const c3 = ic * 3;

          const ax = pos[a3]!;
          const ay = pos[a3 + 1]!;
          const az = pos[a3 + 2]!;
          const s1x = pos[b3]! - ax;
          const s1y = pos[b3 + 1]! - ay;
          const s1z = pos[b3 + 2]! - az;
          const s2x = pos[c3]! - ax;
          const s2y = pos[c3 + 1]! - ay;
          const s2z = pos[c3 + 2]! - az;

          const d00 = dmInv[f4]!;
          const d01 = dmInv[f4 + 1]!;
          const d10 = dmInv[f4 + 2]!;
          const d11 = dmInv[f4 + 3]!;

          const f0x = d00 * s1x + d10 * s2x;
          const f0y = d00 * s1y + d10 * s2y;
          const f0z = d00 * s1z + d10 * s2z;
          const f1x = d01 * s1x + d11 * s2x;
          const f1y = d01 * s1y + d11 * s2y;
          const f1z = d01 * s1z + d11 * s2z;

          const cx = f0y * f1z - f0z * f1y;
          const cy = f0z * f1x - f0x * f1z;
          const cz = f0x * f1y - f0y * f1x;
          const detSq = cx * cx + cy * cy + cz * cz;
          const jVal = Math.sqrt(detSq > 1e-20 ? detSq : 1e-20);
          const invJ = 1 / jVal;
          const nhx = cx * invJ;
          const nhy = cy * invJ;
          const nhz = cz * invJ;

          const jf0x = f1y * nhz - f1z * nhy;
          const jf0y = f1z * nhx - f1x * nhz;
          const jf0z = f1x * nhy - f1y * nhx;
          const jf1x = nhy * f0z - nhz * f0y;
          const jf1y = nhz * f0x - nhx * f0z;
          const jf1z = nhx * f0y - nhy * f0x;

          const area = faceArea[f]!;
          const jCoeff = kBulk * (jVal - 1) - mu;

          const p0x = area * (mu * f0x + jCoeff * jf0x);
          const p0y = area * (mu * f0y + jCoeff * jf0y);
          const p0z = area * (mu * f0z + jCoeff * jf0z);
          const p1x = area * (mu * f1x + jCoeff * jf1x);
          const p1y = area * (mu * f1y + jCoeff * jf1y);
          const p1z = area * (mu * f1z + jCoeff * jf1z);

          const gbx = d00 * p0x + d01 * p1x;
          const gby = d00 * p0y + d01 * p1y;
          const gbz = d00 * p0z + d01 * p1z;
          const gcx = d10 * p0x + d11 * p1x;
          const gcy = d10 * p0y + d11 * p1y;
          const gcz = d10 * p0z + d11 * p1z;

          grad[a3]! -= gbx + gcx;
          grad[a3 + 1]! -= gby + gcy;
          grad[a3 + 2]! -= gbz + gcz;
          grad[b3]! += gbx;
          grad[b3 + 1]! += gby;
          grad[b3 + 2]! += gbz;
          grad[c3]! += gcx;
          grad[c3 + 1]! += gcy;
          grad[c3 + 2]! += gcz;

          const jbx = d00 * jf0x + d01 * jf1x;
          const jby = d00 * jf0y + d01 * jf1y;
          const jbz = d00 * jf0z + d01 * jf1z;
          const jcx = d10 * jf0x + d11 * jf1x;
          const jcy = d10 * jf0y + d11 * jf1y;
          const jcz = d10 * jf0z + d11 * jf1z;
          const jax = -(jbx + jcx);
          const jay = -(jby + jcy);
          const jaz = -(jbz + jcz);

          const da0 = d00 + d10;
          const da1 = d01 + d11;
          const isoA = area * mu * (da0 * da0 + da1 * da1);
          const isoB = area * mu * (d00 * d00 + d01 * d01);
          const isoC = area * mu * (d10 * d10 + d11 * d11);
          const kArea = area * kBulk;

          const a6 = ia * 6;
          diagH[a6]! += isoA + kArea * jax * jax;
          diagH[a6 + 1]! += isoA + kArea * jay * jay;
          diagH[a6 + 2]! += isoA + kArea * jaz * jaz;
          diagH[a6 + 3]! += kArea * jax * jay;
          diagH[a6 + 4]! += kArea * jax * jaz;
          diagH[a6 + 5]! += kArea * jay * jaz;

          const b6 = ib * 6;
          diagH[b6]! += isoB + kArea * jbx * jbx;
          diagH[b6 + 1]! += isoB + kArea * jby * jby;
          diagH[b6 + 2]! += isoB + kArea * jbz * jbz;
          diagH[b6 + 3]! += kArea * jbx * jby;
          diagH[b6 + 4]! += kArea * jbx * jbz;
          diagH[b6 + 5]! += kArea * jby * jbz;

          const c6 = ic * 6;
          diagH[c6]! += isoC + kArea * jcx * jcx;
          diagH[c6 + 1]! += isoC + kArea * jcy * jcy;
          diagH[c6 + 2]! += isoC + kArea * jcz * jcz;
          diagH[c6 + 3]! += kArea * jcx * jcy;
          diagH[c6 + 4]! += kArea * jcx * jcz;
          diagH[c6 + 5]! += kArea * jcy * jcz;
        }

        // 3. Dihedral hinge bending
        for (let h = 0; h < H; h++) {
          const wH = hingeW[h]! * bendScale;
          if (wH <= 0) continue;
          const h4 = h * 4;
          const i0 = hingeIdx[h4]!;
          const i1 = hingeIdx[h4 + 1]!;
          const i2 = hingeIdx[h4 + 2]!;
          const i3 = hingeIdx[h4 + 3]!;

          const p2x = pos[i2 * 3]!;
          const p2y = pos[i2 * 3 + 1]!;
          const p2z = pos[i2 * 3 + 2]!;
          const ex = pos[i3 * 3]! - p2x;
          const ey = pos[i3 * 3 + 1]! - p2y;
          const ez = pos[i3 * 3 + 2]! - p2z;
          const eLen = Math.sqrt(ex * ex + ey * ey + ez * ez);
          if (eLen < 1e-6) continue;
          const invE = 1 / eLen;
          const tx = ex * invE;
          const ty = ey * invE;
          const tz = ez * invE;

          const a0x = pos[i0 * 3]! - p2x;
          const a0y = pos[i0 * 3 + 1]! - p2y;
          const a0z = pos[i0 * 3 + 2]! - p2z;
          const n1x = ey * a0z - ez * a0y;
          const n1y = ez * a0x - ex * a0z;
          const n1z = ex * a0y - ey * a0x;
          const n1Sq = n1x * n1x + n1y * n1y + n1z * n1z;
          if (n1Sq < 1e-14) continue;

          const b0x = pos[i1 * 3]! - p2x;
          const b0y = pos[i1 * 3 + 1]! - p2y;
          const b0z = pos[i1 * 3 + 2]! - p2z;
          const n2x = b0y * ez - b0z * ey;
          const n2y = b0z * ex - b0x * ez;
          const n2z = b0x * ey - b0y * ex;
          const n2Sq = n2x * n2x + n2y * n2y + n2z * n2z;
          if (n2Sq < 1e-14) continue;

          const invN1 = 1 / Math.sqrt(n1Sq);
          const invN2 = 1 / Math.sqrt(n2Sq);
          const u1x = n1x * invN1;
          const u1y = n1y * invN1;
          const u1z = n1z * invN1;
          const u2x = n2x * invN2;
          const u2y = n2y * invN2;
          const u2z = n2z * invN2;

          const cx = u1y * u2z - u1z * u2y;
          const cy = u1z * u2x - u1x * u2z;
          const cz = u1x * u2y - u1y * u2x;
          const theta = Math.atan2(tx * cx + ty * cy + tz * cz, u1x * u2x + u1y * u2y + u1z * u2z);
          let dTheta = theta - hingeRest[h]!;
          if (dTheta > Math.PI) dTheta -= Math.PI * 2;
          else if (dTheta < -Math.PI) dTheta += Math.PI * 2;

          const s0 = -eLen / n1Sq;
          const s1 = -eLen / n2Sq;
          const d0x = s0 * n1x;
          const d0y = s0 * n1y;
          const d0z = s0 * n1z;
          const d1x = s1 * n2x;
          const d1y = s1 * n2y;
          const d1z = s1 * n2z;

          const alpha0 = (a0x * ex + a0y * ey + a0z * ez) * invE * invE;
          const alpha1 = (b0x * ex + b0y * ey + b0z * ez) * invE * invE;
          const d3x = -(alpha0 * d0x + alpha1 * d1x);
          const d3y = -(alpha0 * d0y + alpha1 * d1y);
          const d3z = -(alpha0 * d0z + alpha1 * d1z);
          const d2x = -((1 - alpha0) * d0x + (1 - alpha1) * d1x);
          const d2y = -((1 - alpha0) * d0y + (1 - alpha1) * d1y);
          const d2z = -((1 - alpha0) * d0z + (1 - alpha1) * d1z);

          const coeff = wH * dTheta;
          grad[i0 * 3]! += coeff * d0x;
          grad[i0 * 3 + 1]! += coeff * d0y;
          grad[i0 * 3 + 2]! += coeff * d0z;
          grad[i1 * 3]! += coeff * d1x;
          grad[i1 * 3 + 1]! += coeff * d1y;
          grad[i1 * 3 + 2]! += coeff * d1z;
          grad[i2 * 3]! += coeff * d2x;
          grad[i2 * 3 + 1]! += coeff * d2y;
          grad[i2 * 3 + 2]! += coeff * d2z;
          grad[i3 * 3]! += coeff * d3x;
          grad[i3 * 3 + 1]! += coeff * d3y;
          grad[i3 * 3 + 2]! += coeff * d3z;

          let h6 = i0 * 6;
          diagH[h6]! += wH * d0x * d0x;
          diagH[h6 + 1]! += wH * d0y * d0y;
          diagH[h6 + 2]! += wH * d0z * d0z;
          h6 = i1 * 6;
          diagH[h6]! += wH * d1x * d1x;
          diagH[h6 + 1]! += wH * d1y * d1y;
          diagH[h6 + 2]! += wH * d1z * d1z;
          h6 = i2 * 6;
          diagH[h6]! += wH * d2x * d2x;
          diagH[h6 + 1]! += wH * d2y * d2y;
          diagH[h6 + 2]! += wH * d2z * d2z;
          h6 = i3 * 6;
          diagH[h6]! += wH * d3x * d3x;
          diagH[h6 + 1]! += wH * d3y * d3y;
          diagH[h6 + 2]! += wH * d3z * d3z;
        }

        // 4. Multi-panel StitchEnergy `(i, j, k, r)`
        for (let s = 0; s < S; s++) {
          const si = stitchIdx[s * 3]!;
          const sj = stitchIdx[s * 3 + 1]!;
          const sk = stitchIdx[s * 3 + 2]!;
          const r = stitchRat[s]!;
          const ks = stitchK[s]! * stitchScale;

          const xj = pos[sj * 3]!;
          const yj = pos[sj * 3 + 1]!;
          const zj = pos[sj * 3 + 2]!;
          const gx = pos[si * 3]! - xj - r * (pos[sk * 3]! - xj);
          const gy = pos[si * 3 + 1]! - yj - r * (pos[sk * 3 + 1]! - yj);
          const gz = pos[si * 3 + 2]! - zj - r * (pos[sk * 3 + 2]! - zj);

          const wi = ks;
          const wj = ks * (1 - r) * (1 - r);
          const wk = ks * r * r;

          grad[si * 3]! += ks * gx;
          grad[si * 3 + 1]! += ks * gy;
          grad[si * 3 + 2]! += ks * gz;
          diagH[si * 6]! += wi;
          diagH[si * 6 + 1]! += wi;
          diagH[si * 6 + 2]! += wi;

          const fjScale = -(1 - r) * ks;
          grad[sj * 3]! += fjScale * gx;
          grad[sj * 3 + 1]! += fjScale * gy;
          grad[sj * 3 + 2]! += fjScale * gz;
          diagH[sj * 6]! += wj;
          diagH[sj * 6 + 1]! += wj;
          diagH[sj * 6 + 2]! += wj;

          const fkScale = -r * ks;
          grad[sk * 3]! += fkScale * gx;
          grad[sk * 3 + 1]! += fkScale * gy;
          grad[sk * 3 + 2]! += fkScale * gz;
          diagH[sk * 6]! += wk;
          diagH[sk * 6 + 1]! += wk;
          diagH[sk * 6 + 2]! += wk;
        }

        // 5. Pointer Grab / Poke / Pressure forces + Body cubic barrier + Coulomb friction + Synchronous 3x3 Solve
        let gradSqSum = 0;
        let freeCount = 0;
        const tmpDx = this.tmpDx;
        const contactBodyTri = cloth.contactBodyTri;
        const wetness = cloth.wetness;
        const fricEpsInv = 1 / Math.max(0.25 * subDt, 1e-6);

        for (let v = 0; v < V; v++) {
          if (pinned[v] !== 0) continue;
          freeCount++;
          const v3 = v * 3;
          const v6 = v * 6;
          let gx = grad[v3]!;
          let gy = grad[v3 + 1]!;
          let gz = grad[v3 + 2]!;
          let h00 = diagH[v6]!;
          let h11 = diagH[v6 + 1]!;
          let h22 = diagH[v6 + 2]!;
          const h01 = diagH[v6 + 3]!;
          const h02 = diagH[v6 + 4]!;
          const h12 = diagH[v6 + 5]!;

          if (pullActive && pull) {
            const w = pullWeights[v]!;
            if (w > 1e-4) {
              if (pull.tool === 'grab') {
                const kPull = 160 * pull.forceGain * w;
                gx += kPull * (pos[v3]! - pull.targetWorldPos[0]);
                gy += kPull * (pos[v3 + 1]! - pull.targetWorldPos[1]);
                gz += kPull * (pos[v3 + 2]! - pull.targetWorldPos[2]);
                h00 += kPull;
                h11 += kPull;
                h22 += kPull;
              } else {
                const pushMag = (pull.tool === 'pressure' ? 12 : 8) * pull.forceGain * w;
                gx += pull.hitNormal[0] * pushMag;
                gy += pull.hitNormal[1] * pushMag;
                gz += pull.hitNormal[2] * pushMag;
              }
            }
          }

          // Unilateral body contact barrier V_c = (k_c / 3 r_c) * max(r_c - d, 0)^3
          const hasTri = contactBodyTri[v]! >= 0;
          let qx = 0;
          let qy = 0;
          let qz = 0;
          let nx = 0;
          let ny = 0;
          let nz = 0;
          if (hasTri) {
            qx = cPt[v3]!;
            qy = cPt[v3 + 1]!;
            qz = cPt[v3 + 2]!;
            nx = cNrm[v3]!;
            ny = cNrm[v3 + 1]!;
            nz = cNrm[v3 + 2]!;
            const pxCur = pos[v3]!;
            const pyCur = pos[v3 + 1]!;
            const pzCur = pos[v3 + 2]!;
            const d = (pxCur - qx) * nx + (pyCur - qy) * ny + (pzCur - qz) * nz;
            if (d < CONTACT_RADIUS) {
              const p = CONTACT_RADIUS - d;
              const lambdaN = (CONTACT_STIFFNESS * p * p) / CONTACT_RADIUS;
              gx -= lambdaN * nx;
              gy -= lambdaN * ny;
              gz -= lambdaN * nz;

              const kn = (2 * CONTACT_STIFFNESS * p) / CONTACT_RADIUS;
              h00 += kn * nx * nx;
              h11 += kn * ny * ny;
              h22 += kn * nz * nz;

              // Smoothed Coulomb tangential friction
              const dxStep = pxCur - xPrevSub[v3]!;
              const dyStep = pyCur - xPrevSub[v3 + 1]!;
              const dzStep = pzCur - xPrevSub[v3 + 2]!;
              const dn = dxStep * nx + dyStep * ny + dzStep * nz;
              const utx = dxStep - dn * nx;
              const uty = dyStep - dn * ny;
              const utz = dzStep - dn * nz;
              const utMag = Math.sqrt(utx * utx + uty * uty + utz * utz);
              if (utMag > 1e-8) {
                const muEff = params.friction * (1 + 1.4 * wetness[v]!);
                const rho = Math.min(utMag * fricEpsInv, 1);
                const fMag = muEff * lambdaN * rho * (1 - rho / 3);
                const fScale = fMag / utMag;
                gx += utx * fScale;
                gy += uty * fScale;
                gz += utz * fScale;
                h00 += fScale * (1 - nx * nx);
                h11 += fScale * (1 - ny * ny);
                h22 += fScale * (1 - nz * nz);
              }
            }
          }

          gradSqSum += gx * gx + gy * gy + gz * gz;
          solveSym3x3(h00, h11, h22, h01, h02, h12, gx, gy, gz, tmpDx);

          let dx = tmpDx[0]! * 0.62;
          let dy = tmpDx[1]! * 0.62;
          let dz = tmpDx[2]! * 0.62;
          const stepLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (stepLen > DAT_TRUST_RADIUS) {
            const sc = DAT_TRUST_RADIUS / stepLen;
            dx *= sc;
            dy *= sc;
            dz *= sc;
          }

          const ox = pos[v3]!;
          const oy = pos[v3 + 1]!;
          const oz = pos[v3 + 2]!;
          let nxPos = ox + dx;
          let nyPos = oy + dy;
          let nzPos = oz + dz;

          // DAT separating plane truncation + outside skin floor against local manifold
          if (hasTri) {
            const dNew = (nxPos - qx) * nx + (nyPos - qy) * ny + (nzPos - qz) * nz;
            if (dNew < MIN_CLEARANCE) {
              const dOld = (ox - qx) * nx + (oy - qy) * ny + (oz - qz) * nz;
              if (dOld > MIN_CLEARANCE && dOld - dNew > 1e-8) {
                const tTrunc = clamp(((dOld - MIN_CLEARANCE) / (dOld - dNew)) * DAT_GAMMA, 0, 1);
                nxPos = ox + dx * tTrunc;
                nyPos = oy + dy * tTrunc;
                nzPos = oz + dz * tTrunc;
              }
              const dProj = (nxPos - qx) * nx + (nyPos - qy) * ny + (nzPos - qz) * nz;
              if (dProj < MIN_CLEARANCE) {
                const pushOut = MIN_CLEARANCE - dProj;
                nxPos += nx * pushOut;
                nyPos += ny * pushOut;
                nzPos += nz * pushOut;
              }
            }
          }

          pos[v3] = nxPos;
          pos[v3 + 1] = nyPos;
          pos[v3 + 2] = nzPos;
        }
        lastGradRms = freeCount > 0 ? Math.sqrt(gradSqSum / (freeCount * 3)) : 0;
      }

      // 6. Self-contact spatial hash separation & final body contact readout + action-reaction accumulation
      this.resolveSelfContact(cloth);

      const mInvDt2 = 1 / (subDt * subDt);
      const invSubDt = 1 / subDt;
      const invSubsteps = 1 / substeps;
      const fricEpsInv = 1 / Math.max(0.25 * subDt, 1e-6);
      const contactBodyTri = cloth.contactBodyTri;
      const contactGap = cloth.contactGap;
      const contactForce = cloth.contactForceOnCloth;
      const vertexMass = cloth.vertexMass;
      const wetness = cloth.wetness;

      for (let v = 0; v < V; v++) {
        const v3 = v * 3;
        const g = this.queryVertexBodyContact(cloth, v, bodyPositions, bodyNormals, bodyIndices);
        const nx = cNrm[v3]!;
        const ny = cNrm[v3 + 1]!;
        const nz = cNrm[v3 + 2]!;

        let pushOut = 0;
        const hasTri = contactBodyTri[v]! >= 0;
        if (g < MIN_CLEARANCE && hasTri) {
          pushOut = MIN_CLEARANCE - g;
          pos[v3] = pos[v3]! + nx * pushOut;
          pos[v3 + 1] = pos[v3 + 1]! + ny * pushOut;
          pos[v3 + 2] = pos[v3 + 2]! + nz * pushOut;
          contactGap[v] = MIN_CLEARANCE;
        }

        const effectiveGap = contactGap[v]!;
        if (effectiveGap < CONTACT_RADIUS && hasTri) {
          const p = Math.max(0, CONTACT_RADIUS - effectiveGap);
          const mWet = vertexMass[v]! * (1 + 0.35 * wetness[v]!);
          const fNormal =
            (CONTACT_STIFFNESS * p * p) / CONTACT_RADIUS + pushOut * mWet * mInvDt2 * 0.15;

          const dxSub = pos[v3]! - xPrevSub[v3]!;
          const dySub = pos[v3 + 1]! - xPrevSub[v3 + 1]!;
          const dzSub = pos[v3 + 2]! - xPrevSub[v3 + 2]!;
          const dnSub = dxSub * nx + dySub * ny + dzSub * nz;
          const utx = dxSub - dnSub * nx;
          const uty = dySub - dnSub * ny;
          const utz = dzSub - dnSub * nz;
          const utMag = Math.sqrt(utx * utx + uty * uty + utz * utz);
          const muEff = params.friction * (1 + 1.4 * wetness[v]!);
          let fxFriction = 0;
          let fyFriction = 0;
          let fzFriction = 0;
          if (utMag > 1e-8) {
            const rho = Math.min(utMag * fricEpsInv, 1);
            const fFric = (muEff * fNormal * rho * (1 - rho / 3)) / utMag;
            fxFriction = -utx * fFric;
            fyFriction = -uty * fFric;
            fzFriction = -utz * fFric;
          }

          contactForce[v3] = contactForce[v3]! + (nx * fNormal + fxFriction) * invSubsteps;
          contactForce[v3 + 1] = contactForce[v3 + 1]! + (ny * fNormal + fyFriction) * invSubsteps;
          contactForce[v3 + 2] = contactForce[v3 + 2]! + (nz * fNormal + fzFriction) * invSubsteps;
        }

        // Update substep velocity
        let vx = (pos[v3]! - xPrevSub[v3]!) * invSubDt;
        let vy = (pos[v3 + 1]! - xPrevSub[v3 + 1]!) * invSubDt;
        let vz = (pos[v3 + 2]! - xPrevSub[v3 + 2]!) * invSubDt;
        const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (speed > 4.5) {
          const sc = 4.5 / speed;
          vx *= sc;
          vy *= sc;
          vz *= sc;
        }
        vel[v3] = vx;
        vel[v3 + 1] = vy;
        vel[v3 + 2] = vz;
      }

      if (params.symmetricBody && !pullActive) {
        const cx = cloth.centerLineX;
        const twoCx = 2 * cx;
        const mirror = cloth.mirrorVertex;
        for (let v = 0; v < V; v++) {
          const m = mirror[v]!;
          if (m < v || m >= V) continue;
          const v3 = v * 3;
          if (m === v) {
            pos[v3] = cx;
            vel[v3] = 0;
            contactForce[v3] = 0;
          } else {
            const m3 = m * 3;
            const avgPx = 0.5 * (pos[v3]! + (twoCx - pos[m3]!));
            const avgPy = 0.5 * (pos[v3 + 1]! + pos[m3 + 1]!);
            const avgPz = 0.5 * (pos[v3 + 2]! + pos[m3 + 2]!);
            pos[v3] = avgPx;
            pos[v3 + 1] = avgPy;
            pos[v3 + 2] = avgPz;
            pos[m3] = twoCx - avgPx;
            pos[m3 + 1] = avgPy;
            pos[m3 + 2] = avgPz;

            const avgVx = 0.5 * (vel[v3]! - vel[m3]!);
            const avgVy = 0.5 * (vel[v3 + 1]! + vel[m3 + 1]!);
            const avgVz = 0.5 * (vel[v3 + 2]! + vel[m3 + 2]!);
            vel[v3] = avgVx;
            vel[v3 + 1] = avgVy;
            vel[v3 + 2] = avgVz;
            vel[m3] = -avgVx;
            vel[m3 + 1] = avgVy;
            vel[m3 + 2] = avgVz;

            const avgFx = 0.5 * (contactForce[v3]! - contactForce[m3]!);
            const avgFy = 0.5 * (contactForce[v3 + 1]! + contactForce[m3 + 1]!);
            const avgFz = 0.5 * (contactForce[v3 + 2]! + contactForce[m3 + 2]!);
            contactForce[v3] = avgFx;
            contactForce[v3 + 1] = avgFy;
            contactForce[v3 + 2] = avgFz;
            contactForce[m3] = -avgFx;
            contactForce[m3 + 1] = avgFy;
            contactForce[m3 + 2] = avgFz;
          }
        }
      }
    }

    // 7. Recompute post-step gap, speed diagnostics, vertex strain, and smooth normals
    let maxSpeed = 0;
    activeContacts = 0;
    minGap = Infinity;
    const contactGap = cloth.contactGap;
    const contactBodyTri = cloth.contactBodyTri;
    for (let v = 0; v < V; v++) {
      const v3 = v * 3;
      const g = contactGap[v]!;
      if (g < minGap) minGap = g;
      if (contactBodyTri[v]! >= 0 && g < CONTACT_RADIUS) {
        activeContacts++;
      }
      const sp = Math.sqrt(vel[v3]! * vel[v3]! + vel[v3 + 1]! * vel[v3 + 1]! + vel[v3 + 2]! * vel[v3 + 2]!);
      if (sp > maxSpeed) maxSpeed = sp;
    }

    const strainSum = this.strainSum;
    const strainCount = this.strainCount;
    const strainOut = cloth.strain;
    strainSum.fill(0);
    strainCount.fill(0);
    for (let f = 0; f < F; f++) {
      const f3 = f * 3;
      const ia = clothIdx[f3]!;
      const ib = clothIdx[f3 + 1]!;
      const ic = clothIdx[f3 + 2]!;
      const a3 = ia * 3;
      const b3 = ib * 3;
      const c3 = ic * 3;
      const s1x = pos[b3]! - pos[a3]!;
      const s1y = pos[b3 + 1]! - pos[a3 + 1]!;
      const s1z = pos[b3 + 2]! - pos[a3 + 2]!;
      const s2x = pos[c3]! - pos[a3]!;
      const s2y = pos[c3 + 1]! - pos[a3 + 1]!;
      const s2z = pos[c3 + 2]! - pos[a3 + 2]!;
      const cx = s1y * s2z - s1z * s2y;
      const cy = s1z * s2x - s1x * s2z;
      const cz = s1x * s2y - s1y * s2x;
      const currArea = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
      const restArea = Math.max(1e-10, faceArea[f]!);
      const triStrain = Math.max(0, Math.sqrt(currArea / restArea) - 1);
      strainSum[ia] = strainSum[ia]! + triStrain;
      strainSum[ib] = strainSum[ib]! + triStrain;
      strainSum[ic] = strainSum[ic]! + triStrain;
      strainCount[ia] = strainCount[ia]! + 1;
      strainCount[ib] = strainCount[ib]! + 1;
      strainCount[ic] = strainCount[ic]! + 1;
    }
    for (let v = 0; v < V; v++) {
      const cnt = strainCount[v]!;
      strainOut[v] = clamp(strainSum[v]! / (cnt > 0 ? cnt : 1), 0, 1);
    }

    computeClothNormals(cloth);

    return {
      backend: 'cpu-vbd',
      iterations: iterPerSub * substeps,
      gradRms: lastGradRms,
      maxSpeed,
      minBodyGap: Number.isFinite(minGap) ? minGap : 0.05,
      activeContacts,
      stepTimeMs: performance.now() - t0,
    };
  }
}
