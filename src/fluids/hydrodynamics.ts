// Continuous manifold bio-fluid hydrodynamics: droplets, coalescence, trails & instance matrices (index.html §8, L2153–2239, L2317–2333, L2392–2718).
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { MeshBuffers } from '../anatomy/meshBuffers';
import { clamp, lerp, smoothstep } from '../core/math';
import type { FluidState } from '../state/studioState';
import { sampleSurfaceContinuous } from './surfaceSampler';
import { createWetTrailCanvas, type WetTrailCanvas } from './wetTrailCanvas';

export const MAX_DROPLETS = 220;
export const TRAIL_SEGMENTS = 5;

export type RngFn = () => number;

export function createMulberry32(seed: number): RngFn {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DropletState {
  u: number;
  v: number;
  vu: number;
  vv: number;
  mass: number;
  fade: number;
  seed: number;
  detached: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  speed3D: number;
  trailCount: number;
  trailAccum: number;
  trailPos: Float32Array;
  trailNorm: Float32Array;
  trailDir: Float32Array;
  trailRad: Float32Array;
}

export interface InstancedMeshSink {
  setMatrixAt(index: number, matrix: Matrix4): void;
  instanceMatrix: { needsUpdate: boolean };
}

export interface BioFluidSimulation {
  droplets: DropletState[];
  wetTrail: WetTrailCanvas;
  dropletMatrices: Float32Array;
  trailMatrices: Float32Array;
  dropletSink?: InstancedMeshSink;
  trailSink?: InstancedMeshSink;
}

export interface CreateBioFluidSimulationOptions {
  rng?: RngFn;
  wetTrail?: WetTrailCanvas;
  dropletSink?: InstancedMeshSink;
  trailSink?: InstancedMeshSink;
}

export interface UpdateBioFluidsResult {
  activeCount: number;
  paintedTrail: boolean;
}

// Reusable scratch vectors & basis matrix (zero per-frame GC allocation)
const fPos = new Vector3();
const fNorm = new Vector3();
const fTu = new Vector3();
const fTv = new Vector3();
const fDir = new Vector3();
const fSide = new Vector3();
const fBasisMat = new Matrix4();
const fDropQuat = new Quaternion();
const fDropScale = new Vector3();
const fDropPos = new Vector3();
const fZeroMat = new Matrix4().makeScale(0.00001, 0.00001, 0.00001);
fZeroMat.setPosition(0, -99, 0);

export function spawnDropletState(
  d: DropletState,
  randomizeHeight: boolean,
  rng: RngFn = Math.random,
): void {
  d.u = randomizeHeight ? 0.18 + rng() * 0.74 : 0.64 + rng() * 0.28;
  d.v = rng();
  d.vu = 0;
  d.vv = 0;
  d.mass = randomizeHeight ? 0.28 + rng() * 0.95 : 0.14 + rng() * 0.34;
  d.fade = randomizeHeight ? 1.0 : 0.0;
  d.seed = rng() * 62.8318;
  d.detached = false;
  d.px = 0;
  d.py = -99;
  d.pz = 0;
  d.vx = 0;
  d.vy = 0;
  d.vz = 0;
  d.speed3D = 0;
  d.trailCount = 0;
  d.trailAccum = 0;
}

export function createBioFluidSimulation(
  options?: CreateBioFluidSimulationOptions,
): BioFluidSimulation {
  const rng = options?.rng ?? Math.random;
  const wetTrail = options?.wetTrail ?? createWetTrailCanvas();
  const droplets: DropletState[] = [];
  const dropletMatrices = new Float32Array(MAX_DROPLETS * 16);
  const trailMatrices = new Float32Array(MAX_DROPLETS * TRAIL_SEGMENTS * 16);

  for (let k = 0; k < MAX_DROPLETS; k++) {
    const d: DropletState = {
      u: 0,
      v: 0,
      vu: 0,
      vv: 0,
      mass: 0,
      fade: 0,
      seed: 0,
      detached: false,
      px: 0,
      py: -99,
      pz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      speed3D: 0,
      trailCount: 0,
      trailAccum: 0,
      trailPos: new Float32Array(TRAIL_SEGMENTS * 3),
      trailNorm: new Float32Array(TRAIL_SEGMENTS * 3),
      trailDir: new Float32Array(TRAIL_SEGMENTS * 3),
      trailRad: new Float32Array(TRAIL_SEGMENTS),
    };
    spawnDropletState(d, true, rng);
    droplets.push(d);

    fZeroMat.toArray(dropletMatrices, k * 16);
    const tBase = k * TRAIL_SEGMENTS;
    for (let s = 0; s < TRAIL_SEGMENTS; s++) {
      fZeroMat.toArray(trailMatrices, (tBase + s) * 16);
    }
  }

  return {
    droplets,
    wetTrail,
    dropletMatrices,
    trailMatrices,
    dropletSink: options?.dropletSink,
    trailSink: options?.trailSink,
  };
}

export function clearDropletTrails(sim: BioFluidSimulation): void {
  for (let k = 0; k < sim.droplets.length; k++) {
    const d = sim.droplets[k];
    if (d) d.trailCount = 0;
  }
}

export function surgeFluidRivulets(
  sim: BioFluidSimulation,
  fluid: Readonly<FluidState>,
  rng: RngFn = Math.random,
): FluidState {
  const nextFluid: FluidState =
    fluid.type === 'none'
      ? {
          ...fluid,
          type: 'sweat',
          wetness: 0.48,
          secretionRate: 0.68,
          viscosity: 0.18,
        }
      : { ...fluid };

  const activeCount = Math.floor(nextFluid.secretionRate * MAX_DROPLETS);
  for (let k = 0; k < activeCount; k++) {
    const d = sim.droplets[k];
    if (!d) continue;
    d.mass = Math.min(2.1, d.mass + 0.55 + rng() * 0.45);
    d.vu -= 0.045 + rng() * 0.055;
  }
  return nextFluid;
}

function writeDropletMatrix(sim: BioFluidSimulation, index: number, mat: Matrix4): void {
  mat.toArray(sim.dropletMatrices, index * 16);
  sim.dropletSink?.setMatrixAt(index, mat);
}

function writeTrailMatrix(sim: BioFluidSimulation, index: number, mat: Matrix4): void {
  mat.toArray(sim.trailMatrices, index * 16);
  sim.trailSink?.setMatrixAt(index, mat);
}

export function updateBioFluids(
  sim: BioFluidSimulation,
  buffers: Pick<MeshBuffers, 'positions' | 'normals'>,
  dt: number,
  fluid: Readonly<FluidState>,
  gravity: number,
  rng: RngFn = Math.random,
): UpdateBioFluidsResult {
  const activeCount =
    fluid.type === 'none' ? 0 : Math.floor(fluid.secretionRate * MAX_DROPLETS);

  // Gentle evaporation of the UV-space wet-trail film canvas. Runs before the early return
  // below so painted trails keep drying at droplet density 0 while a fluid type is selected.
  sim.wetTrail.stepEvaporation(dt, fluid.type);

  if (activeCount === 0) {
    for (let k = 0; k < MAX_DROPLETS; k++) {
      writeDropletMatrix(sim, k, fZeroMat);
      const tBase = k * TRAIL_SEGMENTS;
      for (let s = 0; s < TRAIL_SEGMENTS; s++) {
        writeTrailMatrix(sim, tBase + s, fZeroMat);
      }
    }
    if (sim.dropletSink) sim.dropletSink.instanceMatrix.needsUpdate = true;
    if (sim.trailSink) sim.trailSink.instanceMatrix.needsUpdate = true;
    return { activeCount: 0, paintedTrail: false };
  }

  const gravityFactor = Math.max(0.0, gravity);
  const visc = clamp(fluid.viscosity, 0.05, 1.0);
  const adhesion = clamp(fluid.adhesion !== undefined ? fluid.adhesion : 0.36, 0.05, 0.95);
  const beadMult = fluid.beadScale;
  const typeSlip = fluid.type === 'sweat' ? 1.18 : fluid.type === 'oil' ? 0.78 : 0.62;

  // 2 semi-implicit Euler substeps for silky-smooth, frame-rate-independent flow
  const SUBSTEPS = 2;
  const subDt = Math.min(dt, 0.04) / SUBSTEPS;
  const gMag = 1.95 * gravityFactor * typeSlip;
  const dragCoeff = 2.6 + visc * 14.5;
  const pinBase = adhesion * (0.55 + visc * 0.65);

  let paintedTrail = false;

  for (let step = 0; step < SUBSTEPS; step++) {
    for (let k = 0; k < activeCount; k++) {
      const d = sim.droplets[k];
      if (!d) continue;

      // Smooth nucleation fade-in (zero abrupt popping)
      d.fade = Math.min(1.0, d.fade + subDt * 1.65);

      // Detached free-falling droplet under 3D gravity (off steep overhangs)
      if (d.detached) {
        d.vy -= 3.8 * Math.max(0.15, gravityFactor) * subDt;
        d.px += d.vx * subDt;
        d.py += d.vy * subDt;
        d.pz += d.vz * subDt;
        d.speed3D = Math.hypot(d.vx, d.vy, d.vz);
        if (d.py < -0.82) {
          spawnDropletState(d, false, rng);
        }
        continue;
      }

      // Slow secretion condensation growth on skin
      d.mass = Math.min(2.2, d.mass + (0.045 + 0.085 * fluid.secretionRate) * subDt);

      const prevU = d.u;
      const prevV = d.v;
      sampleSurfaceContinuous(buffers, d.u, d.v, fPos, fNorm, fTu, fTv);

      // Project gravity vector g = (0, -gMag, 0) onto the local manifold tangent plane
      const gDotN = -gMag * fNorm.y;
      const gtX = -gDotN * fNorm.x;
      const gtY = -gMag - gDotN * fNorm.y;
      const gtZ = -gDotN * fNorm.z;
      const gtMag = Math.hypot(gtX, gtY, gtZ);

      // Capillary adhesion / stick-slip threshold with subtle skin micro-texture heterogeneity
      const microPin = 0.82 + 0.36 * Math.sin(d.u * 42.0 + d.seed) * Math.cos(d.v * 34.0 - d.seed);
      const driveRatio = d.mass * gtMag - pinBase * microPin;

      if (driveRatio > 0.0 && gtMag > 0.001) {
        const effAccel = driveRatio / Math.max(0.28, d.mass) / gtMag;
        const ax = gtX * effAccel;
        const ay = gtY * effAccel;
        const az = gtZ * effAccel;

        // Convert 3D tangent acceleration into manifold parametric acceleration (au, av)
        const tu2 = Math.max(fTu.lengthSq(), 0.015);
        const tv2 = Math.max(fTv.lengthSq(), 0.015);
        const au = (ax * fTu.x + ay * fTu.y + az * fTu.z) / tu2;
        let av = (ax * fTv.x + ay * fTv.y + az * fTv.z) / tv2;

        // Subtle curl-like skin micro-channel meander so rivulets weave organically
        const meander = Math.sin(d.u * 29.0 + d.v * 18.0 + d.seed) * 0.045 * (1.0 - 0.5 * visc);
        av += meander * Math.min(1.0, Math.abs(au) * 1.4);

        d.vu += au * subDt;
        d.vv += av * subDt;
      }

      // Viscous linear mass-adjusted drag (heavier droplets carry more momentum and slide faster)
      const damp = Math.exp(-(dragCoeff / (0.65 + 0.55 * d.mass)) * subDt);
      d.vu *= damp;
      d.vv *= damp;

      // Clamp parametric velocities to keep motion smooth and physically bounded
      d.vu = clamp(d.vu, -0.58, 0.22);
      d.vv = clamp(d.vv, -0.32, 0.32);

      // Semi-implicit Euler parametric advection
      d.u += d.vu * subDt;
      d.v = (((d.v + d.vv * subDt) % 1.0) + 1.0) % 1.0;

      // Exact 3D tangent velocity magnitude for elongation & trail painting
      const vx3 = fTu.x * d.vu + fTv.x * d.vv;
      const vy3 = fTu.y * d.vu + fTv.y * d.vv;
      const vz3 = fTu.z * d.vu + fTv.z * d.vv;
      d.speed3D = Math.hypot(vx3, vy3, vz3);

      // Overhang detachment: heavy beads on steep undersides detach and drip freely
      if (fNorm.y < -0.58 && d.mass > 0.78 && gravityFactor > 0.30 && d.u > 0.14) {
        d.detached = true;
        d.px = fPos.x + fNorm.x * 0.004;
        d.py = fPos.y + fNorm.y * 0.004;
        d.pz = fPos.z + fNorm.z * 0.004;
        d.vx = vx3 * 0.55;
        d.vy = Math.min(-0.04, vy3 * 0.55);
        d.vz = vz3 * 0.55;
        d.trailCount = 0;
        continue;
      }

      // Smooth fade-out & respawn near the lower anatomical boundary
      if (d.u < 0.065) {
        d.fade -= subDt * 3.5;
        if (d.fade <= 0.02 || d.u < 0.03) {
          spawnDropletState(d, false, rng);
          continue;
        }
      }

      // Paint continuous wet-film streak onto the dermis shader canvas when flowing
      if (step === SUBSTEPS - 1 && d.speed3D > 0.012 && d.fade > 0.25) {
        const radVis = Math.pow(d.mass, 0.34) * beadMult;
        sim.wetTrail.paintWetTrailSegment(
          prevV,
          prevU,
          d.v,
          d.u,
          1.4 + radVis * 1.9,
          0.26 + 0.38 * Math.min(1, d.speed3D * 4.5),
        );
        paintedTrail = true;
        // Slight mass loss to the wet film behind the droplet
        d.mass = Math.max(0.24, d.mass - d.speed3D * 0.065 * subDt);
      }
    }
  }

  // Droplet coalescence: overtaking/adjacent surface droplets merge mass for organic cascades
  const mergeDistU = 0.016;
  const mergeDistV = 0.018;
  for (let k = 0; k < activeCount; k++) {
    const a = sim.droplets[k];
    if (!a || a.detached || a.fade < 0.35) continue;
    for (let m = k + 1; m < activeCount; m++) {
      const b = sim.droplets[m];
      if (!b || b.detached || b.fade < 0.35) continue;
      const du = a.u - b.u;
      if (Math.abs(du) > mergeDistU) continue;
      let dv = a.v - b.v;
      if (dv > 0.5) dv -= 1.0;
      if (dv < -0.5) dv += 1.0;
      if (Math.abs(dv) < mergeDistV && du * du + dv * dv < mergeDistU * mergeDistU) {
        // Larger/faster droplet absorbs the smaller bead
        const big = a.mass >= b.mass ? a : b;
        const small = big === a ? b : a;
        const totalMass = Math.min(2.35, big.mass + small.mass * 0.72);
        big.vu = (big.vu * big.mass + small.vu * small.mass) / Math.max(0.2, totalMass);
        big.vv = (big.vv * big.mass + small.vv * small.mass) / Math.max(0.2, totalMass);
        big.mass = totalMass;
        spawnDropletState(small, false, rng);
      }
    }
  }

  if (paintedTrail) {
    sim.wetTrail.markNeedsUpdate();
  }

  // Render smoothly oriented meniscus droplets & tapered rivulet wake segments
  for (let k = 0; k < MAX_DROPLETS; k++) {
    const tBase = k * TRAIL_SEGMENTS;
    if (k >= activeCount) {
      writeDropletMatrix(sim, k, fZeroMat);
      for (let s = 0; s < TRAIL_SEGMENTS; s++) {
        writeTrailMatrix(sim, tBase + s, fZeroMat);
      }
      continue;
    }

    const d = sim.droplets[k];
    if (!d) continue;
    const massRad = Math.pow(d.mass, 0.34) * beadMult * smoothstep(0.0, 1.0, d.fade);

    if (d.detached) {
      // Free-falling aerodynamic teardrop
      fDropPos.set(d.px, d.py, d.pz);
      fDir.set(d.vx, d.vy, d.vz);
      if (fDir.lengthSq() > 0.00001) fDir.normalize();
      else fDir.set(0, -1, 0);
      fNorm.set(1, 0, 0);
      if (Math.abs(fDir.dot(fNorm)) > 0.9) fNorm.set(0, 0, 1);
      fSide.crossVectors(fDir, fNorm).normalize();
      fNorm.crossVectors(fSide, fDir).normalize();
      fBasisMat.makeBasis(fSide, fDir, fNorm);
      fDropQuat.setFromRotationMatrix(fBasisMat);
      const stretch = 1.0 + Math.min(1.4, d.speed3D * 1.1);
      fDropScale.set(massRad * 0.78, massRad * stretch, massRad * 0.78);
      fBasisMat.compose(fDropPos, fDropQuat, fDropScale);
      writeDropletMatrix(sim, k, fBasisMat);
      for (let s = 0; s < TRAIL_SEGMENTS; s++) {
        writeTrailMatrix(sim, tBase + s, fZeroMat);
      }
      continue;
    }

    sampleSurfaceContinuous(buffers, d.u, d.v, fPos, fNorm, fTu, fTv);

    // Local flow tangent vector aligned to actual velocity (or steepest descent when pinned)
    fDir.set(
      fTu.x * d.vu + fTv.x * d.vv,
      fTu.y * d.vu + fTv.y * d.vv,
      fTu.z * d.vu + fTv.z * d.vv,
    );
    if (fDir.lengthSq() < 0.00002) {
      // Tangent projection of downward gravity for stationary meniscus orientation
      fDir.set(fNorm.y * fNorm.x, fNorm.y * fNorm.y - 1.0, fNorm.y * fNorm.z);
    }
    // Project strictly into surface tangent plane
    fDir.addScaledVector(fNorm, -fDir.dot(fNorm));
    if (fDir.lengthSq() > 0.000001) fDir.normalize();
    else fDir.set(0, -1, 0);

    fSide.crossVectors(fDir, fNorm).normalize();
    fDir.crossVectors(fNorm, fSide).normalize();

    // Orthonormal basis: X = width across flow, Y = along flow direction, Z = surface normal
    fBasisMat.makeBasis(fSide, fDir, fNorm);
    fDropQuat.setFromRotationMatrix(fBasisMat);

    // Realistic contact-angle flattened meniscus that elongates smoothly with flow speed
    const flowStretch = 1.0 + Math.min(1.45, d.speed3D * 4.8);
    const contactFlat = lerp(0.56, 0.36, clamp(d.speed3D * 3.5 + (1.0 - adhesion) * 0.3, 0, 1));
    const sx = massRad * (0.94 / Math.sqrt(flowStretch));
    const sy = massRad * flowStretch;
    const sz = massRad * contactFlat;

    // Hug the dermis cleanly (embedded slightly so zero air gap is visible at grazing angles)
    fDropPos.copy(fPos).addScaledVector(fNorm, 0.0014 * massRad);
    fBasisMat.compose(fDropPos, fDropQuat, fDropScale.set(sx, sy, sz));
    writeDropletMatrix(sim, k, fBasisMat);

    // Record smooth continuous wake history behind moving droplets
    d.trailAccum += d.speed3D * dt;
    const sampleSpacing = 0.0042 * Math.max(0.7, beadMult);
    if (d.speed3D > 0.014 && d.trailAccum >= sampleSpacing) {
      d.trailAccum = 0;
      for (let s = TRAIL_SEGMENTS - 1; s > 0; s--) {
        const dst = s * 3;
        const src = (s - 1) * 3;
        d.trailPos[dst] = d.trailPos[src] ?? 0;
        d.trailPos[dst + 1] = d.trailPos[src + 1] ?? 0;
        d.trailPos[dst + 2] = d.trailPos[src + 2] ?? 0;
        d.trailNorm[dst] = d.trailNorm[src] ?? 0;
        d.trailNorm[dst + 1] = d.trailNorm[src + 1] ?? 0;
        d.trailNorm[dst + 2] = d.trailNorm[src + 2] ?? 0;
        d.trailDir[dst] = d.trailDir[src] ?? 0;
        d.trailDir[dst + 1] = d.trailDir[src + 1] ?? 0;
        d.trailDir[dst + 2] = d.trailDir[src + 2] ?? 0;
        d.trailRad[s] = d.trailRad[s - 1] ?? 0;
      }
      d.trailPos[0] = fPos.x;
      d.trailPos[1] = fPos.y;
      d.trailPos[2] = fPos.z;
      d.trailNorm[0] = fNorm.x;
      d.trailNorm[1] = fNorm.y;
      d.trailNorm[2] = fNorm.z;
      d.trailDir[0] = fDir.x;
      d.trailDir[1] = fDir.y;
      d.trailDir[2] = fDir.z;
      d.trailRad[0] = massRad;
      if (d.trailCount < TRAIL_SEGMENTS) d.trailCount++;
    } else if (d.speed3D <= 0.012 && d.trailCount > 0) {
      // Smoothly retract wake when droplet slows down and pins to skin
      for (let s = 0; s < d.trailCount; s++) {
        d.trailRad[s] = (d.trailRad[s] ?? 0) * Math.exp(-4.5 * dt);
      }
      if ((d.trailRad[0] ?? 0) < 0.04) d.trailCount = 0;
    }

    // Render smoothly tapered rivulet wake segments
    for (let s = 0; s < TRAIL_SEGMENTS; s++) {
      const trailRadS = d.trailRad[s] ?? 0;
      if (s >= d.trailCount || trailRadS < 0.05) {
        writeTrailMatrix(sim, tBase + s, fZeroMat);
        continue;
      }
      const o3 = s * 3;
      const taper = 1.0 - (s + 0.5) / (TRAIL_SEGMENTS + 0.6);
      const rSeg = trailRadS * taper;
      fNorm.set(d.trailNorm[o3] ?? 0, d.trailNorm[o3 + 1] ?? 0, d.trailNorm[o3 + 2] ?? 0);
      fDir.set(d.trailDir[o3] ?? 0, d.trailDir[o3 + 1] ?? 0, d.trailDir[o3 + 2] ?? 0);
      fSide.crossVectors(fDir, fNorm).normalize();
      fBasisMat.makeBasis(fSide, fDir, fNorm);
      fDropQuat.setFromRotationMatrix(fBasisMat);
      fDropPos.set(
        (d.trailPos[o3] ?? 0) + fNorm.x * 0.0009 * rSeg,
        (d.trailPos[o3 + 1] ?? 0) + fNorm.y * 0.0009 * rSeg,
        (d.trailPos[o3 + 2] ?? 0) + fNorm.z * 0.0009 * rSeg,
      );
      fDropScale.set(rSeg * 0.56, rSeg * 1.48, rSeg * 0.24);
      fBasisMat.compose(fDropPos, fDropQuat, fDropScale);
      writeTrailMatrix(sim, tBase + s, fBasisMat);
    }
  }

  if (sim.dropletSink) sim.dropletSink.instanceMatrix.needsUpdate = true;
  if (sim.trailSink) sim.trailSink.instanceMatrix.needsUpdate = true;

  return { activeCount, paintedTrail };
}
