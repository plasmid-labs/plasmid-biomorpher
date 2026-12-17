// Substepped viscoelastic soft-body solver, biomechanical pulse, gravity-anchor settle,
// symmetric Jacobi shear smoothing, and Jacobi edge-length constraints (index.html §6 & §9).
// Pure on MeshBuffers: no DOM/window access, no direct state mutation, no audio/toast side effects.
import { SEG_U, SEG_V, VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import { computeSmoothNormals } from '../anatomy/normals';
import { updateVertexColors } from '../anatomy/vertexColors';
import { lerp } from '../core/math';
import type { AnatomyState, PhysicsState, ToolId, ViewMode } from '../state/studioState';

export type ToolMode = ToolId;

/** Grid edges are pulled back toward this multiple of their gravity-anchor rest length. */
export const EDGE_MAX_STRETCH = 2.5;
export const EDGE_ITERATIONS = 2;
export const SOFT_MAX_SUBSTEP = 0.024;

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SoftBodyInteractionInput {
  readonly active: boolean;
  readonly tool: ToolMode;
  readonly hitPoint: Vec3Like;
  readonly hitNormal: Vec3Like;
  readonly grabStartPoint: Vec3Like;
  readonly grabTargetPoint: Vec3Like;
  readonly prevPeakPressureKPa?: number;
}

export interface SoftBodyStepPeaks {
  peakDispMm: number;
  /** Uncalibrated force metric (`substepMaxForce * 0.42`, exponentially smoothed); kept identical to v3.7 HUD readout. */
  peakPressureKPa: number;
}

export interface SoftBodyStepParams {
  readonly physics: Readonly<PhysicsState>;
  readonly anatomy: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>;
  readonly viewMode: ViewMode;
  readonly baseHex: string;
  readonly clothReactionForces?: Float32Array;
}

/** Gravity-shifted vertical equilibrium offset shared by the solver and settleSoftTissue (#21). */
export function softGravSag(gravity: number): number {
  return (gravity - 1.0) * 0.022;
}

/** Gravity-shifted equilibrium Y coordinate for vertex byte/float index `p3 = idx * 3`. */
export function softAnchorY(
  restPos: Float32Array,
  compliance: Float32Array,
  p3: number,
  gravSag: number,
): number {
  return (restPos[p3 + 1] ?? 0) - gravSag * (compliance[p3 / 3] ?? 0);
}

/**
 * Applies a mirror-symmetric biomechanical impulse wave to compliant tissue vertices (#20).
 * Scalar terms use `|dx|`; the lateral component is odd in `dx` (exactly 0 on `centerLineX`).
 */
export function applyBiomechPulse(
  buffers: Pick<MeshBuffers, 'restPos' | 'velocities' | 'compliance'>,
  physics: Pick<Readonly<PhysicsState>, 'force'>,
  anatomy: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>,
): void {
  const { restPos, velocities, compliance } = buffers;
  const forceMag = 0.52 * physics.force;
  const centerLineX = (anatomy.chestOffsetX || 0.0) * anatomy.girth;

  for (let idx = 0; idx < VERT_COUNT; idx++) {
    const comp = compliance[idx] ?? 0;
    if (comp < 0.18) continue;
    const p3 = idx * 3;
    const dxC = (restPos[p3] ?? 0) - centerLineX;
    const adx = Math.abs(dxC);
    const side = adx < 0.000001 ? 0 : dxC > 0 ? 1 : -1;
    const wave = Math.sin((restPos[p3 + 1] ?? 0) * 9.0 + adx * 6.0);
    velocities[p3] = (velocities[p3] ?? 0) + side * 0.12 * comp * forceMag * wave;
    velocities[p3 + 1] = (velocities[p3 + 1] ?? 0) - 0.68 * comp * forceMag;
    velocities[p3 + 2] = (velocities[p3 + 2] ?? 0) + 0.35 * comp * forceMag * (0.5 + 0.5 * wave);
  }
}

/** Places all vertices at the gravity-shifted equilibrium anchor, zeroes velocities, and updates normals/colors (#21). */
export function settleSoftTissue(
  buffers: MeshBuffers,
  gravity: number,
  baseHex: string,
  viewMode: ViewMode,
): void {
  const { positions, restPos, velocities, compliance, indices, normals, clothPressure } = buffers;
  clothPressure.fill(0);
  const gravSag = softGravSag(gravity);
  for (let idx = 0; idx < VERT_COUNT; idx++) {
    const p3 = idx * 3;
    positions[p3] = restPos[p3] ?? 0;
    positions[p3 + 1] = softAnchorY(restPos, compliance, p3, gravSag);
    positions[p3 + 2] = restPos[p3 + 2] ?? 0;
    velocities[p3] = 0;
    velocities[p3 + 1] = 0;
    velocities[p3 + 2] = 0;
  }
  computeSmoothNormals(positions, indices, normals);
  updateVertexColors(buffers, baseHex, viewMode);
}

function softBodySubstep(
  buffers: MeshBuffers,
  subDt: number,
  params: SoftBodyStepParams,
  interaction?: SoftBodyInteractionInput,
): { maxDisp: number; maxForce: number } {
  const { positions, restPos, velocities, dispBuf, edgeCorrBuf, compliance, chestSide } = buffers;

  const stiffnessBase = params.physics.stiffness * 3.8;
  const dampingRatio = params.physics.damping;
  const poisson = params.physics.poisson;
  const gravSag = softGravSag(params.physics.gravity);
  const radius = params.physics.radius;
  const radius2 = radius * radius;
  const forceGain = params.physics.force;
  const centerLineX = (params.anatomy.chestOffsetX || 0.0) * params.anatomy.girth;

  const isTouching = Boolean(interaction?.active && interaction.tool !== 'orbit');
  const hx = interaction?.hitPoint.x ?? 0;
  const hy = interaction?.hitPoint.y ?? 0;
  const hz = interaction?.hitPoint.z ?? 0;
  const hnx = interaction?.hitNormal.x ?? 0;
  const hny = interaction?.hitNormal.y ?? 0;
  const hnz = interaction?.hitNormal.z ?? 0;

  const grabDx = (interaction?.grabTargetPoint.x ?? 0) - (interaction?.grabStartPoint.x ?? 0);
  const grabDy = (interaction?.grabTargetPoint.y ?? 0) - (interaction?.grabStartPoint.y ?? 0);
  const grabDz = (interaction?.grabTargetPoint.z ?? 0) - (interaction?.grabStartPoint.z ?? 0);

  let maxDisp = 0;
  let maxForce = 0;

  // Pass 1: Restoring spring toward gravity equilibrium, Gaussian touch/rim force & bilateral midline contact
  for (let idx = 0; idx < VERT_COUNT; idx++) {
    const p3 = idx * 3;
    const comp = compliance[idx] ?? 0;
    const px = positions[p3] ?? 0;
    const py = positions[p3 + 1] ?? 0;
    const pz = positions[p3 + 2] ?? 0;

    const rx = restPos[p3] ?? 0;
    const ry = softAnchorY(restPos, compliance, p3, gravSag);
    const rz = restPos[p3 + 2] ?? 0;

    const dxRest = px - rx;
    const dyRest = py - ry;
    const dzRest = pz - rz;

    const localK = stiffnessBase / Math.max(0.35, comp);
    let fx = -localK * dxRest;
    let fy = -localK * dyRest;
    let fz = -localK * dzRest;

    // Active interactive Poke / Grab / Pressure deformation
    if (isTouching && interaction) {
      const vx = px - hx;
      const vy = py - hy;
      const vz = pz - hz;
      const d2 = vx * vx + vy * vy + vz * vz;

      if (d2 < radius2 * 2.4) {
        const w = Math.exp(-d2 / (2.0 * radius2 * 0.34));
        const ringW = Math.exp(-Math.pow(Math.sqrt(d2) - radius * 0.85, 2) / (2.0 * radius2 * 0.14));
        const effComp = 0.45 + comp * 0.95;

        if (interaction.tool === 'poke' || interaction.tool === 'pressure') {
          const pressMag = (interaction.tool === 'pressure' ? 32.0 : 21.0) * forceGain * effComp;
          fx -= hnx * pressMag * w;
          fy -= hny * pressMag * w;
          fz -= hnz * pressMag * w;

          // Outward Poisson rim bulge heuristic along +hitNormal
          const bulgeMag = pressMag * poisson * 0.36 * ringW;
          fx += hnx * bulgeMag;
          fy += hny * bulgeMag;
          fz += hnz * bulgeMag;
          maxForce = Math.max(maxForce, pressMag * w);
        } else if (interaction.tool === 'grab') {
          const pullMag = 52.0 * forceGain * effComp * w;
          fx += grabDx * pullMag;
          fy += grabDy * pullMag;
          fz += grabDz * pullMag;
          maxForce = Math.max(maxForce, Math.hypot(grabDx, grabDy, grabDz) * pullMag);
        }
      }
    }

    // Midline bilateral contact repulsion for large or pressed breasts
    const cSide = chestSide[idx] ?? 0;
    if (cSide !== 0) {
      const barrier = Math.min(0.0035, Math.abs(rx - centerLineX) * 0.85);
      const signedX = (px - centerLineX) * cSide;
      if (signedX < barrier) {
        const pen = barrier - signedX;
        fx += cSide * pen * 220.0;
        fz += pen * 65.0;
      }
    }

    // Two-way garment reaction force (omitted when clothReactionForces === undefined for golden parity)
    const react = params.clothReactionForces;
    if (react !== undefined) {
      const rfx = react[p3] ?? 0;
      const rfy = react[p3 + 1] ?? 0;
      const rfz = react[p3 + 2] ?? 0;
      if (rfx !== 0 || rfy !== 0 || rfz !== 0) {
        const rMag = Math.hypot(rfx, rfy, rfz);
        const effMag = Math.min(rMag * 120.0, 24.0) * (0.15 + 0.85 * comp);
        const scale = effMag / rMag;
        fx += rfx * scale;
        fy += rfy * scale;
        fz += rfz * scale;
        maxForce = Math.max(maxForce, effMag);
      }
    }

    const damp = Math.exp(-dampingRatio * 14.0 * subDt);
    let vxNew = ((velocities[p3] ?? 0) + fx * subDt) * damp;
    let vyNew = ((velocities[p3 + 1] ?? 0) + fy * subDt) * damp;
    let vzNew = ((velocities[p3 + 2] ?? 0) + fz * subDt) * damp;

    // Clamp extreme velocities for guaranteed numerical stability
    const vMag = Math.hypot(vxNew, vyNew, vzNew);
    if (vMag > 4.5) {
      const sc = 4.5 / vMag;
      vxNew *= sc;
      vyNew *= sc;
      vzNew *= sc;
    }

    velocities[p3] = vxNew;
    velocities[p3 + 1] = vyNew;
    velocities[p3 + 2] = vzNew;

    let nxPos = px + vxNew * subDt;
    let nyPos = py + vyNew * subDt;
    let nzPos = pz + vzNew * subDt;

    // Elastic max-strain tether (prevents tearing mesh inside-out)
    const ox = nxPos - rx;
    const oy = nyPos - ry;
    const oz = nzPos - rz;
    const disp = Math.hypot(ox, oy, oz);
    const maxStretch = 0.145 * (0.65 + 0.55 * comp);
    if (disp > maxStretch) {
      const sc = maxStretch / disp;
      nxPos = rx + ox * sc;
      nyPos = ry + oy * sc;
      nzPos = rz + oz * sc;
    }

    positions[p3] = nxPos;
    positions[p3 + 1] = nyPos;
    positions[p3 + 2] = nzPos;
    if (disp > maxDisp) maxDisp = disp;
  }

  // Pass 2: Symmetric Jacobi lateral shear-coupling Laplacian smoothing (zero left-to-right sweep bias)
  const shearAlpha = 0.16;
  // Displacement is measured from the gravity anchor (not restPos) so smoothing is idle at equilibrium (#21).
  for (let k = 0; k < VERT_COUNT * 3; k += 3) {
    dispBuf[k] = (positions[k] ?? 0) - (restPos[k] ?? 0);
    dispBuf[k + 1] = (positions[k + 1] ?? 0) - softAnchorY(restPos, compliance, k, gravSag);
    dispBuf[k + 2] = (positions[k + 2] ?? 0) - (restPos[k + 2] ?? 0);
  }
  for (let j = 1; j < SEG_U; j++) {
    for (let i = 0; i < SEG_V; i++) {
      const idx = j * (SEG_V + 1) + i;
      const p3 = idx * 3;
      const iL = i === 0 ? SEG_V - 1 : i - 1;
      const iR = i + 1 === SEG_V ? 0 : i + 1;
      const idxL = (j * (SEG_V + 1) + iL) * 3;
      const idxR = (j * (SEG_V + 1) + iR) * 3;
      const idxU = ((j + 1) * (SEG_V + 1) + i) * 3;
      const idxD = ((j - 1) * (SEG_V + 1) + i) * 3;

      const curX = dispBuf[p3] ?? 0;
      const curY = dispBuf[p3 + 1] ?? 0;
      const curZ = dispBuf[p3 + 2] ?? 0;

      positions[p3] =
        (restPos[p3] ?? 0) +
        curX +
        (0.25 *
          ((dispBuf[idxL] ?? 0) + (dispBuf[idxR] ?? 0) + (dispBuf[idxU] ?? 0) + (dispBuf[idxD] ?? 0)) -
          curX) *
          shearAlpha;
      positions[p3 + 1] =
        softAnchorY(restPos, compliance, p3, gravSag) +
        curY +
        (0.25 *
          ((dispBuf[idxL + 1] ?? 0) +
            (dispBuf[idxR + 1] ?? 0) +
            (dispBuf[idxU + 1] ?? 0) +
            (dispBuf[idxD + 1] ?? 0)) -
          curY) *
          shearAlpha;
      positions[p3 + 2] =
        (restPos[p3 + 2] ?? 0) +
        curZ +
        (0.25 *
          ((dispBuf[idxL + 2] ?? 0) +
            (dispBuf[idxR + 2] ?? 0) +
            (dispBuf[idxU + 2] ?? 0) +
            (dispBuf[idxD + 2] ?? 0)) -
          curZ) *
          shearAlpha;
    }
    // Synchronize closing seam column i = SEG_V with i = 0
    const i0 = j * (SEG_V + 1) * 3;
    const iEnd = (j * (SEG_V + 1) + SEG_V) * 3;
    positions[iEnd] = positions[i0] ?? 0;
    positions[iEnd + 1] = positions[i0 + 1] ?? 0;
    positions[iEnd + 2] = positions[i0 + 2] ?? 0;
    velocities[iEnd] = velocities[i0] ?? 0;
    velocities[iEnd + 1] = velocities[i0 + 1] ?? 0;
    velocities[iEnd + 2] = velocities[i0 + 2] ?? 0;
  }

  // Pass 3: Order-independent Jacobi edge-length constraint passes (#15)
  for (let it = 0; it < EDGE_ITERATIONS; it++) {
    edgeCorrBuf.fill(0);
    for (let j = 0; j <= SEG_U; j++) {
      for (let i = 0; i < SEG_V; i++) {
        const a = (j * (SEG_V + 1) + i) * 3;
        for (let dir = 0; dir < 2; dir++) {
          if (dir === 1 && j === SEG_U) continue;
          const b =
            dir === 0
              ? (j * (SEG_V + 1) + (i + 1 === SEG_V ? 0 : i + 1)) * 3
              : ((j + 1) * (SEG_V + 1) + i) * 3;
          const rx = (restPos[b] ?? 0) - (restPos[a] ?? 0);
          // Rest edge measured between the gravity anchors so equilibrium is never constrained (#21).
          const ry = softAnchorY(restPos, compliance, b, gravSag) - softAnchorY(restPos, compliance, a, gravSag);
          const rz = (restPos[b + 2] ?? 0) - (restPos[a + 2] ?? 0);
          const restLen = Math.hypot(rx, ry, rz);
          if (restLen < 0.000001) continue;
          const ex = (positions[b] ?? 0) - (positions[a] ?? 0);
          const ey = (positions[b + 1] ?? 0) - (positions[a + 1] ?? 0);
          const ez = (positions[b + 2] ?? 0) - (positions[a + 2] ?? 0);
          const len = Math.hypot(ex, ey, ez);
          const maxLen = restLen * EDGE_MAX_STRETCH;
          if (len <= maxLen) continue;
          const f = (0.5 * (len - maxLen)) / len;
          edgeCorrBuf[a] = (edgeCorrBuf[a] ?? 0) + ex * f;
          edgeCorrBuf[a + 1] = (edgeCorrBuf[a + 1] ?? 0) + ey * f;
          edgeCorrBuf[a + 2] = (edgeCorrBuf[a + 2] ?? 0) + ez * f;
          edgeCorrBuf[b] = (edgeCorrBuf[b] ?? 0) - ex * f;
          edgeCorrBuf[b + 1] = (edgeCorrBuf[b + 1] ?? 0) - ey * f;
          edgeCorrBuf[b + 2] = (edgeCorrBuf[b + 2] ?? 0) - ez * f;
        }
      }
    }
    for (let j = 0; j <= SEG_U; j++) {
      const row = j * (SEG_V + 1);
      for (let i = 0; i < SEG_V; i++) {
        const p3 = (row + i) * 3;
        positions[p3] = (positions[p3] ?? 0) + (edgeCorrBuf[p3] ?? 0);
        positions[p3 + 1] = (positions[p3 + 1] ?? 0) + (edgeCorrBuf[p3 + 1] ?? 0);
        positions[p3 + 2] = (positions[p3 + 2] ?? 0) + (edgeCorrBuf[p3 + 2] ?? 0);
      }
      const i0 = row * 3;
      const iEnd = (row + SEG_V) * 3;
      positions[iEnd] = positions[i0] ?? 0;
      positions[iEnd + 1] = positions[i0 + 1] ?? 0;
      positions[iEnd + 2] = positions[i0 + 2] ?? 0;
    }
  }

  // Pass 4: Max-strain tether re-clamp after shear/edge positional passes
  for (let idx = 0; idx < VERT_COUNT; idx++) {
    const p3 = idx * 3;
    const comp = compliance[idx] ?? 0;
    const ry = softAnchorY(restPos, compliance, p3, gravSag);
    const ox = (positions[p3] ?? 0) - (restPos[p3] ?? 0);
    const oy = (positions[p3 + 1] ?? 0) - ry;
    const oz = (positions[p3 + 2] ?? 0) - (restPos[p3 + 2] ?? 0);
    const disp = Math.hypot(ox, oy, oz);
    const maxStretch = 0.145 * (0.65 + 0.55 * comp);
    if (disp > maxStretch) {
      const sc = maxStretch / disp;
      positions[p3] = (restPos[p3] ?? 0) + ox * sc;
      positions[p3 + 1] = ry + oy * sc;
      positions[p3 + 2] = (restPos[p3 + 2] ?? 0) + oz * sc;
    }
  }

  return { maxDisp, maxForce };
}

/**
 * Advances the viscoelastic soft-body solver by `dt` seconds using equal substeps (`<= SOFT_MAX_SUBSTEP`),
 * updates smooth seam-stitched normals (and heatmap vertex colors when active), and returns HUD peak metrics.
 */
export function stepSoftBodyPhysics(
  buffers: MeshBuffers,
  dt: number,
  params: SoftBodyStepParams,
  interaction?: SoftBodyInteractionInput,
): SoftBodyStepPeaks {
  const n = Math.max(1, Math.ceil(dt / SOFT_MAX_SUBSTEP - 0.000001));
  const subDt = dt / n;
  let substepMaxDisp = 0;
  let substepMaxForce = 0;

  for (let s = 0; s < n; s++) {
    const { maxDisp, maxForce } = softBodySubstep(buffers, subDt, params, interaction);
    if (maxDisp > substepMaxDisp) substepMaxDisp = maxDisp;
    if (maxForce > substepMaxForce) substepMaxForce = maxForce;
  }

  computeSmoothNormals(buffers.positions, buffers.indices, buffers.normals);
  if (params.viewMode === 'heatmap') {
    updateVertexColors(buffers, params.baseHex, params.viewMode);
  }

  return {
    peakDispMm: substepMaxDisp * 1000.0,
    // Uncalibrated force readout (`maxForce * 0.42`), smoothed identically to v3.7 interaction.peakPressureKPa.
    peakPressureKPa: lerp(interaction?.prevPeakPressureKPa ?? 0, substepMaxForce * 0.42, 0.25),
  };
}
