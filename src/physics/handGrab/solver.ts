// Grab solver: compliant tissue on bone, non-penetrating capsule contact and a force-limited hand.
// Typed copy of createGrabSolver in singles/v3.7-hand-grab/index.html; tests/physics/handGrab.test.ts
// requires both to give identical results. Theory: docs/wiki/Theory-XPBD-Soft-Body-Grabbing.md §6.
// Pure numeric module: no DOM, no Three.js.
// Units: positions in scene units, mass in kg, time in s. One scene unit is `sceneToMeters` metres, so a
// multiplier lambda [kg * scene] is the force lambda / h^2 * sceneToMeters in newtons.
import { clamp } from '../../core/math';

export interface FingerSpec {
  readonly name: string;
  readonly isThumb: boolean;
  readonly base: readonly [number, number, number];
  readonly euler: readonly [number, number, number];
  readonly lengths: readonly [number, number, number];
  readonly radii: readonly [number, number, number];
}

export interface PalmSpec {
  readonly a: readonly [number, number, number];
  readonly b: readonly [number, number, number];
  readonly r: number;
}

export interface GrabSolverOptions {
  /** Columns around the limb; must be even. */
  readonly segU: number;
  readonly segV: number;
  readonly sceneToMeters: number;
  /** Cuts quads along the other diagonal, to match a render mesh with that layout. */
  readonly flipDiagonals?: boolean;
}

/** Writes the rest position at (u, v) into `out` and returns how firmly it is pinned to bone (0..1). */
export type SurfaceEvaluator = (u: number, v: number, out: number[]) => number;

export type GrabSolver = ReturnType<typeof createGrabSolver>;

export const FINGER_SPECS: readonly FingerSpec[] = [
  { name: 'Thumb',  isThumb: true,  base: [-0.128, -0.050, -0.022], euler: [0.28, 0.55, 0.78],  lengths: [0.135, 0.115, 0.095], radii: [0.046, 0.042, 0.038] },
  { name: 'Index',  isThumb: false, base: [-0.108, 0.150, -0.005],  euler: [0, 0, 0.11],        lengths: [0.155, 0.105, 0.088], radii: [0.040, 0.036, 0.033] },
  { name: 'Middle', isThumb: false, base: [-0.036, 0.160, -0.002],  euler: [0, 0, 0.02],        lengths: [0.172, 0.118, 0.092], radii: [0.041, 0.037, 0.034] },
  { name: 'Ring',   isThumb: false, base: [0.036, 0.152, -0.004],   euler: [0, 0, -0.06],       lengths: [0.158, 0.108, 0.086], radii: [0.039, 0.035, 0.032] },
  { name: 'Pinky',  isThumb: false, base: [0.104, 0.130, -0.010],   euler: [0, 0, -0.15],       lengths: [0.128, 0.088, 0.075], radii: [0.035, 0.031, 0.029] }
];
// Rigid palm capsules in the hand frame: 4 metacarpals, thenar cushion, wrist.
export const PALM_SPECS: readonly PalmSpec[] = [
  { a: [-0.090, -0.110, -0.004], b: [-0.108, 0.150, -0.004], r: 0.047 },
  { a: [-0.032, -0.120, -0.002], b: [-0.036, 0.160, -0.002], r: 0.048 },
  { a: [0.030, -0.120, -0.002],  b: [0.036, 0.152, -0.002],  r: 0.047 },
  { a: [0.078, -0.105, -0.004],  b: [0.104, 0.130, -0.006],  r: 0.044 },
  { a: [-0.070, -0.095, -0.018], b: [-0.128, -0.050, -0.022], r: 0.050 },
  { a: [0.000, -0.150, 0.004],   b: [0.000, -0.300, 0.012],  r: 0.066 }
];
export const CURL_MIN = -0.30;
export const CURL_MAX = 1.15;
const HAND_TILT = -0.18;

/** XYZ Euler angles of joint `s` of a finger at a given curl (shared by physics and visuals). */
export function jointEuler(spec: FingerSpec, s: number, curl: number, out: number[]): number[] {
  if (spec.isThumb) {
    out[0] = s === 0 ? spec.euler[0]! - curl * 0.50 : s === 1 ? -curl * 0.52 : -curl * 0.58;
    out[1] = s === 0 ? spec.euler[1]! + curl * 0.56 : 0;
    out[2] = s === 0 ? spec.euler[2]! - curl * 0.52 : 0;
  } else {
    out[0] = -curl * (s === 0 ? 0.72 : s === 1 ? 0.80 : 0.62) - (s === 0 ? 0.12 : 0.08);
    out[1] = 0;
    out[2] = s === 0 ? spec.euler[2]! * (1.0 - clamp(curl, 0, 1) * 0.42) : 0;
  }
  return out;
}

export function createGrabSolver(options: GrabSolverOptions) {
  const NU = options.segU;           // must be even (edge colouring around the seam)
  const NV = options.segV;
  const S = options.sceneToMeters;
  const N = NU * (NV + 1);           // seam-welded physics vertices
  const TICK = 1 / 120;              // fixed step: behaviour does not depend on display FPS
  const RHO = 1050;                  // soft-tissue density, kg/m^3
  const NCAP = PALM_SPECS.length + FINGER_SPECS.length * 3;
  const NDOF = 9;                    // root xyz, wrist twist, 5 finger curls
  const DEPTH_SAFETY = 0.80;         // deepest allowed compression of the tissue layer

  const params = {
    stiffnessKPa: 28, poisson: 0.42, dampingRatio: 0.38, gravityG: 1.0, laxity: 0.2,
    frictionMu: 0.75, substeps: 10, maxPressN: 45, maxFingerNm: 1.5
  };

  // ---- tissue state -------------------------------------------------
  const pos = new Float64Array(N * 3), prev = new Float64Array(N * 3), vel = new Float64Array(N * 3);
  const rest = new Float64Array(N * 3), restN = new Float64Array(N * 3), curN = new Float64Array(N * 3);
  const pin = new Float64Array(N), area = new Float64Array(N), maxIndent = new Float64Array(N);
  const mass = new Float64Array(N), w = new Float64Array(N);
  const kN = new Float64Array(N), kT = new Float64Array(N);
  const bulge = new Float64Array(N), scratchA = new Float64Array(N), scratchB = new Float64Array(N);
  const nodeForce = new Float64Array(N), pressureRaw = new Float64Array(N), pressure = new Float64Array(N);
  const nodeCap = new Uint8Array(N), nodeT = new Float64Array(N), tickPos = new Float64Array(N * 3), cop = new Float64Array(3);
  const touched = new Uint8Array(N), nearFlag = new Uint8Array(N);

  // ---- topology -----------------------------------------------------
  const vid = (iu: number, iv: number) => iv * NU + (iu % NU);
  const triList: number[] = [], surfEdges: number[] = [], elasticEdges: number[] = [], nbr = Array.from({ length: N }, () => new Set<number>());
  const edgeKeys = new Set<number>();
  const addSurf = (a: number, b: number) => {
    const key = a < b ? a * N + b : b * N + a;
    if (a !== b && !edgeKeys.has(key)) { edgeKeys.add(key); surfEdges.push(a, b); }
  };
  for (let iv = 0; iv < NV; iv++) {
    for (let iu = 0; iu < NU; iu++) {
      const a = vid(iu, iv), b = vid(iu + 1, iv), c = vid(iu, iv + 1), d = vid(iu + 1, iv + 1);
      const tris: [number, number, number][] = iu < NU / 2 !== Boolean(options.flipDiagonals) ? [[a, b, d], [a, d, c]] : [[a, b, c], [b, d, c]];
      for (const t of tris) {
        // Skip the zero-area half of each pole quad.
        const poleEdge = (iv === 0 && t.filter((k) => k < NU).length === 2) ||
          (iv === NV - 1 && t.filter((k) => k >= NV * NU).length === 2);
        if (poleEdge) continue;
        triList.push(t[0]!, t[1]!, t[2]!);
        addSurf(t[0]!, t[1]!); addSurf(t[1]!, t[2]!); addSurf(t[2]!, t[0]!);
      }
    }
  }
  // Elastic edges in colour order (no two edges of a class share a vertex): the sweep has no
  // directional bias and, unlike an alternating sweep, a constant fixed point, so static grips stay static.
  for (let kind = 0; kind < 4; kind++) for (let parity = 0; parity < 2; parity++) {
    for (let iv = 0; iv < NV; iv++) for (let iu = 0; iu < NU; iu++) {
      if (((kind === 1 ? iu : iv) & 1) !== parity) continue;
      if (kind === 0) elasticEdges.push(vid(iu, iv), vid(iu, iv + 1));
      else if (kind === 1) { if (iv > 0) elasticEdges.push(vid(iu, iv), vid(iu + 1, iv)); }
      else if (kind === 2) elasticEdges.push(vid(iu, iv), vid(iu + 1, iv + 1));
      else elasticEdges.push(vid(iu + 1, iv), vid(iu, iv + 1));
    }
  }
  const tri = new Uint32Array(triList), sEdge = new Uint32Array(surfEdges), eEdge = new Uint32Array(elasticEdges);
  const nTri = tri.length / 3, nSurf = sEdge.length / 2, nEl = eEdge.length / 2;
  const eRest = new Float64Array(nEl);
  for (let e = 0; e < nEl; e++) { nbr[eEdge[e * 2]!]!.add(eEdge[e * 2 + 1]!); nbr[eEdge[e * 2 + 1]!]!.add(eEdge[e * 2]!); }
  const nbrOff = new Uint32Array(N + 1);
  const nbrFlat: number[] = [];
  for (let i = 0; i < N; i++) { nbrOff[i] = nbrFlat.length; nbrFlat.push(...nbr[i]!); }
  nbrOff[N] = nbrFlat.length;
  const nbrIdx = new Uint32Array(nbrFlat);

  // ---- hand state ---------------------------------------------------
  const q = new Float64Array(NDOF), qPrev = new Float64Array(NDOF), qVel = new Float64Array(NDOF);
  const qTarget = new Float64Array(NDOF), qContact = new Float64Array(NDOF);
  const qMass = new Float64Array([0.8, 0.8, 0.8, 0.004 / (S * S), 0, 0, 0, 0, 0]);
  for (let f = 0; f < 5; f++) qMass[4 + f] = 2e-3 / (S * S); // finger + reflected actuator inertia: a full-torque substep stays under the 5 rad/s limit
  const normal = new Float64Array([0, 0, 1]), normalTarget = new Float64Array([0, 0, 1]);
  const basis = new Float64Array(9);      // columns: hand x, y, z after twist and tilt
  const capA = new Float64Array(NCAP * 3), capB = new Float64Array(NCAP * 3);
  const capPA = new Float64Array(NCAP * 3), capPB = new Float64Array(NCAP * 3);
  const capJA = new Float64Array(NCAP * 3), capJB = new Float64Array(NCAP * 3);
  const capR = new Float64Array(NCAP), capFinger = new Int8Array(NCAP), capLoad = new Float64Array(NCAP);
  PALM_SPECS.forEach((p, c) => { capR[c] = p.r; capFinger[c] = -1; });
  FINGER_SPECS.forEach((f, k) => {
    for (let s = 0; s < 3; s++) { const c = PALM_SPECS.length + k * 3 + s; capR[c] = f.radii[s]!; capFinger[c] = k; }
  });

  // Finger forward kinematics, tabulated in the hand frame: 4 points per finger per curl sample.
  const LUT_N = 58;
  const lut = new Float64Array(5 * LUT_N * 12);
  (function buildLut() {
    const eu = [0, 0, 0];
    for (let f = 0; f < 5; f++) for (let k = 0; k < LUT_N; k++) {
      const spec = FINGER_SPECS[f]!;
      const curl = CURL_MIN + ((CURL_MAX - CURL_MIN) * k) / (LUT_N - 1);
      let m = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const p = spec.base.slice();
      const o = (f * LUT_N + k) * 12;
      lut[o] = p[0]!; lut[o + 1] = p[1]!; lut[o + 2] = p[2]!;
      for (let s = 0; s < 3; s++) {
        jointEuler(spec, s, curl, eu);
        const a = Math.cos(eu[0]!), b = Math.sin(eu[0]!), c = Math.cos(eu[1]!), d = Math.sin(eu[1]!), e = Math.cos(eu[2]!), g = Math.sin(eu[2]!);
        const r = [c * e, -c * g, d, a * g + b * e * d, a * e - b * g * d, -b * c, b * g - a * e * d, b * e + a * g * d, a * c];
        const n: number[] = new Array(9).fill(0);
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) n[i * 3 + j] = m[i * 3]! * r[j]! + m[i * 3 + 1]! * r[3 + j]! + m[i * 3 + 2]! * r[6 + j]!;
        m = n;
        for (let i = 0; i < 3; i++) { p[i]! += m[i * 3 + 1]! * spec.lengths[s]!; lut[o + 3 + s * 3 + i] = p[i]!; }
      }
    }
  })();

  function updateBasis() {
    let ux = 0, uy = 1, uz = 0;
    const zx = normal[0]!, zy = normal[1]!, zz = normal[2]!;
    if (Math.abs(zy) > 0.92) { ux = 1; uy = 0; }
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    const l = 1 / Math.sqrt(xx * xx + xy * xy + xz * xz);
    xx *= l; xy *= l; xz *= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const ct = Math.cos(q[3]!), st = Math.sin(q[3]!), ca = Math.cos(HAND_TILT), sa = Math.sin(HAND_TILT);
    // B * Rz(twist) * Rx(tilt)
    const x1 = ct * xx + st * yx, x2 = ct * xy + st * yy, x3 = ct * xz + st * yz;
    const y1 = -st * xx + ct * yx, y2 = -st * xy + ct * yy, y3 = -st * xz + ct * yz;
    basis[0] = x1; basis[1] = x2; basis[2] = x3;
    basis[3] = ca * y1 + sa * zx; basis[4] = ca * y2 + sa * zy; basis[5] = ca * y3 + sa * zz;
    basis[6] = -sa * y1 + ca * zx; basis[7] = -sa * y2 + ca * zy; basis[8] = -sa * y3 + ca * zz;
  }

  function setWorld(out: Float64Array, o: number, x: number, y: number, z: number, withRoot: boolean): void {
    for (let k = 0; k < 3; k++) out[o + k] = basis[k]! * x + basis[3 + k]! * y + basis[6 + k]! * z + (withRoot ? q[k]! : 0);
  }

  function forwardKinematics() {
    updateBasis();
    for (let c = 0; c < PALM_SPECS.length; c++) {
      const p = PALM_SPECS[c]!;
      setWorld(capA, c * 3, p.a[0]!, p.a[1]!, p.a[2]!, true);
      setWorld(capB, c * 3, p.b[0]!, p.b[1]!, p.b[2]!, true);
    }
    const step = (CURL_MAX - CURL_MIN) / (LUT_N - 1);
    for (let f = 0; f < 5; f++) {
      const u = clamp((q[4 + f]! - CURL_MIN) / step, 0, LUT_N - 1.000001);
      const k = Math.floor(u), t = u - k, o0 = (f * LUT_N + k) * 12, o1 = o0 + 12;
      for (let s = 0; s < 3; s++) {
        const c3 = (PALM_SPECS.length + f * 3 + s) * 3;
        for (let end = 0; end < 2; end++) {
          const j = (s + end) * 3;
          const dx = lut[o1 + j]! - lut[o0 + j]!, dy = lut[o1 + j + 1]! - lut[o0 + j + 1]!, dz = lut[o1 + j + 2]! - lut[o0 + j + 2]!;
          setWorld(end ? capB : capA, c3, lut[o0 + j]! + dx * t, lut[o0 + j + 1]! + dy * t, lut[o0 + j + 2]! + dz * t, true);
          setWorld(end ? capJB : capJA, c3, dx / step, dy / step, dz / step, false);
        }
      }
    }
  }

  /** Move the hand without sweeping it through the body (used when landing on a far point). */
  function placeHand(x: number, y: number, z: number, nx: number, ny: number, nz: number, curls: readonly number[] | null): void {
    q[0] = x; q[1] = y; q[2] = z;
    normal[0] = normalTarget[0] = nx; normal[1] = normalTarget[1] = ny; normal[2] = normalTarget[2] = nz;
    for (let f = 0; f < 5; f++) q[4 + f] = curls ? curls[f]! : 0;
    qPrev.set(q); qTarget.set(q); qVel.fill(0);
    forwardKinematics(); capPA.set(capA); capPB.set(capB); unchecked = true; candFresh = false;
  }

  // ---- rest shape ---------------------------------------------------
  function computeNormals(src: Float64Array, out: Float64Array, areaOut: Float64Array | null): void {
    out.fill(0);
    if (areaOut) areaOut.fill(0);
    for (let t = 0; t < tri.length; t += 3) {
      const a = tri[t]! * 3, b = tri[t + 1]! * 3, c = tri[t + 2]! * 3;
      const ux = src[b]! - src[a]!, uy = src[b + 1]! - src[a + 1]!, uz = src[b + 2]! - src[a + 2]!;
      const vx = src[c]! - src[a]!, vy = src[c + 1]! - src[a + 1]!, vz = src[c + 2]! - src[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      out[a]! += nx; out[a + 1]! += ny; out[a + 2]! += nz;
      out[b]! += nx; out[b + 1]! += ny; out[b + 2]! += nz;
      out[c]! += nx; out[c + 1]! += ny; out[c + 2]! += nz;
      if (areaOut) {
        const A = Math.sqrt(nx * nx + ny * ny + nz * nz) / 6;
        areaOut[tri[t]!]! += A; areaOut[tri[t + 1]!]! += A; areaOut[tri[t + 2]!]! += A;
      }
    }
    for (const row of [0, NV * NU]) {
      let x = 0, y = 0, z = 0;
      for (let i = row; i < row + NU; i++) { x += out[i * 3]!; y += out[i * 3 + 1]!; z += out[i * 3 + 2]!; }
      for (let i = row; i < row + NU; i++) { out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z; }
    }
    for (let i = 0; i < out.length; i += 3) {
      const l = Math.sqrt(out[i]! * out[i]! + out[i + 1]! * out[i + 1]! + out[i + 2]! * out[i + 2]!) || 1;
      out[i]! /= l; out[i + 1]! /= l; out[i + 2]! /= l;
    }
  }

  function updateMaterial() {
    const E = clamp(params.stiffnessKPa, 1, 400) * 1000 / (1 + params.laxity * 0.45);
    const nu = clamp(params.poisson, 0, 0.495);
    for (let i = 0; i < N; i++) {
      const A = area[i]! * S * S, H = (maxIndent[i]! / DEPTH_SAFETY) * S;
      kN[i] = (E / (1 - nu * nu)) * A / H;       // elastic column against the bone
      kT[i] = (E / (2 * (1 + nu))) * A / H;      // shear of the same column
    }
  }

  function setRestShape(evalSurface: SurfaceEvaluator, reset: boolean): void {
    const tmp = [0, 0, 0];
    const oldRest = reset ? null : rest.slice();
    for (let iv = 0; iv <= NV; iv++) for (let iu = 0; iu < NU; iu++) {
      const i = iv * NU + iu;
      pin[i] = evalSurface(iu / NU, iv / NV, tmp);
      rest[i * 3] = tmp[0]!; rest[i * 3 + 1] = tmp[1]!; rest[i * 3 + 2] = tmp[2]!;
      maxIndent[i] = clamp((1 - pin[i]!) * 0.115 + 0.018, 0.02, 0.125);
    }
    computeNormals(rest, restN, area);
    for (let i = 0; i < N; i++) {
      const fixed = i < NU || i >= NV * NU;
      mass[i] = Math.max(RHO * area[i]! * S * S * (maxIndent[i]! / DEPTH_SAFETY) * S / 3, 1e-5);
      w[i] = fixed ? 0 : 1 / mass[i]!;
    }
    for (let e = 0; e < nEl; e++) {
      const a = eEdge[e * 2]! * 3, b = eEdge[e * 2 + 1]! * 3;
      eRest[e] = Math.hypot(rest[b]! - rest[a]!, rest[b + 1]! - rest[a + 1]!, rest[b + 2]! - rest[a + 2]!);
    }
    if (reset) {
      pos.set(rest); vel.fill(0); bulge.fill(0); pressure.fill(0); pressureRaw.fill(0);
    } else {
      // Morphing: carry the current displacement along instead of springing it back.
      for (let k = 0; k < pos.length; k++) pos[k]! += rest[k]! - oldRest![k]!;
    }
    prev.set(pos);
    unchecked = true; candFresh = false;
    computeNormals(pos, curN, null);
    updateMaterial();
    quietTicks = 0;
  }

  // ---- contact candidates ------------------------------------------
  const MAX_CAND = 24000;
  const candCap = new Uint8Array(MAX_CAND), candKind = new Uint8Array(MAX_CAND), candId = new Uint32Array(MAX_CAND);
  const candLn = new Float64Array(MAX_CAND), candLt = new Float64Array(MAX_CAND * 3), candOn = new Uint8Array(MAX_CAND);
  const active = new Uint32Array(MAX_CAND), candGap = new Float64Array(MAX_CAND);
  const tickA = new Float64Array(NCAP * 3), tickB = new Float64Array(NCAP * 3);
  let nCand = 0, nActive = 0; let candFresh = false; // candidates still match the current state

  // Only the disturbed patch is simulated; the rest of the body sits exactly at rest.
  const awake = new Uint8Array(N), nodeList = new Uint32Array(N), edgeList = new Uint32Array(nEl);
  let nNode = 0, nEdge = 0;
  function updateAwake() {
    const all = Math.abs(params.gravityG - 1) > 1e-6;
    for (let i = 0; i < N; i++) {
      const a = i * 3;
      const dx = pos[a]! - rest[a]!, dy = pos[a + 1]! - rest[a + 1]!, dz = pos[a + 2]! - rest[a + 2]!;
      const v = vel[a]! * vel[a]! + vel[a + 1]! * vel[a + 1]! + vel[a + 2]! * vel[a + 2]!;
      scratchA[i] = all || nearFlag[i]! || dx * dx + dy * dy + dz * dz > 9e-8 || v > 1e-4 || bulge[i]! > 3e-4 ? 1 : 0;
    }
    nNode = nEdge = 0;
    for (let i = 0; i < N; i++) {
      let on = scratchA[i]!;
      for (let n = nbrOff[i]!; !on && n < nbrOff[i + 1]!; n++) on = scratchA[nbrIdx[n]!]!;
      awake[i] = on && w[i]! > 0 ? 1 : 0;
      if (awake[i]!) nodeList[nNode++] = i;
      else { vel[i * 3] = vel[i * 3 + 1] = vel[i * 3 + 2] = 0; }
      prev[i * 3] = pos[i * 3]!; prev[i * 3 + 1] = pos[i * 3 + 1]!; prev[i * 3 + 2] = pos[i * 3 + 2]!;
    }
    for (let e = 0; e < nEl; e++) if (awake[eEdge[e * 2]!]! | awake[eEdge[e * 2 + 1]!]!) edgeList[nEdge++] = e;
  }

  function broadPhase() {
    nCand = 0;
    let lx = 1e9, ly = 1e9, lz = 1e9, hx = -1e9, hy = -1e9, hz = -1e9;
    for (let c = 0; c < NCAP; c++) {
      const o = c * 3, r = capR[c]!;
      lx = Math.min(lx, capA[o]! - r, capB[o]! - r); hx = Math.max(hx, capA[o]! + r, capB[o]! + r);
      ly = Math.min(ly, capA[o + 1]! - r, capB[o + 1]! - r); hy = Math.max(hy, capA[o + 1]! + r, capB[o + 1]! + r);
      lz = Math.min(lz, capA[o + 2]! - r, capB[o + 2]! - r); hz = Math.max(hz, capA[o + 2]! + r, capB[o + 2]! + r);
    }
    const M = 0.11;
    let any = false;
    for (let i = 0; i < N; i++) {
      const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
      nearFlag[i] = x > lx - M && x < hx + M && y > ly - M && y < hy + M && z > lz - M && z < hz + M ? 1 : 0;
      if (nearFlag[i]!) any = true;
    }
    if (!any) return;
    const push = (kind: number, id: number, i0: number, i1: number, i2: number) => {
      const a = i0 * 3, b = i1 * 3, d = i2 * 3;
      const x0 = Math.min(pos[a]!, pos[b]!, pos[d]!), x1 = Math.max(pos[a]!, pos[b]!, pos[d]!);
      const y0 = Math.min(pos[a + 1]!, pos[b + 1]!, pos[d + 1]!), y1 = Math.max(pos[a + 1]!, pos[b + 1]!, pos[d + 1]!);
      const z0 = Math.min(pos[a + 2]!, pos[b + 2]!, pos[d + 2]!), z1 = Math.max(pos[a + 2]!, pos[b + 2]!, pos[d + 2]!);
      for (let c = 0; c < NCAP; c++) {
        const o = c * 3, g = capR[c]! + 0.032;
        const ax = capA[o]!, bx = capB[o]!;
        if (x0 > (ax > bx ? ax : bx) + g || x1 < (ax < bx ? ax : bx) - g) continue;
        const ay = capA[o + 1]!, by = capB[o + 1]!;
        if (y0 > (ay > by ? ay : by) + g || y1 < (ay < by ? ay : by) - g) continue;
        const az = capA[o + 2]!, bz = capB[o + 2]!;
        if (z0 > (az > bz ? az : bz) + g || z1 < (az < bz ? az : bz) - g) continue;
        if (nCand < MAX_CAND) { candCap[nCand] = c; candKind[nCand] = kind; candId[nCand] = id; nCand++; }
      }
    };
    for (let i = 0; i < N; i++) if (nearFlag[i]!) push(2, i, i, i, i);
    for (let e = 0; e < nSurf; e++) {
      const a = sEdge[e * 2]!, b = sEdge[e * 2 + 1]!;
      if (nearFlag[a]! | nearFlag[b]!) push(0, e, a, b, b);
    }
    for (let t = 0; t < nTri; t++) {
      const a = tri[t * 3]!, b = tri[t * 3 + 1]!, c = tri[t * 3 + 2]!;
      if (nearFlag[a]! | nearFlag[b]! | nearFlag[c]!) push(1, t, a, b, c);
    }
  }

  // Closest-feature query result (written by queryContact).
  let cT = 0, cB0 = 0, cB1 = 0, cB2 = 0, cI0 = 0, cI1 = 0, cI2 = 0;
  let cPen = 0, cNx = 0, cNy = 0, cNz = 0, cPx = 0, cPy = 0, cPz = 0, cGap = 0;

  /**
   * Exact capsule-axis vs. mesh-feature distance. kind 0: axis vs. surface edge interior,
   * kind 1: axis end points vs. triangle interior, kind 2: axis vs. vertex. Together they
   * cover the segment-triangle minimum, so nothing slips between mesh vertices, and no
   * feature is counted twice.
   */
  function queryContact(k: number): boolean {
    const c = candCap[k]!, o = c * 3;
    const ax = capA[o]!, ay = capA[o + 1]!, az = capA[o + 2]!;
    const ux = capB[o]! - ax, uy = capB[o + 1]! - ay, uz = capB[o + 2]! - az;
    let px, py, pz;
    cGap = 1;
    if (candKind[k]! === 2) {
      cI0 = cI1 = cI2 = candId[k]!; cB0 = 1; cB1 = cB2 = 0;
      const a = cI0 * 3;
      px = pos[a]!; py = pos[a + 1]!; pz = pos[a + 2]!;
      cT = clamp(((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / (ux * ux + uy * uy + uz * uz), 0, 1);
    } else if (candKind[k]! === 0) {
      cI0 = sEdge[candId[k]! * 2]!; cI1 = sEdge[candId[k]! * 2 + 1]!; cI2 = cI1;
      const a = cI0 * 3, b = cI1 * 3;
      const vx = pos[b]! - pos[a]!, vy = pos[b + 1]! - pos[a + 1]!, vz = pos[b + 2]! - pos[a + 2]!;
      const rx = ax - pos[a]!, ry = ay - pos[a + 1]!, rz = az - pos[a + 2]!;
      const A = ux * ux + uy * uy + uz * uz, E = vx * vx + vy * vy + vz * vz + 1e-14;
      const F = vx * rx + vy * ry + vz * rz, C = ux * rx + uy * ry + uz * rz, B = ux * vx + uy * vy + uz * vz;
      const D = A * E - B * B;
      let s = D > 1e-12 ? clamp((B * F - C * E) / D, 0, 1) : 0.5;
      let t = (B * s + F) / E;
      if (t <= 0 || t >= 1) {
        // The vertex contact owns this case; report the true gap so culling stays exact.
        t = t <= 0 ? 0 : 1;
        s = clamp((B * t - C) / A, 0, 1);
        const gx = rx + ux * s - vx * t, gy = ry + uy * s - vy * t, gz = rz + uz * s - vz * t;
        cGap = Math.sqrt(gx * gx + gy * gy + gz * gz) - capR[c]!;
        return false;
      }
      cT = s; cB0 = 1 - t; cB1 = t; cB2 = 0;
      px = pos[a]! + vx * t; py = pos[a + 1]! + vy * t; pz = pos[a + 2]! + vz * t;
    } else {
      const f = candId[k]! * 3;
      cI0 = tri[f]!; cI1 = tri[f + 1]!; cI2 = tri[f + 2]!;
      const a = cI0 * 3, b = cI1 * 3, d = cI2 * 3;
      const e1x = pos[b]! - pos[a]!, e1y = pos[b + 1]! - pos[a + 1]!, e1z = pos[b + 2]! - pos[a + 2]!;
      const e2x = pos[d]! - pos[a]!, e2y = pos[d + 1]! - pos[a + 1]!, e2z = pos[d + 2]! - pos[a + 2]!;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const nn = nx * nx + ny * ny + nz * nz;
      if (nn < 1e-16) return false;
      let best = 1e9, bound = 1e9;
      const inv = 1 / Math.sqrt(nn), size = Math.sqrt(Math.max(e1x * e1x + e1y * e1y + e1z * e1z, e2x * e2x + e2y * e2y + e2z * e2z));
      for (let end = capFinger[c]! >= 0 && (c - PALM_SPECS.length) % 3 > 0 ? 1 : 0; end < 2; end++) { // inner joints are shared
        const wx = ax + ux * end - pos[a]!, wy = ay + uy * end - pos[a + 1]!, wz = az + uz * end - pos[a + 2]!;
        const h = Math.abs(wx * nx + wy * ny + wz * nz);
        bound = Math.min(bound, Math.max(h * inv, Math.sqrt(wx * wx + wy * wy + wz * wz) - size));
        if (h >= best) continue;
        const b1 = ((wy * e2z - wz * e2y) * nx + (wz * e2x - wx * e2z) * ny + (wx * e2y - wy * e2x) * nz) / nn;
        const b2 = ((e1y * wz - e1z * wy) * nx + (e1z * wx - e1x * wz) * ny + (e1x * wy - e1y * wx) * nz) / nn;
        if (b1 < 0 || b2 < 0 || b1 + b2 > 1) continue;
        best = h; cT = end; cB0 = 1 - b1 - b2; cB1 = b1; cB2 = b2;
      }
      if (best > 1e8) { cGap = bound - capR[c]!; return false; }
      px = pos[a]! * cB0 + pos[b]! * cB1 + pos[d]! * cB2;
      py = pos[a + 1]! * cB0 + pos[b + 1]! * cB1 + pos[d + 1]! * cB2;
      pz = pos[a + 2]! * cB0 + pos[b + 2]! * cB1 + pos[d + 2]! * cB2;
    }
    const dx = px - (ax + ux * cT), dy = py - (ay + uy * cT), dz = pz - (az + uz * cT);
    const r = capR[c]!, d2 = dx * dx + dy * dy + dz * dz;
    cGap = Math.sqrt(d2) - r;
    cPx = px; cPy = py; cPz = pz;
    if (cGap >= 0) { const l = 1 / (cGap + r); cNx = dx * l; cNy = dy * l; cNz = dz * l; return false; }
    const i0 = cI0 * 3, i1 = cI1 * 3, i2 = cI2 * 3;
    const sx = curN[i0]! * cB0 + curN[i1]! * cB1 + curN[i2]! * cB2;
    const sy = curN[i0 + 1]! * cB0 + curN[i1 + 1]! * cB1 + curN[i2 + 1]! * cB2;
    const sz = curN[i0 + 2]! * cB0 + curN[i1 + 2]! * cB1 + curN[i2 + 2]! * cB2;
    const dist = cGap + r;
    if (dist < 1e-6) { cNx = -sx; cNy = -sy; cNz = -sz; cPen = r; }
    else {
      const side = (dx * sx + dy * sy + dz * sz) / dist;
      if (side > 0.25) {
        // The axis is under the skin: push the skin back below the whole capsule.
        cNx = -dx / dist; cNy = -dy / dist; cNz = -dz / dist; cPen = r + dist;
      } else { cNx = dx / dist; cNy = dy / dist; cNz = dz / dist; cPen = r - dist; }
    }
    return true;
  }

  // Inverse mass of the articulated hand along direction (x,y,z) at the current contact point.
  let hTw = 0, hCu = 0;
  function handInvMass(c: number, x: number, y: number, z: number): number {
    const lx = cPx - q[0]!, ly = cPy - q[1]!, lz = cPz - q[2]!;
    hTw = x * (normal[1]! * lz - normal[2]! * ly) + y * (normal[2]! * lx - normal[0]! * lz) + z * (normal[0]! * ly - normal[1]! * lx);
    hCu = 0;
    let W = 1 / qMass[0]! + hTw * hTw / qMass[3]!;
    if (capFinger[c]! >= 0) {
      const o = c * 3, t = cT;
      hCu = x * (capJA[o]! + (capJB[o]! - capJA[o]!) * t) + y * (capJA[o + 1]! + (capJB[o + 1]! - capJA[o + 1]!) * t) + z * (capJA[o + 2]! + (capJB[o + 2]! - capJA[o + 2]!) * t);
      W += hCu * hCu / qMass[4 + capFinger[c]!]!;
    }
    return W;
  }

  /** Apply multiplier `l` along (x,y,z) to the hand and carry every capsule with it. */
  function pushHand(c: number, l: number, x: number, y: number, z: number): void {
    const rx = x * l / qMass[0]!, ry = y * l / qMass[0]!, rz = z * l / qMass[0]!;
    const dTw = hTw * l / qMass[3]!;
    const f = capFinger[c]!, dCu = f >= 0 ? hCu * l / qMass[4 + f]! : 0;
    q[0]! += rx; q[1]! += ry; q[2]! += rz; q[3]! += dTw;
    if (f >= 0) q[4 + f]! += dCu;
    qContact[0]! += x * l; qContact[1]! += y * l; qContact[2]! += z * l; qContact[3]! += hTw * l;
    if (f >= 0) qContact[4 + f]! += hCu * l;
    const nx = normal[0]! * dTw, ny = normal[1]! * dTw, nz = normal[2]! * dTw;
    for (let k = 0; k < NCAP; k++) {
      const o = k * 3, same = f >= 0 && capFinger[k]! === f ? dCu : 0;
      let lx = capA[o]! - q[0]!, ly = capA[o + 1]! - q[1]!, lz = capA[o + 2]! - q[2]!;
      capA[o]! += rx + ny * lz - nz * ly + capJA[o]! * same;
      capA[o + 1]! += ry + nz * lx - nx * lz + capJA[o + 1]! * same;
      capA[o + 2]! += rz + nx * ly - ny * lx + capJA[o + 2]! * same;
      lx = capB[o]! - q[0]!; ly = capB[o + 1]! - q[1]!; lz = capB[o + 2]! - q[2]!;
      capB[o]! += rx + ny * lz - nz * ly + capJB[o]! * same;
      capB[o + 1]! += ry + nz * lx - nx * lz + capJB[o + 1]! * same;
      capB[o + 2]! += rz + nx * ly - ny * lx + capJB[o + 2]! * same;
    }
  }

  /** Skin vertices never go deeper than the bone core. Returns true when resting on it. */
  function onBone(i: number): boolean {
    const a = i * 3;
    const d = (pos[a]! - rest[a]!) * restN[a]! + (pos[a + 1]! - rest[a + 1]!) * restN[a + 1]! + (pos[a + 2]! - rest[a + 2]!) * restN[a + 2]!;
    const over = -maxIndent[i]! - d;
    if (over > 0) { pos[a]! += restN[a]! * over; pos[a + 1]! += restN[a + 1]! * over; pos[a + 2]! += restN[a + 2]! * over; }
    return over > -1e-6;
  }

  function moveNode(i: number, b: number, l: number, x: number, y: number, z: number): void {
    if (b === 0 || w[i]! === 0) return;
    const s = l * b * w[i]!, a = i * 3;
    pos[a]! += x * s; pos[a + 1]! += y * s; pos[a + 2]! += z * s;
  }

  function yieldSkin(k: number): boolean {
    if (!queryContact(k) || cPen < 1e-7) return false;
    const wn = cB0 * cB0 * w[cI0]! + cB1 * cB1 * w[cI1]! + cB2 * cB2 * w[cI2]!;
    if (wn === 0) return false;
    for (let c = 0; c < 3; c++) {
      const i = c === 0 ? cI0 : c === 1 ? cI1 : cI2, b = c === 0 ? cB0 : c === 1 ? cB1 : cB2;
      const d = (Math.min(cPen, 0.02) * b * w[i]!) / wn, a = i * 3;
      pos[a]! += cNx * d; pos[a + 1]! += cNy * d; pos[a + 2]! += cNz * d;
      prev[a]! += cNx * d; prev[a + 1]! += cNy * d; prev[a + 2]! += cNz * d; // no velocity from this
    }
    return true;
  }

  const slipStats = { torque: 0, torqueMax: 0, totalN: 0 };

  let rTx = 0, rTy = 0, rTz = 0;
  /** Tangential motion of the skin relative to the hand over this substep, at the current contact. */
  function relativeSlip(c: number, nx: number, ny: number, nz: number): void {
    const o = c * 3, t = cT, r = capR[c]!;
    const p0 = cI0 * 3, p1 = cI1 * 3, p2 = cI2 * 3;
    const mx = (pos[p0]! - prev[p0]!) * cB0 + (pos[p1]! - prev[p1]!) * cB1 + (pos[p2]! - prev[p2]!) * cB2;
    const my = (pos[p0 + 1]! - prev[p0 + 1]!) * cB0 + (pos[p1 + 1]! - prev[p1 + 1]!) * cB1 + (pos[p2 + 1]! - prev[p2 + 1]!) * cB2;
    const mz = (pos[p0 + 2]! - prev[p0 + 2]!) * cB0 + (pos[p1 + 2]! - prev[p1 + 2]!) * cB1 + (pos[p2 + 2]! - prev[p2 + 2]!) * cB2;
    const dTw = (q[3]! - qPrev[3]!) * r;
    const tx = mx - ((capA[o]! - capPA[o]!) * (1 - t) + (capB[o]! - capPB[o]!) * t + dTw * (normal[1]! * nz - normal[2]! * ny));
    const ty = my - ((capA[o + 1]! - capPA[o + 1]!) * (1 - t) + (capB[o + 1]! - capPB[o + 1]!) * t + dTw * (normal[2]! * nx - normal[0]! * nz));
    const tz = mz - ((capA[o + 2]! - capPA[o + 2]!) * (1 - t) + (capB[o + 2]! - capPB[o + 2]!) * t + dTw * (normal[0]! * ny - normal[1]! * nx));
    const vn = tx * nx + ty * ny + tz * nz;
    rTx = tx - vn * nx; rTy = ty - vn * ny; rTz = tz - vn * nz;
  }

  function solveContact(k: number, handOnly: boolean): boolean {
    if (!queryContact(k)) return false;
    const c = candCap[k]!, i0 = cI0, i1 = cI1, i2 = cI2, b0 = cB0, b1 = cB1, b2 = cB2;
    const nx = cNx, ny = cNy, nz = cNz;
    const into = (i: number) => nx * restN[i * 3]! + ny * restN[i * 3 + 1]! + nz * restN[i * 3 + 2]! < 0;
    const free = (i: number, b: number) => (b === 0 || w[i]! === 0 || handOnly || (into(i) && onBone(i)) ? 0 : 1);
    const f0 = free(i0, b0), f1 = free(i1, b1), f2 = free(i2, b2);
    const wn = f0 * b0 * b0 * w[i0]! + f1 * b1 * b1 * w[i1]! + f2 * b2 * b2 * w[i2]!;
    const pen = Math.min(cPen, 0.02);
    const Wn = wn + handInvMass(c, nx, ny, nz);
    const l = pen / Wn;
    moveNode(i0, f0 * b0, l, nx, ny, nz); moveNode(i1, f1 * b1, l, nx, ny, nz); if (b2) moveNode(i2, f2 * b2, l, nx, ny, nz);
    hTw = -hTw; hCu = -hCu; // the hand is pushed along -n
    pushHand(c, l, -nx, -ny, -nz);
    if (f0) onBone(i0); if (f1) onBone(i1); if (b2 && f2) onBone(i2);
    candLn[k]! += l;
    if (handOnly) return true;

    // Coulomb friction on the relative motion of this substep (static when inside the cone).
    relativeSlip(c, nx, ny, nz);
    let tx = rTx, ty = rTy, tz = rTz;
    const m = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (m < 1e-10) return true;
    tx /= m; ty /= m; tz /= m;
    const wt = b0 * b0 * w[i0]! + b1 * b1 * w[i1]! + b2 * b2 * w[i2]! + handInvMass(c, tx, ty, tz);
    // Accumulated tangential multiplier, projected onto the cone of the accumulated normal one.
    const k3 = k * 3, ox = candLt[k3]!, oy = candLt[k3 + 1]!, oz = candLt[k3 + 2]!;
    let gx = ox - tx * m / wt, gy = oy - ty * m / wt, gz = oz - tz * m / wt;
    const lim = params.frictionMu * candLn[k]!, g = Math.sqrt(gx * gx + gy * gy + gz * gz);
    candOn[k] = 1;
    if (g > lim) { const s = lim / g; gx *= s; gy *= s; gz *= s; candOn[k] = 2; }
    candLt[k3] = gx; candLt[k3 + 1] = gy; candLt[k3 + 2] = gz;
    gx -= ox; gy -= oy; gz -= oz;
    const dl = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (dl < 1e-14) return true;
    gx /= dl; gy /= dl; gz /= dl;
    moveNode(i0, b0, dl, gx, gy, gz); moveNode(i1, b1, dl, gx, gy, gz); if (b2) moveNode(i2, b2, dl, gx, gy, gz);
    handInvMass(c, -gx, -gy, -gz);
    pushHand(c, dl, -gx, -gy, -gz);
    return true;
  }

  // ---- substep ------------------------------------------------------
  const MAX_TURN = 5;                // rad/s, wrist
  let yieldGain = 1;                 // share of the hand's strength left after it was about to pierce
  const driveK = new Float64Array(NDOF), driveMax = new Float64Array(NDOF);

  function driveHand(h: number): void {
    const rootK = 1500, twistK = 6 / (S * S), curlK = 5 / (S * S);
    for (let d = 0; d < NDOF; d++) driveK[d] = d < 3 ? rootK : d === 3 ? twistK : curlK;
    const fMax = (params.maxPressN * yieldGain) / S;
    driveMax[3] = (2.5 * yieldGain) / (S * S);
    for (let f = 0; f < 5; f++) driveMax[4 + f] = (params.maxFingerNm * yieldGain) / (S * S);
    // Critically damped servo, then a cap on the force the arm can apply. The damper acts on the velocity
    // the hand really has: a fully implicit damper also resists the motion the contact is about to
    // cancel, which weakens the grip by (1 + h * omega)^2, i.e. makes the force depend on the substep.
    let rootF = 0;
    for (let d = 0; d < NDOF; d++) {
      const k = driveK[d]!;
      scratchQ[d] = k * (qTarget[d]! - q[d]!) - 2 * Math.sqrt(k * qMass[d]!) * qVel[d]!;
      if (d < 3) rootF += scratchQ[d]! * scratchQ[d]!;
    }
    rootF = Math.sqrt(rootF);
    const rs = rootF > fMax ? fMax / rootF : 1;
    for (let d = 0; d < NDOF; d++) {
      const F = d < 3 ? scratchQ[d]! * rs : clamp(scratchQ[d]!, -driveMax[d]!, driveMax[d]!);
      qVel[d]! += (F * h) / qMass[d]!;
    }
    const sp = Math.hypot(qVel[0]!, qVel[1]!, qVel[2]!), vMax = 2.4; // ~0.8 m/s
    if (sp > vMax) for (let d = 0; d < 3; d++) qVel[d]! *= vMax / sp;
    qVel[3] = clamp(qVel[3]!, -5, 5);
    for (let f = 0; f < 5; f++) qVel[4 + f] = clamp(qVel[4 + f]!, -5, 5);
  }
  const slipVec = new Float64Array(3);
  const scratchQ = new Float64Array(NDOF);

  function substep(h: number, first: boolean, last: boolean): void {
    const h2 = h * h, invH = 1 / h;
    qPrev.set(q); capPA.set(capA); capPB.set(capB);
    driveHand(h);
    for (let d = 0; d < NDOF; d++) q[d]! += qVel[d]! * h;
    for (let f = 0; f < 5; f++) q[4 + f] = clamp(q[4 + f]!, CURL_MIN, CURL_MAX);
    let nk = 1 - Math.exp(-14 * h);
    const turn = nk * Math.hypot(normalTarget[0]! - normal[0]!, normalTarget[1]! - normal[1]!, normalTarget[2]! - normal[2]!);
    if (turn > MAX_TURN * h) nk *= (MAX_TURN * h) / turn; // a fast turn would swing the fingers across the limb
    for (let k = 0; k < 3; k++) normal[k]! += (normalTarget[k]! - normal[k]!) * nk;
    const nl = 1 / Math.hypot(normal[0]!, normal[1]!, normal[2]!);
    normal[0]! *= nl; normal[1]! *= nl; normal[2]! *= nl;
    forwardKinematics();

    // 1. Predict. The rest shape already is the 1 G equilibrium, so only the excess load acts.
    const g = -9.81 * (params.gravityG - 1) / S;
    const air = Math.exp(-1.2 * h);
    for (let n = 0; n < nNode; n++) {
      const i = nodeList[n]!, a = i * 3;
      prev[a] = pos[a]!; prev[a + 1] = pos[a + 1]!; prev[a + 2] = pos[a + 2]!;
      vel[a + 1]! += g * h;
      pos[a]! += vel[a]! * air * h; pos[a + 1]! += vel[a + 1]! * air * h; pos[a + 2]! += vel[a + 2]! * air * h;
    }

    // 2. Skin membrane (one coloured Gauss-Seidel sweep). Compressed skin buckles, so it is softer.
    const kSkin = params.stiffnessKPa * 10 / (1 + params.laxity * 0.45);
    const aTen = 1 / (kSkin * h2), aCom = aTen * 4;
    for (let n = 0; n < nEdge; n++) {
      const e = edgeList[n]!;
      const ia = eEdge[e * 2]!, ib = eEdge[e * 2 + 1]!;
      const wa = awake[ia]! ? w[ia]! : 0, wb = awake[ib]! ? w[ib]! : 0, ws = wa + wb;
      const a = ia * 3, b = ib * 3;
      const dx = pos[b]! - pos[a]!, dy = pos[b + 1]! - pos[a + 1]!, dz = pos[b + 2]! - pos[a + 2]!;
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (L < 1e-9) continue;
      const C = L - eRest[e]!;
      const s = C / (ws + (C > 0 ? aTen : aCom)) / L;
      const sa = s * wa, sb = s * wb;
      pos[a]! += dx * sa; pos[a + 1]! += dy * sa; pos[a + 2]! += dz * sa;
      pos[b]! -= dx * sb; pos[b + 1]! -= dy * sb; pos[b + 2]! -= dz * sb;
    }

    // 3. Tissue column to bone: normal and shear springs with XPBD Rayleigh damping.
    const zeta = params.dampingRatio;
    for (let n = 0; n < nNode; n++) {
      const i = nodeList[n]!, a = i * 3, nx = restN[a]!, ny = restN[a + 1]!, nz = restN[a + 2]!, H = maxIndent[i]!;
      const dx = pos[a]! - rest[a]!, dy = pos[a + 1]! - rest[a + 1]!, dz = pos[a + 2]! - rest[a + 2]!;
      const vx = pos[a]! - prev[a]!, vy = pos[a + 1]! - prev[a + 1]!, vz = pos[a + 2]! - prev[a + 2]!;
      const dn = dx * nx + dy * ny + dz * nz, vn = vx * nx + vy * ny + vz * nz;
      const x = Math.min(Math.abs(dn) / H, 0.96);
      const stiffen = dn < 0 ? 1 / (1 - x * x) : 1 + 3 * x * x;
      // gamma = alphaT * betaT / h = beta / h with beta = 2 zeta / omega
      const kn = kN[i]! * stiffen, an = 1 / (kn * h2), gn = (2 * zeta * Math.sqrt(mass[i]! / kn)) * invH;
      const ln = -((dn - bulge[i]!) + gn * vn) / ((1 + gn) * w[i]! + an) * w[i]!;
      const tx = dx - dn * nx, ty = dy - dn * ny, tz = dz - dn * nz;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) / H;
      const kt = kT[i]! * (1 + 4 * tl * tl), at = 1 / (kt * h2), gt = (2 * zeta * Math.sqrt(mass[i]! / kt)) * invH;
      const den = w[i]! / ((1 + gt) * w[i]! + at);
      pos[a]! += nx * ln - (tx + gt * (vx - vn * nx)) * den;
      pos[a + 1]! += ny * ln - (ty + gt * (vy - vn * ny)) * den;
      pos[a + 2]! += nz * ln - (tz + gt * (vz - vn * nz)) * den;
      onBone(i);
    }

    // 4. Contact is solved last, so no later step can push skin back into the hand.
    // Candidates farther than the motion accumulated since the tick began cannot touch.
    let reach = 0;
    for (let k = 0; k < NCAP * 3; k += 3) {
      reach = Math.max(reach, Math.hypot(capA[k]! - tickA[k]!, capA[k + 1]! - tickA[k + 1]!, capA[k + 2]! - tickA[k + 2]!),
        Math.hypot(capB[k]! - tickB[k]!, capB[k + 1]! - tickB[k + 1]!, capB[k + 2]! - tickB[k + 2]!));
    }
    nActive = 0;
    for (let k = 0; k < nCand; k++) {
      if (!first && candGap[k]! > NEAR + 0.006 + 1.5 * reach) continue;
      candLn[k] = 0; candOn[k] = 0; candLt[k * 3] = candLt[k * 3 + 1] = candLt[k * 3 + 2] = 0;
      const hit = queryContact(k);
      if (first) candGap[k] = cGap;
      if (hit || cGap < NEAR) active[nActive++] = k;
    }
    for (let it = 0; it < CONTACT_ITERS; it++) for (let n = 0; n < nActive; n++) solveContact(active[n]!, false);
    // Whatever the tissue did not absorb (bone reached, sweep not converged) moves the hand. It is a
    // reaction like any other: skipping it leaves the hand creeping inwards and under-reports the load.
    for (let it = 0, busy = true; it < 4 && busy; it++) {
      busy = false;
      for (let n = 0; n < nActive; n++) if (solveContact(active[n]!, true)) busy = true;
    }

    // Bone-to-bone pinch: the solid layer kept under DEPTH_SAFETY gives way before the skin is pierced.
    for (let it = 0, busy = true; it < YIELD_ITERS && busy; it++) {
      busy = false;
      for (let n = 0; n < nActive; n++) if (yieldSkin(active[n]!)) busy = true;
    }

    // 5. Read loads out of the multipliers.
    const toN = S / h2;
    for (let n = 0; n < nActive; n++) {
      const k = active[n]!;
      if (candLn[k]! <= 0) continue;
      queryContact(k);
      const F = candLn[k]! * toN;
      nodeForce[cI0]! += F * cB0; nodeForce[cI1]! += F * cB1; if (cB2) nodeForce[cI2]! += F * cB2;
      capLoad[candCap[k]!]! += F;
      slipStats.totalN += F;
      // Friction torque about the hand axis through the centre of pressure, and its Coulomb ceiling.
      const lx = cPx - cop[0]!, ly = cPy - cop[1]!, lz = cPz - cop[2]!;
      const jx = normal[1]! * lz - normal[2]! * ly, jy = normal[2]! * lx - normal[0]! * lz, jz = normal[0]! * ly - normal[1]! * lx;
      slipStats.torque -= (jx * candLt[k * 3]! + jy * candLt[k * 3 + 1]! + jz * candLt[k * 3 + 2]!) * toN * S;
      slipStats.torqueMax += params.frictionMu * F * Math.sqrt(jx * jx + jy * jy + jz * jz) * S;
      if (last) {
        const o = candCap[k]!;
        for (let v = 0; v < 3; v++) {
          const i = v === 0 ? cI0 : v === 1 ? cI1 : cI2, b = v === 0 ? cB0 : v === 1 ? cB1 : cB2;
          if (b > 0.3) { nodeCap[i] = o; nodeT[i] = cT; }
        }
      }
      if (last) { if (cB0 > 0.02) touched[cI0] = 1; if (cB1 > 0.02) touched[cI1] = 1; if (cB2 > 0.02) touched[cI2] = 1; }
    }

    // 6. Velocities from positions.
    const vLim = 12;
    for (let n = 0; n < nNode; n++) {
      const i = nodeList[n]! * 3;
      for (let k = i; k < i + 3; k++) vel[k] = (pos[k]! - prev[k]!) * invH;
      const s = vel[i]! * vel[i]! + vel[i + 1]! * vel[i + 1]! + vel[i + 2]! * vel[i + 2]!;
      if (s > vLim * vLim) { const f = vLim / Math.sqrt(s); vel[i]! *= f; vel[i + 1]! *= f; vel[i + 2]! *= f; stats.velClamps++; }
    }
    for (let d = 0; d < NDOF; d++) qVel[d] = (q[d]! - qPrev[d]!) * invH;
  }
  const CONTACT_ITERS = 4, YIELD_ITERS = 8, NEAR = 0.012;
  const SLIP_SPEED = 0.008;          // m/s of relative motion that counts as sliding

  /** Lateral bulge: tissue volume pressed in reappears around the contact (fraction 2 * nu). */
  function updateBulge(dt: number): void {
    let lost = 0;
    for (let i = 0; i < N; i++) {
      const a = i * 3;
      const d = (pos[a]! - rest[a]!) * restN[a]! + (pos[a + 1]! - rest[a + 1]!) * restN[a + 1]! + (pos[a + 2]! - rest[a + 2]!) * restN[a + 2]!;
      scratchA[i] = d < 0 && w[i]! > 0 ? -d : 0;
      lost += scratchA[i]! * area[i]!;
    }
    for (let hop = 0; hop < BULGE_HOPS; hop++) {
      const src = hop & 1 ? scratchB : scratchA, dst = hop & 1 ? scratchA : scratchB;
      for (let i = 0; i < N; i++) {
        let s = 0;
        for (let n = nbrOff[i]!; n < nbrOff[i + 1]!; n++) s += src[nbrIdx[n]!]!;
        dst[i] = s / (nbrOff[i + 1]! - nbrOff[i]!);
      }
    }
    let room = 0;
    for (let i = 0; i < N; i++) {
      scratchA[i] = touched[i]! || w[i]! === 0 ? 0 : scratchA[i]! * (1 - pin[i]! * 0.72);
      room += scratchA[i]! * area[i]!;
    }
    const share = room > 1e-9 ? Math.min((2 * params.poisson * lost) / room, 6) : 0;
    const k = 1 - Math.exp(-11 * dt);
    for (let i = 0; i < N; i++) bulge[i]! += (Math.min(scratchA[i]! * share, maxIndent[i]! * 0.35) - bulge[i]!) * k;
  }
  const BULGE_HOPS = 6; // even, so the result lands in scratchA

  const stats = {
    forceN: 0, peakKPa: 0, contacts: 0, areaM2: 0, torqueNCm: 0, maxTorqueNCm: 0, wristTorqueNCm: 0, slipRatio: 0,
    kineticMJ: 0, rmsMM: 0, maxDispMM: 0, penetrationMM: 0, velClamps: 0, asleep: false, bottomed: 0, blockedS: 0
  };
  let accumulator = 0, quietTicks = 0;

  function runTick(substeps: number) {
    const n = Math.max(2, Math.round(substeps / 2)), h = TICK / n;
    nodeForce.fill(0); touched.fill(0); capLoad.fill(0); qContact.fill(0);
    slipStats.torque = slipStats.torqueMax = slipStats.totalN = 0; nodeCap.fill(255);
    forwardKinematics();
    if (!candFresh) broadPhase();
    candFresh = false;
    updateAwake();
    tickA.set(capA); tickB.set(capB); tickPos.set(pos);
    for (let s = 0; s < n; s++) substep(h, s === 0, s === n - 1);
    computeNormals(pos, curN, null);
    updateBulge(TICK);
    measure(n, h);
    let moving = 0;
    for (let d = 0; d < NDOF; d++) moving = Math.max(moving, Math.abs(qTarget[d]! - q[d]!));
    quietTicks = stats.contacts === 0 && stats.kineticMJ < 1e-4 && moving < 1e-3 ? quietTicks + 1 : 0;
  }

  function measure(n: number, h: number): void {
    const inv = 1 / n;
    let force = 0, contacts = 0, patch = 0, peak = 0, ke = 0, sq = 0, mx = 0, bottomed = 0;
    for (let i = 0; i < N; i++) nodeForce[i]! *= inv;
    for (let c = 0; c < NCAP; c++) capLoad[c]! *= inv;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N; i++) {
      const a = i * 3, F = nodeForce[i]!;
      force += F;
      if (F > 1e-3) { contacts++; patch += area[i]! * S * S; cx += pos[a]! * F; cy += pos[a + 1]! * F; cz += pos[a + 2]! * F; }
      // Pressure averaged over the one-ring: the mesh cannot resolve anything finer.
      let fs = F, as = area[i]!;
      for (let k = nbrOff[i]!; k < nbrOff[i + 1]!; k++) { fs += nodeForce[nbrIdx[k]!]!; as += area[nbrIdx[k]!]!; }
      pressureRaw[i] = as > 0 && w[i]! > 0 ? fs / (as * S * S) / 1000 : 0;
      pressure[i]! += (pressureRaw[i]! - pressure[i]!) * PRESS_K;
      if (pressure[i]! > peak) peak = pressure[i]!;
      const dx = pos[a]! - rest[a]!, dy = pos[a + 1]! - rest[a + 1]!, dz = pos[a + 2]! - rest[a + 2]!;
      const d2 = dx * dx + dy * dy + dz * dz;
      sq += d2; if (d2 > mx) mx = d2;
      if (F > 1e-3 && -(dx * restN[a]! + dy * restN[a + 1]! + dz * restN[a + 2]!) > maxIndent[i]! * 0.97) bottomed++;
      if (w[i]! > 0) ke += 0.5 * mass[i]! * (vel[a]! * vel[a]! + vel[a + 1]! * vel[a + 1]! + vel[a + 2]! * vel[a + 2]!) * S * S;
    }
    stats.forceN = force; stats.contacts = contacts; stats.areaM2 = patch; stats.peakKPa = peak; stats.bottomed = bottomed;
    stats.kineticMJ = ke * 1000; stats.rmsMM = Math.sqrt(sq / N) * S * 1000; stats.maxDispMM = Math.sqrt(mx) * S * 1000;
    stats.torqueNCm = slipStats.torque * inv * 100;
    stats.maxTorqueNCm = slipStats.torqueMax * inv * 100;
    // Total reaction on the wrist twist axis (normal + friction), from the multipliers that move the hand.
    stats.wristTorqueNCm = (qContact[3]! * inv / (h * h)) * S * S * 100;
    if (force > 1e-6) { cop[0] = cx / force; cop[1] = cy / force; cop[2] = cz / force; }
    // Slip: share of the load carried by nodes that really slide against the hand over the tick.
    let sliding = 0;
    for (let i = 0; i < N; i++) {
      if (nodeForce[i]! <= 1e-3 || nodeCap[i]! === 255) continue;
      const o = nodeCap[i]! * 3, t = nodeT[i]!, a = i * 3;
      const d = slipVec;
      for (let k = 0; k < 3; k++) d[k] = pos[a + k]! - tickPos[a + k]! - (capA[o + k]! - tickA[o + k]!) * (1 - t) - (capB[o + k]! - tickB[o + k]!) * t;
      const vn = d[0]! * curN[a]! + d[1]! * curN[a + 1]! + d[2]! * curN[a + 2]!;
      const v2 = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]! - vn * vn;
      if (Math.sqrt(Math.max(v2, 0)) * S / TICK > SLIP_SPEED) sliding += nodeForce[i]!;
    }
    const ratio = force > 1e-3 ? sliding / force : 0;
    stats.slipRatio += (ratio - stats.slipRatio) * SLIP_K;
  }
  const PRESS_K = 1 - Math.exp(-30 * TICK), SLIP_K = 1 - Math.exp(-15 * TICK);

  // Contact is solved iteratively, so a violent pull can leave a finger inside the skin, and from there on
  // "outside" is ambiguous. Every tick is therefore checked: one that ends inside is undone and repeated with
  // finer substeps and a weaker hand, and dropped if that fails too. The hand gives way; the skin does not.
  const guarded = [pos, vel, curN, bulge, pressure, q, qVel, normal];
  const saved = guarded.map((a) => new Float64Array(a.length));
  const ALLOWED_MM = 0.05;
  let unchecked = true, insideMM = 0;
  /** Deepest overlap, also counting a finger that crosses a stretched triangle without touching its edges. */
  function overlapMM() {
    forwardKinematics(); // contact moved the capsules by a linear step; check where they really are
    const mm = measurePenetrationMM();
    candFresh = true;
    for (let k = 0; k < nCand; k++) {
      if (candKind[k]! !== 1) continue;
      const o = candCap[k]! * 3, f = candId[k]! * 3, a = tri[f]! * 3, b = tri[f + 1]! * 3, d = tri[f + 2]! * 3;
      const ax = capA[o]! - pos[a]!, ay = capA[o + 1]! - pos[a + 1]!, az = capA[o + 2]! - pos[a + 2]!;
      const ux = capB[o]! - capA[o]!, uy = capB[o + 1]! - capA[o + 1]!, uz = capB[o + 2]! - capA[o + 2]!;
      const e1x = pos[b]! - pos[a]!, e1y = pos[b + 1]! - pos[a + 1]!, e1z = pos[b + 2]! - pos[a + 2]!;
      const e2x = pos[d]! - pos[a]!, e2y = pos[d + 1]! - pos[a + 1]!, e2z = pos[d + 2]! - pos[a + 2]!;
      const px = uy * e2z - uz * e2y, py = uz * e2x - ux * e2z, pz = ux * e2y - uy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const s = (ax * px + ay * py + az * pz) / det;
      if (s < 0 || s > 1) continue;
      const qx = ay * e1z - az * e1y, qy = az * e1x - ax * e1z, qz = ax * e1y - ay * e1x;
      const t = (ux * qx + uy * qy + uz * qz) / det, along = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (t >= 0 && s + t <= 1 && along >= 0 && along <= 1) return Math.max(mm, capR[candCap[k]!]! * S * 1000);
    }
    return mm;
  }
  function restore() { candFresh = false; guarded.forEach((a, k) => a.set(saved[k]!)); }
  function tick() {
    guarded.forEach((a, k) => saved[k]!.set(a));
    if (unchecked) { insideMM = overlapMM(); unchecked = false; } // a morph or a jump can start a tick inside
    const limit = Math.max(ALLOWED_MM, insideMM);
    yieldGain = Math.min(1, yieldGain * 1.01);
    runTick(params.substeps);
    let now = overlapMM();
    for (let retry = 1; now > limit; retry++) {
      restore();
      if (retry > 3) { vel.fill(0); qVel.fill(0); stats.contacts = Math.max(stats.contacts, 1); forwardKinematics(); stats.blockedS += TICK; return; }
      yieldGain = Math.max(yieldGain * 0.6, 0.05);
      qVel.fill(0);
      runTick(Math.max(params.substeps, 10) * (retry > 1 ? 2 : 1));
      now = overlapMM();
    }
    insideMM = now;
    stats.blockedS = 0;
  }

  /** Advance by display time. Returns the number of fixed ticks executed. */
  function advance(dt: number): number {
    accumulator = Math.min(accumulator + dt, TICK * 5);
    let n = 0;
    while (accumulator >= TICK - 1e-9) {
      accumulator -= TICK; n++;
      stats.asleep = quietTicks > 90 && Math.abs(params.gravityG - 1) < 1e-6;
      if (stats.asleep) {
        let moving = 0;
        for (let d = 0; d < NDOF; d++) moving = Math.max(moving, Math.abs(qTarget[d]! - q[d]!));
        for (let d = 0; d < 3; d++) moving = Math.max(moving, Math.abs(normalTarget[d]! - normal[d]!));
        if (moving < 1e-3) continue;
      }
      tick();
    }
    return n;
  }

  /** Exact deepest overlap (mm) between hand capsules and the skin, in the current state. */
  function measurePenetrationMM(): number {
    broadPhase();
    let worst = 0;
    for (let k = 0; k < nCand; k++) if (queryContact(k)) worst = Math.max(worst, cPen);
    return (stats.penetrationMM = worst * S * 1000);
  }

  function impulse(fn: (node: number, velocity: Float64Array) => void): void {
    for (let i = 0; i < N; i++) if (w[i]! > 0) fn(i, vel);
    quietTicks = 0;
  }

  return {
    params, stats, NU, NV, N, NCAP, TICK,
    pos, vel, rest, restN, curN, pin, area, mass, maxIndent, bulge, pressure, nodeForce, touched, tri,
    q, qTarget, qVel, normal, normalTarget, basis, capA, capB, capR, capFinger, capLoad,
    setRestShape, updateMaterial, placeHand, forwardKinematics, advance, tick, measurePenetrationMM, impulse,
    computeNormals, wake() { quietTicks = 0; }
  };
}
