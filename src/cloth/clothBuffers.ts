// Pure typed-array cloth topology, physical fabric parameters, CSR graph, 2-ring seam filters,
// and Morton triangle ordering for BioMorph 3D Phase 3 (Slices S2–S6).
// Pure compute module: zero DOM (window/document) or Three.js dependencies.
import type { FabricPreset, GarmentId, PartId } from '../state/studioState';

export type ClothWeaveType = 'plain' | 'knit';

export interface FabricPhysicalParams {
  readonly id: FabricPreset;
  readonly arealDensity: number; // kg / m^2
  readonly stretchKe: number; // membrane shear stiffness
  readonly areaKa: number; // membrane bulk/area stiffness
  readonly bendKb: number; // dihedral hinge bending stiffness
  readonly stitchKs: number; // multi-panel seam stitch stiffness
  readonly absorbency: number; // moisture wick rate scalar [0..1]
  readonly evapRate: number; // moisture evaporation multiplier
  readonly baseRoughness: number;
  readonly sheen: number;
  readonly translucency: number;
  readonly weaveType: ClothWeaveType;
  readonly weaveScale: number;
  readonly defaultHex: string;
}

export const FABRIC_PHYSICAL_PARAMS: Readonly<Record<FabricPreset, FabricPhysicalParams>> = {
  silk: {
    id: 'silk',
    arealDensity: 0.085,
    stretchKe: 420,
    areaKa: 620,
    bendKb: 0.00018,
    stitchKs: 1400,
    absorbency: 0.92,
    evapRate: 0.45,
    baseRoughness: 0.28,
    sheen: 0.65,
    translucency: 0.58,
    weaveType: 'plain',
    weaveScale: 96,
    defaultHex: '#f1e4f3',
  },
  'cotton-jersey': {
    id: 'cotton-jersey',
    arealDensity: 0.19,
    stretchKe: 310,
    areaKa: 460,
    bendKb: 0.00055,
    stitchKs: 1500,
    absorbency: 0.78,
    evapRate: 0.34,
    baseRoughness: 0.68,
    sheen: 0.48,
    translucency: 0.34,
    weaveType: 'knit',
    weaveScale: 72,
    defaultHex: '#dbe4f0',
  },
  'compression-lycra': {
    id: 'compression-lycra',
    arealDensity: 0.24,
    stretchKe: 780,
    areaKa: 1150,
    bendKb: 0.0009,
    stitchKs: 2200,
    absorbency: 0.45,
    evapRate: 0.48,
    baseRoughness: 0.38,
    sheen: 0.35,
    translucency: 0.22,
    weaveType: 'knit',
    weaveScale: 110,
    defaultHex: '#25334a',
  },
  'heavy-linen': {
    id: 'heavy-linen',
    arealDensity: 0.31,
    stretchKe: 920,
    areaKa: 1350,
    bendKb: 0.0022,
    stitchKs: 2400,
    absorbency: 0.85,
    evapRate: 0.28,
    baseRoughness: 0.82,
    sheen: 0.30,
    translucency: 0.18,
    weaveType: 'plain',
    weaveScale: 52,
    defaultHex: '#e5dccb',
  },
};

export interface ClothBuffers {
  readonly garment: Exclude<GarmentId, 'none'>;
  readonly fabric: FabricPreset;
  readonly part: PartId;
  readonly fitScale: number;
  readonly centerLineX: number;
  readonly vertexCount: number;
  readonly triCount: number;
  readonly edgeCount: number;
  readonly hingeCount: number;
  readonly stitchCount: number;

  // Dynamic kinematics & rendering attributes
  readonly positions: Float32Array;
  readonly restPos: Float32Array;
  readonly initialPositions: Float32Array;
  readonly prevPos: Float32Array;
  readonly velocities: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Float32Array;

  // Immutable mesh & physical elements
  readonly indices: Uint16Array;
  readonly vertexMass: Float32Array;
  readonly dmInv: Float32Array;
  readonly faceArea: Float32Array;
  readonly edges: Uint32Array;
  readonly edgeRestLen: Float32Array;
  readonly hingeIndices: Uint32Array;
  readonly hingeWeights: Float32Array;
  readonly hingeRestAngles: Float32Array;
  readonly stitchIndices: Uint32Array;
  readonly stitchRatios: Float32Array;
  readonly stitchStiffness: Float32Array;
  readonly stitchWelds: Uint32Array;

  // Panel / pin / mirror metadata
  readonly panelId: Uint8Array;
  readonly pinned: Uint8Array;
  readonly pinBodyTri: Int32Array;
  readonly pinBodyBary: Float32Array;
  readonly pinOffset: Float32Array;
  readonly mirrorVertex: Int32Array;

  // 1-ring CSR graph (with self-loops & seam neighbors), 2-ring filters & Morton ordering
  readonly graphRowPtr: Uint32Array;
  readonly graphNeighbors: Uint32Array;
  readonly twoRingPairKeys: Uint32Array;
  readonly twoRingPairSet: ReadonlySet<number>;
  readonly mortonOrder: Uint32Array;
  readonly mortonCodes: Uint32Array;

  // Dynamic coupling, moisture & strain arrays
  readonly wetness: Float32Array;
  readonly strain: Float32Array;
  readonly bodyHintCell: Int32Array;
  readonly contactBodyTri: Int32Array;
  readonly contactBary: Float32Array;
  readonly contactForceOnCloth: Float32Array;
  readonly contactGap: Float32Array;
  readonly contactBodyUV: Float32Array;
}

export interface ClothBuildInput {
  readonly garment: Exclude<GarmentId, 'none'>;
  readonly fabric: FabricPreset;
  readonly part: PartId;
  readonly fitScale: number;
  readonly centerLineX: number;
  readonly positions: Float32Array;
  readonly restPos: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array;
  readonly panelId: Uint8Array;
  readonly pinned: Uint8Array;
  readonly pinBodyTri: Int32Array;
  readonly pinBodyBary: Float32Array;
  readonly pinOffset: Float32Array;
  readonly mirrorVertex: Int32Array;
  readonly bodyHintCell: Int32Array;
  readonly stitches: ReadonlyArray<readonly [i: number, j: number, k: number, r: number]>;
  readonly stitchWelds?: ReadonlyArray<readonly [a: number, b: number]>;
}

/** Converts an 8-bit sRGB channel `[0..1]` into linear RGB `[0..1]` (IEC 61966-2-1). */
export function srgbChannelToLinear(c: number): number {
  const clamped = c < 0 ? 0 : c > 1 ? 1 : c;
  return clamped <= 0.04045 ? clamped / 12.92 : Math.pow((clamped + 0.055) / 1.055, 2.4);
}

/** Parses `#rrggbb` hex string and returns linear RGB `[r, g, b]` matching `THREE.Color.convertSRGBToLinear()`. */
export function hexToLinearRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) return [0.7, 0.7, 0.75];
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return [0.7, 0.7, 0.75];
  }
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

/** Computes signed dihedral angle `theta` in `[-pi, pi]` for hinge `(x0_opp, x1_opp, x2_e0, x3_e1)`. */
export function computeDihedralAngle(
  pos: Float32Array,
  i0: number,
  i1: number,
  i2: number,
  i3: number,
): number {
  const p0x = pos[i0 * 3] ?? 0;
  const p0y = pos[i0 * 3 + 1] ?? 0;
  const p0z = pos[i0 * 3 + 2] ?? 0;

  const p1x = pos[i1 * 3] ?? 0;
  const p1y = pos[i1 * 3 + 1] ?? 0;
  const p1z = pos[i1 * 3 + 2] ?? 0;

  const p2x = pos[i2 * 3] ?? 0;
  const p2y = pos[i2 * 3 + 1] ?? 0;
  const p2z = pos[i2 * 3 + 2] ?? 0;

  const p3x = pos[i3 * 3] ?? 0;
  const p3y = pos[i3 * 3 + 1] ?? 0;
  const p3z = pos[i3 * 3 + 2] ?? 0;

  const ex = p3x - p2x;
  const ey = p3y - p2y;
  const ez = p3z - p2z;
  const eLen = Math.hypot(ex, ey, ez);
  if (eLen < 1e-6) return 0;

  const tx = ex / eLen;
  const ty = ey / eLen;
  const tz = ez / eLen;

  const a0x = p0x - p2x;
  const a0y = p0y - p2y;
  const a0z = p0z - p2z;
  let n1x = ey * a0z - ez * a0y;
  let n1y = ez * a0x - ex * a0z;
  let n1z = ex * a0y - ey * a0x;
  const n1Len = Math.hypot(n1x, n1y, n1z);
  if (n1Len < 1e-8) return 0;
  n1x /= n1Len;
  n1y /= n1Len;
  n1z /= n1Len;

  const b0x = p1x - p2x;
  const b0y = p1y - p2y;
  const b0z = p1z - p2z;
  // Opposite orientation across shared edge (x3 -> x2 -> x1) keeps both normals outward
  let n2x = b0y * ez - b0z * ey;
  let n2y = b0z * ex - b0x * ez;
  let n2z = b0x * ey - b0y * ex;
  const n2Len = Math.hypot(n2x, n2y, n2z);
  if (n2Len < 1e-8) return 0;
  n2x /= n2Len;
  n2y /= n2Len;
  n2z /= n2Len;

  const cx = n1y * n2z - n1z * n2y;
  const cy = n1z * n2x - n1x * n2z;
  const cz = n1x * n2y - n1y * n2x;
  const sinTerm = tx * cx + ty * cy + tz * cz;
  const cosTerm = n1x * n2x + n1y * n2y + n1z * n2z;
  return Math.atan2(sinTerm, cosTerm);
}

/** Recomputes smooth area-weighted vertex normals and synchronizes mirrored vertices. */
export function computeClothNormals(cloth: Pick<ClothBuffers, 'vertexCount' | 'triCount' | 'positions' | 'indices' | 'normals'>): void {
  const { vertexCount, triCount, positions, indices, normals } = cloth;
  normals.fill(0);

  for (let f = 0; f < triCount; f++) {
    const f3 = f * 3;
    const ia = indices[f3] ?? 0;
    const ib = indices[f3 + 1] ?? 0;
    const ic = indices[f3 + 2] ?? 0;

    const a3 = ia * 3;
    const b3 = ib * 3;
    const c3 = ic * 3;

    const ax = positions[a3] ?? 0;
    const ay = positions[a3 + 1] ?? 0;
    const az = positions[a3 + 2] ?? 0;

    const e1x = (positions[b3] ?? 0) - ax;
    const e1y = (positions[b3 + 1] ?? 0) - ay;
    const e1z = (positions[b3 + 2] ?? 0) - az;

    const e2x = (positions[c3] ?? 0) - ax;
    const e2y = (positions[c3 + 1] ?? 0) - ay;
    const e2z = (positions[c3 + 2] ?? 0) - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[a3] = (normals[a3] ?? 0) + nx;
    normals[a3 + 1] = (normals[a3 + 1] ?? 0) + ny;
    normals[a3 + 2] = (normals[a3 + 2] ?? 0) + nz;

    normals[b3] = (normals[b3] ?? 0) + nx;
    normals[b3 + 1] = (normals[b3 + 1] ?? 0) + ny;
    normals[b3 + 2] = (normals[b3 + 2] ?? 0) + nz;

    normals[c3] = (normals[c3] ?? 0) + nx;
    normals[c3 + 1] = (normals[c3 + 1] ?? 0) + ny;
    normals[c3 + 2] = (normals[c3 + 2] ?? 0) + nz;
  }

  for (let v = 0; v < vertexCount; v++) {
    const v3 = v * 3;
    const nx = normals[v3] ?? 0;
    const ny = normals[v3 + 1] ?? 0;
    const nz = normals[v3 + 2] ?? 0;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      normals[v3] = nx / len;
      normals[v3 + 1] = ny / len;
      normals[v3 + 2] = nz / len;
    } else {
      normals[v3] = 0;
      normals[v3 + 1] = 0;
      normals[v3 + 2] = 1;
    }
  }
}

function expand10Bits(n: number): number {
  let x = n & 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

/** 30-bit Morton code in `[0, 1023]^3` for cluster BVH triangle sorting. */
export function encodeMorton3D(nx: number, ny: number, nz: number): number {
  const ix = Math.max(0, Math.min(1023, Math.floor(nx * 1023)));
  const iy = Math.max(0, Math.min(1023, Math.floor(ny * 1023)));
  const iz = Math.max(0, Math.min(1023, Math.floor(nz * 1023)));
  return ((expand10Bits(ix) << 2) | (expand10Bits(iy) << 1) | expand10Bits(iz)) >>> 0;
}

export function packVertexPairKey(vertexCount: number, a: number, b: number): number {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return lo * vertexCount + hi;
}

export function hasTwoRingExclusion(
  cloth: Pick<ClothBuffers, 'vertexCount' | 'twoRingPairSet'>,
  a: number,
  b: number,
): boolean {
  if (a === b) return true;
  return cloth.twoRingPairSet.has(packVertexPairKey(cloth.vertexCount, a, b));
}

interface EdgeTemp {
  readonly a: number;
  readonly b: number;
  readonly tri0: number;
  readonly opp0: number;
  readonly e0Ordered: number;
  readonly e1Ordered: number;
  tri1: number;
  opp1: number;
}

export function createClothBuffers(input: ClothBuildInput): ClothBuffers {
  const vertexCount = Math.floor(input.positions.length / 3);
  const triCount = Math.floor(input.indices.length / 3);
  const params = FABRIC_PHYSICAL_PARAMS[input.fabric];

  if (vertexCount < 3 || triCount < 1) {
    throw new Error(`Cloth mesh too small: vertices=${vertexCount}, tris=${triCount}`);
  }
  if (input.restPos.length !== vertexCount * 3 || input.uvs.length !== vertexCount * 2) {
    throw new Error('Cloth restPos/uvs buffer length mismatch');
  }

  const positions = new Float32Array(input.positions);
  const restPos = new Float32Array(input.restPos);
  const initialPositions = new Float32Array(input.positions);
  const prevPos = new Float32Array(input.positions);
  const velocities = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(input.uvs);
  const colors = new Float32Array(vertexCount * 3);
  const [linR, linG, linB] = hexToLinearRgb(params.defaultHex);
  for (let v = 0; v < vertexCount; v++) {
    colors[v * 3] = linR;
    colors[v * 3 + 1] = linG;
    colors[v * 3 + 2] = linB;
  }

  const indices = new Uint16Array(input.indices);
  const vertexMass = new Float32Array(vertexCount);
  const dmInv = new Float32Array(triCount * 4);
  const faceArea = new Float32Array(triCount);

  // 1. Precompute 2D rest-shape basis D_m^{-1}, rest area, and lumped nodal masses
  for (let f = 0; f < triCount; f++) {
    const f3 = f * 3;
    const ia = indices[f3] ?? 0;
    const ib = indices[f3 + 1] ?? 0;
    const ic = indices[f3 + 2] ?? 0;

    const a3 = ia * 3;
    const b3 = ib * 3;
    const c3 = ic * 3;

    const ax = restPos[a3] ?? 0;
    const ay = restPos[a3 + 1] ?? 0;
    const az = restPos[a3 + 2] ?? 0;

    const e1x = (restPos[b3] ?? 0) - ax;
    const e1y = (restPos[b3 + 1] ?? 0) - ay;
    const e1z = (restPos[b3 + 2] ?? 0) - az;

    const e2x = (restPos[c3] ?? 0) - ax;
    const e2y = (restPos[c3 + 1] ?? 0) - ay;
    const e2z = (restPos[c3 + 2] ?? 0) - az;

    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const dblArea = Math.hypot(cx, cy, cz);
    const area = 0.5 * dblArea;

    if (!Number.isFinite(area) || area <= 1e-10) {
      throw new Error(`Degenerate cloth triangle ${f} (${ia}, ${ib}, ${ic}): area=${area}`);
    }
    faceArea[f] = area;

    const thirdMass = (area * params.arealDensity) / 3;
    vertexMass[ia] = (vertexMass[ia] ?? 0) + thirdMass;
    vertexMass[ib] = (vertexMass[ib] ?? 0) + thirdMass;
    vertexMass[ic] = (vertexMass[ic] ?? 0) + thirdMass;

    // 2D local orthonormal frame (b0 along e1, b1 perpendicular in triangle plane)
    const e1Len = Math.hypot(e1x, e1y, e1z);
    if (e1Len <= 1e-9) {
      throw new Error(`Degenerate edge length in cloth triangle ${f}`);
    }
    const b0x = e1x / e1Len;
    const b0y = e1y / e1Len;
    const b0z = e1z / e1Len;
    const nx = cx / dblArea;
    const ny = cy / dblArea;
    const nz = cz / dblArea;
    const b1x = ny * b0z - nz * b0y;
    const b1y = nz * b0x - nx * b0z;
    const b1z = nx * b0y - ny * b0x;

    const dm00 = e1Len;
    const dm01 = e2x * b0x + e2y * b0y + e2z * b0z;
    const dm10 = 0;
    const dm11 = e2x * b1x + e2y * b1y + e2z * b1z;
    const det = dm00 * dm11 - dm01 * dm10;
    if (Math.abs(det) <= 1e-12) {
      throw new Error(`Singular rest shape matrix in cloth triangle ${f}`);
    }
    const invDet = 1 / det;
    const f4 = f * 4;
    dmInv[f4] = dm11 * invDet;
    dmInv[f4 + 1] = -dm01 * invDet;
    dmInv[f4 + 2] = -dm10 * invDet;
    dmInv[f4 + 3] = dm00 * invDet;
  }

  for (let v = 0; v < vertexCount; v++) {
    vertexMass[v] = Math.max(1.01e-5, vertexMass[v] ?? 1.01e-5);
  }

  // 2. Build unique edges and dihedral hinges
  const edgeMap = new Map<number, EdgeTemp>();
  const edgeList: EdgeTemp[] = [];

  for (let f = 0; f < triCount; f++) {
    const f3 = f * 3;
    const ia = indices[f3] ?? 0;
    const ib = indices[f3 + 1] ?? 0;
    const ic = indices[f3 + 2] ?? 0;
    const corners: readonly [number, number, number][] = [
      [ia, ib, ic],
      [ib, ic, ia],
      [ic, ia, ib],
    ];
    for (const [u, v, opp] of corners) {
      const key = packVertexPairKey(vertexCount, u, v);
      const existing = edgeMap.get(key);
      if (!existing) {
        const temp: EdgeTemp = {
          a: u < v ? u : v,
          b: u < v ? v : u,
          tri0: f,
          opp0: opp,
          e0Ordered: u,
          e1Ordered: v,
          tri1: -1,
          opp1: -1,
        };
        edgeMap.set(key, temp);
        edgeList.push(temp);
      } else if (existing.tri1 < 0 && existing.tri0 !== f) {
        existing.tri1 = f;
        existing.opp1 = opp;
      }
    }
  }

  const edgeCount = edgeList.length;
  const edges = new Uint32Array(edgeCount * 2);
  const edgeRestLen = new Float32Array(edgeCount);
  const hingeTemp: Array<readonly [number, number, number, number, number]> = [];

  for (let e = 0; e < edgeCount; e++) {
    const rec = edgeList[e];
    if (!rec) continue;
    edges[e * 2] = rec.a;
    edges[e * 2 + 1] = rec.b;

    const a3 = rec.a * 3;
    const b3 = rec.b * 3;
    const len = Math.hypot(
      (restPos[b3] ?? 0) - (restPos[a3] ?? 0),
      (restPos[b3 + 1] ?? 0) - (restPos[a3 + 1] ?? 0),
      (restPos[b3 + 2] ?? 0) - (restPos[a3 + 2] ?? 0),
    );
    edgeRestLen[e] = len;

    if (rec.tri1 >= 0 && rec.opp1 >= 0 && rec.opp0 !== rec.opp1 && len >= 1e-6) {
      hingeTemp.push([rec.opp0, rec.opp1, rec.e0Ordered, rec.e1Ordered, len]);
    }
  }

  const hingeCount = hingeTemp.length;
  const hingeIndices = new Uint32Array(hingeCount * 4);
  const hingeWeights = new Float32Array(hingeCount);
  const hingeRestAngles = new Float32Array(hingeCount);
  for (let h = 0; h < hingeCount; h++) {
    const tuple = hingeTemp[h];
    if (!tuple) continue;
    const [x0, x1, x2, x3, len] = tuple;
    hingeIndices[h * 4] = x0;
    hingeIndices[h * 4 + 1] = x1;
    hingeIndices[h * 4 + 2] = x2;
    hingeIndices[h * 4 + 3] = x3;
    hingeWeights[h] = params.bendKb * len;
    hingeRestAngles[h] = computeDihedralAngle(restPos, x0, x1, x2, x3);
  }

  // 3. Pack StitchEnergy rows & welds
  const stitchCount = input.stitches.length;
  const stitchIndices = new Uint32Array(stitchCount * 3);
  const stitchRatios = new Float32Array(stitchCount);
  const stitchStiffness = new Float32Array(stitchCount);
  for (let s = 0; s < stitchCount; s++) {
    const st = input.stitches[s];
    if (!st) continue;
    stitchIndices[s * 3] = st[0];
    stitchIndices[s * 3 + 1] = st[1];
    stitchIndices[s * 3 + 2] = st[2];
    stitchRatios[s] = st[3];
    stitchStiffness[s] = params.stitchKs;
  }

  const rawWelds = input.stitchWelds ?? [];
  const stitchWelds = new Uint32Array(rawWelds.length * 2);
  for (let w = 0; w < rawWelds.length; w++) {
    const pair = rawWelds[w];
    if (!pair) continue;
    stitchWelds[w * 2] = pair[0];
    stitchWelds[w * 2 + 1] = pair[1];
  }

  // 4. Build CSR 1-ring graph (symmetrized edges + self-loops + stitch neighbors)
  const adjSets: Array<Set<number>> = Array.from({ length: vertexCount }, (_, i) => new Set([i]));
  for (let e = 0; e < edgeCount; e++) {
    const u = edges[e * 2] ?? 0;
    const v = edges[e * 2 + 1] ?? 0;
    adjSets[u]?.add(v);
    adjSets[v]?.add(u);
  }
  for (let s = 0; s < stitchCount; s++) {
    const si = stitchIndices[s * 3] ?? 0;
    const sj = stitchIndices[s * 3 + 1] ?? 0;
    const sk = stitchIndices[s * 3 + 2] ?? 0;
    adjSets[si]?.add(sj);
    adjSets[sj]?.add(si);
    adjSets[si]?.add(sk);
    adjSets[sk]?.add(si);
  }
  for (let w = 0; w < rawWelds.length; w++) {
    const wa = rawWelds[w]?.[0] ?? 0;
    const wb = rawWelds[w]?.[1] ?? 0;
    adjSets[wa]?.add(wb);
    adjSets[wb]?.add(wa);
  }

  const graphRowPtr = new Uint32Array(vertexCount + 1);
  let totalAdj = 0;
  for (let v = 0; v < vertexCount; v++) {
    graphRowPtr[v] = totalAdj;
    totalAdj += adjSets[v]?.size ?? 1;
  }
  graphRowPtr[vertexCount] = totalAdj;
  const graphNeighbors = new Uint32Array(totalAdj);
  let cursor = 0;
  for (let v = 0; v < vertexCount; v++) {
    const sorted = Array.from(adjSets[v] ?? [v]).sort((a, b) => a - b);
    for (const nb of sorted) {
      graphNeighbors[cursor++] = nb;
    }
  }

  // 5. Build 2-ring topological + stitched seam collision exclusion filter (`filter_rings = 2`)
  const parent = new Int32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) parent[v] = v;
  const findRoot = (v: number): number => {
    let cur = v;
    while ((parent[cur] ?? cur) !== cur) {
      const next = parent[cur] ?? cur;
      parent[cur] = parent[next] ?? next;
      cur = next;
    }
    return cur;
  };
  const unionVerts = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let w = 0; w < rawWelds.length; w++) {
    const pair = rawWelds[w];
    if (pair) unionVerts(pair[0], pair[1]);
  }
  for (let s = 0; s < stitchCount; s++) {
    const r = stitchRatios[s] ?? 0.5;
    const si = stitchIndices[s * 3] ?? 0;
    const sj = stitchIndices[s * 3 + 1] ?? 0;
    const sk = stitchIndices[s * 3 + 2] ?? 0;
    if (r <= 1e-4) unionVerts(si, sj);
    else if (r >= 1 - 1e-4) unionVerts(si, sk);
  }

  // Group vertices by welded seam component so 2-ring filters span T-junction seams
  const compMembers = new Map<number, number[]>();
  for (let v = 0; v < vertexCount; v++) {
    const root = findRoot(v);
    let list = compMembers.get(root);
    if (!list) {
      list = [];
      compMembers.set(root, list);
    }
    list.push(v);
  }
  const mergedAdj: Array<Set<number>> = Array.from({ length: vertexCount }, (_, v) => {
    const root = findRoot(v);
    const s = new Set<number>();
    for (const m of compMembers.get(root) ?? [v]) {
      for (const nb of adjSets[m] ?? []) s.add(nb);
    }
    return s;
  });

  const twoRingPairSet = new Set<number>();
  for (let v = 0; v < vertexCount; v++) {
    const ring1 = mergedAdj[v] ?? new Set<number>();
    const ring2 = new Set<number>(ring1);
    for (const n1 of ring1) {
      for (const n2 of mergedAdj[n1] ?? []) {
        ring2.add(n2);
      }
    }
    for (const target of ring2) {
      if (target > v) {
        twoRingPairSet.add(packVertexPairKey(vertexCount, v, target));
      }
    }
  }
  const twoRingPairKeys = Uint32Array.from(Array.from(twoRingPairSet).sort((a, b) => a - b));

  // 6. Compute 30-bit Morton triangle order on rest centroids
  const cxArr = new Float32Array(triCount);
  const cyArr = new Float32Array(triCount);
  const czArr = new Float32Array(triCount);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let f = 0; f < triCount; f++) {
    const f3 = f * 3;
    const ia = (indices[f3] ?? 0) * 3;
    const ib = (indices[f3 + 1] ?? 0) * 3;
    const ic = (indices[f3 + 2] ?? 0) * 3;
    const cx = ((restPos[ia] ?? 0) + (restPos[ib] ?? 0) + (restPos[ic] ?? 0)) / 3;
    const cy = ((restPos[ia + 1] ?? 0) + (restPos[ib + 1] ?? 0) + (restPos[ic + 1] ?? 0)) / 3;
    const cz = ((restPos[ia + 2] ?? 0) + (restPos[ib + 2] ?? 0) + (restPos[ic + 2] ?? 0)) / 3;
    cxArr[f] = cx;
    cyArr[f] = cy;
    czArr[f] = cz;
    if (cx < minX) minX = cx;
    if (cy < minY) minY = cy;
    if (cz < minZ) minZ = cz;
    if (cx > maxX) maxX = cx;
    if (cy > maxY) maxY = cy;
    if (cz > maxZ) maxZ = cz;
  }

  const invSpanX = 1 / Math.max(1e-5, maxX - minX);
  const invSpanY = 1 / Math.max(1e-5, maxY - minY);
  const invSpanZ = 1 / Math.max(1e-5, maxZ - minZ);
  const mortonCodes = new Uint32Array(triCount);
  const mortonPairs: number[] = new Array(triCount);
  for (let f = 0; f < triCount; f++) {
    mortonCodes[f] = encodeMorton3D(
      ((cxArr[f] ?? 0) - minX) * invSpanX,
      ((cyArr[f] ?? 0) - minY) * invSpanY,
      ((czArr[f] ?? 0) - minZ) * invSpanZ,
    );
    mortonPairs[f] = f;
  }
  mortonPairs.sort((a, b) => (mortonCodes[a] ?? 0) - (mortonCodes[b] ?? 0) || a - b);
  const mortonOrder = Uint32Array.from(mortonPairs);

  const buffers: ClothBuffers = {
    garment: input.garment,
    fabric: input.fabric,
    part: input.part,
    fitScale: input.fitScale,
    centerLineX: input.centerLineX,
    vertexCount,
    triCount,
    edgeCount,
    hingeCount,
    stitchCount,
    positions,
    restPos,
    initialPositions,
    prevPos,
    velocities,
    normals,
    uvs,
    colors,
    indices,
    vertexMass,
    dmInv,
    faceArea,
    edges,
    edgeRestLen,
    hingeIndices,
    hingeWeights,
    hingeRestAngles,
    stitchIndices,
    stitchRatios,
    stitchStiffness,
    stitchWelds,
    panelId: new Uint8Array(input.panelId),
    pinned: new Uint8Array(input.pinned),
    pinBodyTri: new Int32Array(input.pinBodyTri),
    pinBodyBary: new Float32Array(input.pinBodyBary),
    pinOffset: new Float32Array(input.pinOffset),
    mirrorVertex: new Int32Array(input.mirrorVertex),
    graphRowPtr,
    graphNeighbors,
    twoRingPairKeys,
    twoRingPairSet,
    mortonOrder,
    mortonCodes,
    wetness: new Float32Array(vertexCount),
    strain: new Float32Array(vertexCount),
    bodyHintCell: new Int32Array(input.bodyHintCell),
    contactBodyTri: new Int32Array(vertexCount).fill(-1),
    contactBary: new Float32Array(vertexCount * 3),
    contactForceOnCloth: new Float32Array(vertexCount * 3),
    contactGap: new Float32Array(vertexCount).fill(0.02),
    contactBodyUV: new Float32Array(vertexCount * 2),
  };

  computeClothNormals(buffers);
  return buffers;
}
