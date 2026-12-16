// Clean-room procedural multi-panel garment generator across all 5 BioMorph anatomical parts
// (Phase 3 Slice S2). Zero external human or garment scan meshes: every panel, seam, pin,
// and tailored rest coordinate derives mathematically from BioMorph's (u, theta) surface.
import { SEG_U, SEG_V, type MeshBuffers } from '../anatomy/meshBuffers';
import { clamp } from '../core/math';
import type { AnatomyState, FabricPreset, GarmentId, PartId } from '../state/studioState';
import { createClothBuffers, type ClothBuffers } from './clothBuffers';

interface GridSample {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  triIdx: number;
  bary0: number;
  bary1: number;
  bary2: number;
  cellU: number;
  cellV: number;
  spineX: number;
  spineZ: number;
}

interface PanelSpec {
  readonly panelId: number;
  readonly rows: number;
  readonly cols: number;
  readonly vertices: number[][]; // [r][c] -> global vertex index
}

interface BuilderAccum {
  readonly positions: number[];
  readonly restPos: number[];
  readonly uvs: number[];
  readonly indices: number[];
  readonly panelId: number[];
  readonly pinned: number[];
  readonly pinBodyTri: number[];
  readonly pinBodyBary: number[];
  readonly pinOffset: number[];
  readonly mirrorVertex: number[];
  readonly bodyHintCell: number[];
  readonly outwardNormals: number[];
  readonly stitches: Array<readonly [i: number, j: number, k: number, r: number]>;
  readonly stitchWelds: Array<readonly [a: number, b: number]>;
}

function getBodyStride(): number {
  return SEG_V + 1;
}

/** Evaluates spine centerline `(meanX, meanZ)` of the rest-pose body ring `u`. */
function sampleRingCenter(bodyRest: Float32Array, j: number, centerLineX: number): [number, number] {
  const stride = getBodyStride();
  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < SEG_V; i++) {
    const p3 = (j * stride + i) * 3;
    sumX += bodyRest[p3] ?? 0;
    sumZ += bodyRest[p3 + 2] ?? 0;
  }
  const meanX = sumX / SEG_V;
  const meanZ = sumZ / SEG_V;
  // Snap infinitesimal trig jitter to exact centerLineX when symmetric
  const xOut = Math.abs(meanX - centerLineX) < 1e-6 ? centerLineX : meanX;
  return [xOut, meanZ];
}

/** Bilinearly samples BioMorph's `(u, vFrac)` rest body surface, outward unit normal, and exact hosting triangle. */
function sampleBodySurface(
  bodyBuffers: Pick<MeshBuffers, 'restPos' | 'normals'>,
  uRaw: number,
  vRaw: number,
  centerLineX: number,
): GridSample {
  const u = clamp(uRaw, 0.015, 0.985);
  const vFrac = ((vRaw % 1) + 1) % 1;

  const fu = u * SEG_U;
  const j0 = Math.min(Math.floor(fu), SEG_U - 1);
  const j1 = j0 + 1;
  const tu = fu - j0;

  const fv = vFrac * SEG_V;
  const i0 = Math.min(Math.floor(fv), SEG_V - 1);
  const i1 = i0 + 1;
  const tv = fv - i0;

  const stride = getBodyStride();
  const a = j0 * stride + i0;
  const b = a + 1;
  const c = j1 * stride + i0;
  const d = c + 1;

  const w00 = (1 - tu) * (1 - tv);
  const w01 = (1 - tu) * tv;
  const w10 = tu * (1 - tv);
  const w11 = tu * tv;

  const { restPos, normals } = bodyBuffers;
  const x =
    (restPos[a * 3] ?? 0) * w00 +
    (restPos[b * 3] ?? 0) * w01 +
    (restPos[c * 3] ?? 0) * w10 +
    (restPos[d * 3] ?? 0) * w11;
  const y =
    (restPos[a * 3 + 1] ?? 0) * w00 +
    (restPos[b * 3 + 1] ?? 0) * w01 +
    (restPos[c * 3 + 1] ?? 0) * w10 +
    (restPos[d * 3 + 1] ?? 0) * w11;
  const z =
    (restPos[a * 3 + 2] ?? 0) * w00 +
    (restPos[b * 3 + 2] ?? 0) * w01 +
    (restPos[c * 3 + 2] ?? 0) * w10 +
    (restPos[d * 3 + 2] ?? 0) * w11;

  let nx =
    (normals[a * 3] ?? 0) * w00 +
    (normals[b * 3] ?? 0) * w01 +
    (normals[c * 3] ?? 0) * w10 +
    (normals[d * 3] ?? 0) * w11;
  let ny =
    (normals[a * 3 + 1] ?? 0) * w00 +
    (normals[b * 3 + 1] ?? 0) * w01 +
    (normals[c * 3 + 1] ?? 0) * w10 +
    (normals[d * 3 + 1] ?? 0) * w11;
  let nz =
    (normals[a * 3 + 2] ?? 0) * w00 +
    (normals[b * 3 + 2] ?? 0) * w01 +
    (normals[c * 3 + 2] ?? 0) * w10 +
    (normals[d * 3 + 2] ?? 0) * w11;

  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-8) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 0;
    nz = 1;
  }

  // Exact triangle & barycentric weights inside mirrored `buildIndices()` triangulation
  const quadIdx = j0 * SEG_V + i0;
  const halfSegV = SEG_V >> 1;
  let triIdx: number;
  let bary0: number;
  let bary1: number;
  let bary2: number;
  if (i0 < halfSegV) {
    if (tu + tv <= 1) {
      triIdx = quadIdx * 2;
      bary0 = 1 - tu - tv;
      bary1 = tv;
      bary2 = tu;
    } else {
      triIdx = quadIdx * 2 + 1;
      bary0 = 1 - tu;
      bary1 = tu + tv - 1;
      bary2 = 1 - tv;
    }
  } else {
    if (tu <= tv) {
      triIdx = quadIdx * 2;
      bary0 = 1 - tv;
      bary1 = tv - tu;
      bary2 = tu;
    } else {
      triIdx = quadIdx * 2 + 1;
      bary0 = 1 - tu;
      bary1 = tv;
      bary2 = tu - tv;
    }
  }

  const [sc0x, sc0z] = sampleRingCenter(restPos, j0, centerLineX);
  const [sc1x, sc1z] = sampleRingCenter(restPos, j1, centerLineX);
  const spineX = sc0x * (1 - tu) + sc1x * tu;
  const spineZ = sc0z * (1 - tu) + sc1z * tu;

  return {
    x,
    y,
    z,
    nx,
    ny,
    nz,
    triIdx,
    bary0,
    bary1,
    bary2,
    cellU: j0,
    cellV: i0,
    spineX,
    spineZ,
  };
}

function createAccum(): BuilderAccum {
  return {
    positions: [],
    restPos: [],
    uvs: [],
    indices: [],
    panelId: [],
    pinned: [],
    pinBodyTri: [],
    pinBodyBary: [],
    pinOffset: [],
    mirrorVertex: [],
    bodyHintCell: [],
    outwardNormals: [],
    stitches: [],
    stitchWelds: [],
  };
}

function addVertex(
  acc: BuilderAccum,
  panel: number,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  uTex: number,
  vTex: number,
  isPinned: boolean,
  sample: GridSample,
  centerLineX: number,
): number {
  const idx = acc.panelId.length;
  const xPos = Math.abs(px - centerLineX) < 1e-7 ? centerLineX : px;
  const xRest = Math.abs(rx - centerLineX) < 1e-7 ? centerLineX : rx;

  acc.positions.push(xPos, py, pz);
  acc.restPos.push(xRest, ry, rz);
  acc.uvs.push(uTex, vTex);
  acc.panelId.push(panel);
  acc.pinned.push(isPinned ? 1 : 0);
  acc.pinBodyTri.push(isPinned ? sample.triIdx : -1);
  acc.pinBodyBary.push(
    isPinned ? sample.bary0 : 0,
    isPinned ? sample.bary1 : 0,
    isPinned ? sample.bary2 : 0,
  );
  acc.pinOffset.push(
    isPinned ? xPos - sample.x : 0,
    isPinned ? py - sample.y : 0,
    isPinned ? pz - sample.z : 0,
  );
  acc.mirrorVertex.push(idx);
  acc.bodyHintCell.push(sample.cellU, sample.cellV);
  acc.outwardNormals.push(sample.nx, sample.ny, sample.nz);
  return idx;
}

function pushOutwardTri(acc: BuilderAccum, i0: number, i1: number, i2: number): void {
  const p = acc.positions;
  const n = acc.outwardNormals;
  const ax = p[i0 * 3] ?? 0;
  const ay = p[i0 * 3 + 1] ?? 0;
  const az = p[i0 * 3 + 2] ?? 0;
  const e1x = (p[i1 * 3] ?? 0) - ax;
  const e1y = (p[i1 * 3 + 1] ?? 0) - ay;
  const e1z = (p[i1 * 3 + 2] ?? 0) - az;
  const e2x = (p[i2 * 3] ?? 0) - ax;
  const e2y = (p[i2 * 3 + 1] ?? 0) - ay;
  const e2z = (p[i2 * 3 + 2] ?? 0) - az;

  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;

  const nx = (n[i0 * 3] ?? 0) + (n[i1 * 3] ?? 0) + (n[i2 * 3] ?? 0);
  const ny = (n[i0 * 3 + 1] ?? 0) + (n[i1 * 3 + 1] ?? 0) + (n[i2 * 3 + 1] ?? 0);
  const nz = (n[i0 * 3 + 2] ?? 0) + (n[i1 * 3 + 2] ?? 0) + (n[i2 * 3 + 2] ?? 0);

  if (cx * nx + cy * ny + cz * nz >= 0) {
    acc.indices.push(i0, i1, i2);
  } else {
    acc.indices.push(i0, i2, i1);
  }
}

/** Triangulates a rectangular `(rows x cols)` panel with outward CCW winding & mirrored diagonal split. */
function addMirroredGridPanel(
  acc: BuilderAccum,
  panelId: number,
  rows: number,
  cols: number,
  evalPoint: (r: number, c: number) => {
    px: number;
    py: number;
    pz: number;
    rx: number;
    ry: number;
    rz: number;
    isPinned: boolean;
    sample: GridSample;
  },
  centerLineX: number,
  diagMode: 'split-center' | 'flip-left' | 'flip-right',
  uTexOffset = 0,
): PanelSpec {
  const vertices: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const rowVerts: number[] = [];
    const vTex = uTexOffset + r / Math.max(1, rows - 1);
    for (let c = 0; c < cols; c++) {
      const uTex = c / Math.max(1, cols - 1);
      const pt = evalPoint(r, c);
      rowVerts.push(
        addVertex(
          acc,
          panelId,
          pt.px,
          pt.py,
          pt.pz,
          pt.rx,
          pt.ry,
          pt.rz,
          uTex,
          vTex,
          pt.isPinned,
          pt.sample,
          centerLineX,
        ),
      );
    }
    vertices.push(rowVerts);
  }

  const midCol = (cols - 1) >> 1;
  for (let r = 0; r < rows - 1; r++) {
    const row0 = vertices[r];
    const row1 = vertices[r + 1];
    if (!row0 || !row1) continue;
    for (let c = 0; c < cols - 1; c++) {
      const a = row0[c] ?? 0;
      const b = row0[c + 1] ?? 0;
      const cIdx = row1[c] ?? 0;
      const d = row1[c + 1] ?? 0;
      const useFirstHalf =
        diagMode === 'split-center' ? c < midCol : diagMode === 'flip-left';
      if (useFirstHalf) {
        pushOutwardTri(acc, a, b, cIdx);
        pushOutwardTri(acc, b, d, cIdx);
      } else {
        pushOutwardTri(acc, a, b, d);
        pushOutwardTri(acc, a, d, cIdx);
      }
    }
  }

  return { panelId, rows, cols, vertices };
}

function linkMirroredPanelSelf(acc: BuilderAccum, panel: PanelSpec): void {
  const { rows, cols, vertices } = panel;
  for (let r = 0; r < rows; r++) {
    const row = vertices[r];
    if (!row) continue;
    for (let c = 0; c < cols; c++) {
      const va = row[c] ?? 0;
      const vb = row[cols - 1 - c] ?? 0;
      acc.mirrorVertex[va] = vb;
    }
  }
}

function linkMirroredPanelPair(acc: BuilderAccum, left: PanelSpec, right: PanelSpec): void {
  const rows = Math.min(left.rows, right.rows);
  const cols = Math.min(left.cols, right.cols);
  for (let r = 0; r < rows; r++) {
    const rowL = left.vertices[r];
    const rowR = right.vertices[r];
    if (!rowL || !rowR) continue;
    for (let c = 0; c < cols; c++) {
      const va = rowL[c] ?? 0;
      const vb = rowR[cols - 1 - c] ?? 0;
      acc.mirrorVertex[va] = vb;
      acc.mirrorVertex[vb] = va;
    }
  }
}

function extractColumn(panel: PanelSpec, col: number): number[] {
  const out: number[] = [];
  for (let r = 0; r < panel.rows; r++) {
    out.push(panel.vertices[r]?.[col] ?? 0);
  }
  return out;
}

/** Connects two boundary edge strips `chainA` and `chainB` via `StitchEnergy` `(i, j, k, r)`. */
function addEdgeChainStitches(
  acc: BuilderAccum,
  chainA: readonly number[],
  chainB: readonly number[],
  startFrac = 0,
  endFrac = 1,
): void {
  const nA = chainA.length;
  const nB = chainB.length;
  if (nA < 2 || nB < 2) return;

  const startIdx = Math.max(0, Math.round(startFrac * (nA - 1)));
  const endIdx = Math.min(nA - 1, Math.round(endFrac * (nA - 1)));
  const bStartIdx = Math.max(0, Math.round(startFrac * (nB - 1)));
  const bEndIdx = Math.min(nB - 1, Math.round(endFrac * (nB - 1)));

  for (let ka = startIdx; ka <= endIdx; ka++) {
    const denom = Math.max(1, endIdx - startIdx);
    const t = (ka - startIdx) / denom;
    const fB = bStartIdx + t * (bEndIdx - bStartIdx);
    const b0 = Math.min(nB - 2, Math.max(0, Math.floor(fB)));
    const b1 = b0 + 1;
    const r = clamp(fB - b0, 0, 1);

    const va = chainA[ka] ?? 0;
    const vb0 = chainB[b0] ?? 0;
    const vb1 = chainB[b1] ?? 0;
    acc.stitches.push([va, vb0, vb1, r]);

    if (r <= 1e-4) {
      acc.stitchWelds.push([va, vb0]);
    } else if (r >= 1 - 1e-4) {
      acc.stitchWelds.push([va, vb1]);
    } else {
      acc.stitchWelds.push([va, vb0], [va, vb1]);
    }
  }
}

function buildStrapPair(
  acc: BuilderAccum,
  bodyBuffers: Pick<MeshBuffers, 'restPos' | 'normals'>,
  front: PanelSpec,
  back: PanelSpec,
  frontCols: readonly [number, number, number],
  backColsLeft: readonly [number, number, number],
  evalFrontUV: (r: number, c: number) => [number, number],
  evalBackUV: (r: number, c: number) => [number, number],
  uShoulderMax: number,
  clearance: number,
  fitScale: number,
  centerLineX: number,
  panelLeftId: number,
  panelRightId: number,
): void {
  const strapRows = 8;
  const strapCols = 3;

  const frontTopL: number[] = [];
  const frontTopR: number[] = [];
  const backTopL: number[] = [];
  const backTopR: number[] = [];
  const frontUVL: Array<[number, number]> = [];
  const backUVL: Array<[number, number]> = [];

  for (let k = 0; k < strapCols; k++) {
    const fcL = frontCols[k] ?? 0;
    const fcR = front.cols - 1 - fcL;
    const bcL = backColsLeft[k] ?? 0;
    const bcR = back.cols - 1 - bcL;
    frontTopL.push(front.vertices[front.rows - 1]?.[fcL] ?? 0);
    frontTopR.push(front.vertices[front.rows - 1]?.[fcR] ?? 0);
    backTopL.push(back.vertices[back.rows - 1]?.[bcL] ?? 0);
    backTopR.push(back.vertices[back.rows - 1]?.[bcR] ?? 0);
    frontUVL.push(evalFrontUV(front.rows - 1, fcL));
    backUVL.push(evalBackUV(back.rows - 1, bcL));
  }

  const sampleStrap = (isLeft: boolean, r: number, c: number) => {
    const s = r / (strapRows - 1); // 0 = front join -> 0.5 = shoulder crest -> 1 = back join
    const uvF = frontUVL[c] ?? [0.76, 0.35];
    const uvB = backUVL[c] ?? [0.72, 0.14];
    const uF = uvF[0];
    const vF = isLeft ? uvF[1] : 1 - uvF[1];
    const uB = uvB[0];
    const vB = isLeft ? uvB[1] : 1 - uvB[1];

    const arch = Math.sin(Math.PI * Math.pow(s, 0.92));
    const uLine = (1 - s) * uF + s * uB + (uShoulderMax - 0.5 * (uF + uB)) * arch;
    const vLine = (1 - s) * vF + s * vB;

    const sample = sampleBodySurface(bodyBuffers, uLine, vLine, centerLineX);
    const localClear = clearance + 0.004 * arch;
    const px = sample.x + sample.nx * localClear;
    const py = sample.y + sample.ny * localClear;
    const pz = sample.z + sample.nz * localClear;

    const radScale = clamp(0.5 + 0.5 * fitScale, 0.92, 1.06);
    const rx = sample.spineX + (px - sample.spineX) * radScale;
    const rz = sample.spineZ + (pz - sample.spineZ) * radScale;
    const isPinned = r === 3 || r === 4; // Pin only at top clavicle/shoulder crest
    return { px, py, pz, rx, ry: py, rz, isPinned, sample };
  };

  // Left strap (`c = 0..2`) and mirrored right strap (`c = 0..2` matching `frontTopR[2-c]`)
  const leftStrap = addMirroredGridPanel(
    acc,
    panelLeftId,
    strapRows,
    strapCols,
    (r, c) => sampleStrap(true, r, c),
    centerLineX,
    'flip-left',
    0.2,
  );
  const rightStrap = addMirroredGridPanel(
    acc,
    panelRightId,
    strapRows,
    strapCols,
    (r, c) => sampleStrap(false, r, strapCols - 1 - c),
    centerLineX,
    'flip-right',
    0.2,
  );

  linkMirroredPanelPair(acc, leftStrap, rightStrap);

  addEdgeChainStitches(acc, leftStrap.vertices[0] ?? [], frontTopL);
  addEdgeChainStitches(acc, leftStrap.vertices[strapRows - 1] ?? [], backTopL);

  const rightStrap0Rev = [...(rightStrap.vertices[0] ?? [])].reverse();
  const rightStrapTopRev = [...(rightStrap.vertices[strapRows - 1] ?? [])].reverse();
  addEdgeChainStitches(acc, rightStrap0Rev, frontTopR);
  addEdgeChainStitches(acc, rightStrapTopRev, backTopR);
}

/**
 * Generates a procedural symmetric single- or multi-panel garment wrapped outside BioMorph's live rest pose.
 * Returns `null` when `garment === 'none'`.
 */
export function buildGarment(
  garment: GarmentId,
  fabric: FabricPreset,
  fitScaleRaw: number,
  bodyBuffers: Pick<MeshBuffers, 'restPos' | 'normals'>,
  part: PartId,
  anatomy?: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>,
): ClothBuffers | null {
  if (garment === 'none') return null;

  const fitScale = clamp(fitScaleRaw, 0.86, 1.1);
  const girth = anatomy?.girth ?? 1.0;
  const centerLineX = (anatomy?.chestOffsetX ?? 0) * girth;
  const acc = createAccum();
  const baseClearance = 0.0085;

  const makeWrapPoint = (
    uFn: (r: number, c: number) => number,
    vFn: (r: number, c: number) => number,
    clearFn: (r: number, c: number) => number,
    pinFn: (r: number, c: number) => boolean,
    radialFitScale = fitScale,
  ) => {
    return (r: number, c: number) => {
      const u = uFn(r, c);
      const vFrac = vFn(r, c);
      const sample = sampleBodySurface(bodyBuffers, u, vFrac, centerLineX);
      const clear = clearFn(r, c);
      const px = sample.x + sample.nx * clear;
      const py = sample.y + sample.ny * clear;
      const pz = sample.z + sample.nz * clear;

      // Shrink/expand rest pose circumferentially around slice centerline while keeping clearance outside core
      const scaleXZ = radialFitScale;
      const rx = sample.spineX + (px - sample.spineX) * scaleXZ;
      const rz = sample.spineZ + (pz - sample.spineZ) * scaleXZ;
      return {
        px,
        py,
        pz,
        rx,
        ry: py,
        rz,
        isPinned: pinFn(r, c),
        sample,
      };
    };
  };

  if (garment === 'bralette') {
    const fRows = 13;
    const fCols = 21;
    const bRows = 9;
    const bCols = 17;

    const uSide0 = part === 'torso' ? 0.56 : 0.49;
    const uSide1 = part === 'torso' ? 0.72 : 0.69;

    const evalFrontUV = (r: number, c: number): [number, number] => {
      const tR = r / (fRows - 1);
      const colNorm = (c - ((fCols - 1) >> 1)) / ((fCols - 1) >> 1); // [-1..1]
      const absCol = Math.abs(colNorm);
      // Match side seams smoothly at |colNorm|=1, arch over breast apex (absCol~0.55), and gently scoop center gore
      const apexBump = Math.exp(-Math.pow((absCol - 0.55) / 0.28, 2));
      const sideBlend = 1 - Math.pow(absCol, 4);
      const uLow = uSide0 - (part === 'torso' ? 0.015 * sideBlend : 0);
      const uHigh = uSide1 + (part === 'torso' ? 0.055 * apexBump * sideBlend - 0.025 * Math.exp(-absCol * absCol * 16) : 0);
      return [uLow + tR * (uHigh - uLow), 0.25 + (c / (fCols - 1)) * 0.5];
    };
    const evalBackUV = (r: number, c: number): [number, number] => [
      uSide0 + (r / (bRows - 1)) * (uSide1 - uSide0),
      0.25 - (c / (bCols - 1)) * 0.5,
    ];

    const front = addMirroredGridPanel(
      acc,
      0,
      fRows,
      fCols,
      makeWrapPoint(
        (r, c) => evalFrontUV(r, c)[0],
        (r, c) => evalFrontUV(r, c)[1],
        () => baseClearance + 0.001,
        (r, c) => part !== 'torso' && r === fRows - 1 && (c === 3 || c === fCols - 4),
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, front);

    const back = addMirroredGridPanel(
      acc,
      1,
      bRows,
      bCols,
      makeWrapPoint(
        (r, c) => evalBackUV(r, c)[0],
        (r, c) => evalBackUV(r, c)[1],
        () => baseClearance + 0.001,
        () => false,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, back);

    addEdgeChainStitches(acc, extractColumn(front, 0), extractColumn(back, 0));
    addEdgeChainStitches(acc, extractColumn(front, fCols - 1), extractColumn(back, bCols - 1));

    if (part === 'torso') {
      buildStrapPair(
        acc,
        bodyBuffers,
        front,
        back,
        [3, 4, 5],
        [3, 4, 5],
        evalFrontUV,
        evalBackUV,
        0.855,
        baseClearance + 0.001,
        fitScale,
        centerLineX,
        2,
        3,
      );
    }
  } else if (garment === 'camisole') {
    const fRows = 17;
    const fCols = 21;
    const bRows = 15;
    const bCols = 17;

    const uSide0 = part === 'torso' ? 0.345 : 0.29;
    const uSide1 = part === 'torso' ? 0.725 : 0.69;

    const evalFrontUV = (r: number, c: number): [number, number] => {
      const tR = r / (fRows - 1);
      const colNorm = (c - ((fCols - 1) >> 1)) / ((fCols - 1) >> 1);
      const absCol = Math.abs(colNorm);
      const apexBump = Math.exp(-Math.pow((absCol - 0.55) / 0.28, 2));
      const sideBlend = 1 - Math.pow(absCol, 4);
      const uHigh = uSide1 + (part === 'torso' ? 0.048 * apexBump * sideBlend - 0.024 * Math.exp(-absCol * absCol * 16) : 0);
      return [uSide0 + tR * (uHigh - uSide0), 0.25 + (c / (fCols - 1)) * 0.5];
    };
    const evalBackUV = (r: number, c: number): [number, number] => [
      uSide0 + (r / (bRows - 1)) * (uSide1 - uSide0),
      0.25 - (c / (bCols - 1)) * 0.5,
    ];

    const front = addMirroredGridPanel(
      acc,
      0,
      fRows,
      fCols,
      makeWrapPoint(
        (r, c) => evalFrontUV(r, c)[0],
        (r, c) => evalFrontUV(r, c)[1],
        (r) => baseClearance + 0.002 + (1 - r / (fRows - 1)) * 0.005,
        (r, c) => part !== 'torso' && r === fRows - 1 && (c === 3 || c === fCols - 4),
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, front);

    const back = addMirroredGridPanel(
      acc,
      1,
      bRows,
      bCols,
      makeWrapPoint(
        (r, c) => evalBackUV(r, c)[0],
        (r, c) => evalBackUV(r, c)[1],
        (r) => baseClearance + 0.002 + (1 - r / (bRows - 1)) * 0.005,
        () => false,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, back);

    addEdgeChainStitches(acc, extractColumn(front, 0), extractColumn(back, 0));
    addEdgeChainStitches(acc, extractColumn(front, fCols - 1), extractColumn(back, bCols - 1));

    if (part === 'torso') {
      buildStrapPair(
        acc,
        bodyBuffers,
        front,
        back,
        [3, 4, 5],
        [3, 4, 5],
        evalFrontUV,
        evalBackUV,
        0.855,
        baseClearance + 0.002,
        fitScale,
        centerLineX,
        2,
        3,
      );
    }
  } else if (garment === 'waistband') {
    const fRows = 11;
    const fCols = 21;
    const bRows = 11;
    const bCols = 17;

    const [u0, u1] =
      part === 'torso'
        ? [0.30, 0.52]
        : part === 'glutes'
          ? [0.64, 0.86]
          : part === 'head'
            ? [0.14, 0.34]
            : [0.38, 0.58];

    const front = addMirroredGridPanel(
      acc,
      0,
      fRows,
      fCols,
      makeWrapPoint(
        (r) => u0 + (r / (fRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 + (c / (fCols - 1)) * 0.5,
        () => baseClearance,
        (r, c) => r === fRows - 1 && (c === 0 || c === (fCols - 1) >> 1 || c === fCols - 1),
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, front);

    const back = addMirroredGridPanel(
      acc,
      1,
      bRows,
      bCols,
      makeWrapPoint(
        (r) => u0 + (r / (bRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 - (c / (bCols - 1)) * 0.5,
        () => baseClearance,
        (r, c) => r === bRows - 1 && c === (bCols - 1) >> 1,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, back);

    addEdgeChainStitches(acc, extractColumn(front, 0), extractColumn(back, 0));
    addEdgeChainStitches(acc, extractColumn(front, fCols - 1), extractColumn(back, bCols - 1));
  } else if (garment === 'compression-sleeve') {
    const fRows = 19;
    const fCols = 15;
    const bRows = 19;
    const bCols = 15;

    const [u0, u1] =
      part === 'arm'
        ? [0.18, 0.78]
        : part === 'leg'
          ? [0.22, 0.82]
          : part === 'torso'
            ? [0.36, 0.78]
            : part === 'head'
              ? [0.12, 0.42]
              : [0.18, 0.72];

    const front = addMirroredGridPanel(
      acc,
      0,
      fRows,
      fCols,
      makeWrapPoint(
        (r) => u0 + (r / (fRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 + (c / (fCols - 1)) * 0.5,
        () => baseClearance,
        (r, c) => r === fRows - 1 && c % 2 === 0,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, front);

    const back = addMirroredGridPanel(
      acc,
      1,
      bRows,
      bCols,
      makeWrapPoint(
        (r) => u0 + (r / (bRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 - (c / (bCols - 1)) * 0.5,
        () => baseClearance,
        (r, c) => r === bRows - 1 && c % 2 === 0,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, back);

    addEdgeChainStitches(acc, extractColumn(front, 0), extractColumn(back, 0));
    addEdgeChainStitches(acc, extractColumn(front, fCols - 1), extractColumn(back, bCols - 1));
  } else if (garment === 'wrap-skirt') {
    const fRows = 15;
    const fCols = 21;
    const bRows = 15;
    const bCols = 19;

    const [u0, u1] =
      part === 'glutes'
        ? [0.14, 0.80]
        : part === 'torso'
          ? [0.10, 0.48]
          : part === 'leg'
            ? [0.46, 0.86]
            : [0.16, 0.54];

    const skirtClearance = (r: number): number => {
      const t = r / (fRows - 1); // 0 bottom hem -> 1 top waistband
      return baseClearance + (1 - t) * (1 - t) * 0.036;
    };

    const front = addMirroredGridPanel(
      acc,
      0,
      fRows,
      fCols,
      makeWrapPoint(
        (r) => u0 + (r / (fRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 + (c / (fCols - 1)) * 0.5,
        (r) => skirtClearance(r),
        (r, c) => r === fRows - 1 && c % 2 === 0,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, front);

    const back = addMirroredGridPanel(
      acc,
      1,
      bRows,
      bCols,
      makeWrapPoint(
        (r) => u0 + (r / (bRows - 1)) * (u1 - u0),
        (_r, c) => 0.25 - (c / (bCols - 1)) * 0.5,
        (r) => skirtClearance(r),
        (r, c) => r === bRows - 1 && c % 2 === 0,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, back);

    // Side seams stitch upper 80% leaving subtle lower hem slit
    addEdgeChainStitches(acc, extractColumn(front, 0), extractColumn(back, 0), 0.2, 1.0);
    addEdgeChainStitches(acc, extractColumn(front, fCols - 1), extractColumn(back, bCols - 1), 0.2, 1.0);
  } else if (garment === 'veil-drape') {
    const rows = 17;
    const cols = 25;
    const [u0, u1] =
      part === 'head'
        ? [0.14, 0.90]
        : part === 'torso'
          ? [0.44, 0.88]
          : [0.32, 0.88];

    // Drapes from top crown/neck down posterior & lateral sides (`v = 0` center)
    const veil = addMirroredGridPanel(
      acc,
      0,
      rows,
      cols,
      makeWrapPoint(
        (r) => u0 + (r / (rows - 1)) * (u1 - u0),
        (_r, c) => 0.34 - (c / (cols - 1)) * 0.68,
        (r) => {
          const t = r / (rows - 1);
          return baseClearance + 0.004 + (1 - t) * 0.032;
        },
        (r, c) => r === rows - 1 && Math.abs(c - ((cols - 1) >> 1)) <= 6,
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, veil);
  } else {
    // `'drape-sheet'`: single suspended anterior drape panel (`21 x 25 = 525` verts)
    const rows = 21;
    const cols = 25;
    const [u0, u1] =
      part === 'head'
        ? [0.22, 0.82]
        : part === 'glutes'
          ? [0.20, 0.78]
          : [0.36, 0.84];
    const vHalf = part === 'arm' || part === 'head' ? 0.20 : 0.19;

    const sheet = addMirroredGridPanel(
      acc,
      0,
      rows,
      cols,
      makeWrapPoint(
        (r) => u0 + (r / (rows - 1)) * (u1 - u0),
        (_r, c) => (part === 'glutes' ? 0.0 : 0.5) + ((c - ((cols - 1) >> 1)) / ((cols - 1) >> 1)) * vHalf,
        (r) => {
          const t = r / (rows - 1);
          return baseClearance + 0.008 + Math.sin(t * Math.PI) * 0.012;
        },
        (r, c) => r === rows - 1 && (c <= 2 || c >= cols - 3),
        clamp(0.5 + 0.5 * fitScale, 0.92, 1.06),
      ),
      centerLineX,
      'split-center',
    );
    linkMirroredPanelSelf(acc, sheet);
  }

  return createClothBuffers({
    garment,
    fabric,
    part,
    fitScale,
    centerLineX,
    positions: Float32Array.from(acc.positions),
    restPos: Float32Array.from(acc.restPos),
    uvs: Float32Array.from(acc.uvs),
    indices: Uint16Array.from(acc.indices),
    panelId: Uint8Array.from(acc.panelId),
    pinned: Uint8Array.from(acc.pinned),
    pinBodyTri: Int32Array.from(acc.pinBodyTri),
    pinBodyBary: Float32Array.from(acc.pinBodyBary),
    pinOffset: Float32Array.from(acc.pinOffset),
    mirrorVertex: Int32Array.from(acc.mirrorVertex),
    bodyHintCell: Int32Array.from(acc.bodyHintCell),
    stitches: acc.stitches,
    stitchWelds: acc.stitchWelds,
  });
}
