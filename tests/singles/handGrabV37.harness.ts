// Headless harness for singles/v3.7-hand-grab: loads the page's own script (never a copy), drives real pointer
// listeners, and measures penetration with a geometric metric that shares no code with the solver.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as THREE from 'three';

export const html = readFileSync(join(__dirname, '..', '..', 'singles/v3.7-hand-grab/index.html'), 'utf8');
const inlineScript = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)?.[1] ?? '';

type Vec = [number, number, number];
type Evaluator = (u: number, v: number, out: number[]) => number;

export interface GrabSolver {
  params: Record<'stiffnessKPa' | 'poisson' | 'dampingRatio' | 'gravityG' | 'laxity' | 'frictionMu' | 'substeps' | 'maxPressN' | 'maxFingerNm', number>;
  stats: Record<'forceN' | 'peakKPa' | 'contacts' | 'torqueNCm' | 'maxTorqueNCm' | 'slipRatio' | 'kineticMJ' | 'rmsMM' | 'maxDispMM' | 'penetrationMM', number> & { asleep: boolean };
  NU: number; NV: number; N: number; NCAP: number;
  pos: Float64Array; rest: Float64Array; restN: Float64Array; maxIndent: Float64Array; tri: Uint32Array;
  q: Float64Array; qTarget: Float64Array; normalTarget: Float64Array;
  capA: Float64Array; capB: Float64Array; capR: Float64Array;
  setRestShape(evaluate: Evaluator, reset: boolean): void;
  updateMaterial(): void;
  placeHand(x: number, y: number, z: number, nx: number, ny: number, nz: number, curls: number[] | null): void;
  advance(dt: number): number;
  measurePenetrationMM(): number;
}

export const MM = 340; // SCENE_TO_METERS = 0.34

// ---- solver core, evaluated without DOM or Three.js ------------------------------------------------------------
const slice = (from: string, to: string): string => {
  const a = html.indexOf(from);
  const b = html.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`marker not found: ${from} .. ${to}`);
  return html.slice(a, b);
};
export const coreSource = slice('const FINGER_SPECS', '// THREE.JS SCENE');
const anatomySource = slice('function evalAnatomySurface', '// BODY MESH (render copy');

export const core = new Function(`
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const state = { part: 'arm', gender: 0.35, muscle: 0.45, fat: 0.4, scale: 1, laxity: 0.2 };
  ${coreSource}
  ${anatomySource}
  return { createGrabSolver, evalAnatomySurface, state };
`)() as { createGrabSolver(o: { segU: number; segV: number; sceneToMeters: number }): GrabSolver; evalAnatomySurface: Evaluator; state: { part: string } };

export const ANCHORS: Record<string, [number, number]> = { torso: [0.75, 0.26], arm: [0.58, 0.58], thigh: [0.58, 0.66], glute: [0.75, 0.52], organ: [0.59, 0.52] };
export const POSES: Record<string, number[]> = {
  full: [0.95, 0.95, 0.98, 0.92, 0.86], pinch: [1.04, 1.06, 0.16, 0.12, 0.1], tripod: [1.02, 1.02, 1, 0.18, 0.14], palm: [-0.1, -0.12, -0.12, -0.12, -0.12],
};

export function makeSolver(part: string, params: Partial<GrabSolver['params']> = {}): GrabSolver {
  core.state.part = part;
  const s = core.createGrabSolver({ segU: 48, segV: 42, sceneToMeters: 0.34 });
  Object.assign(s.params, { maxFingerNm: 0.5 }, params);
  s.setRestShape(core.evalAnatomySurface, true);
  s.updateMaterial();
  return s;
}

export interface Aim { pose?: string; grip: number; depthMM: number; twistDeg?: number; shift?: [number, number] }
export function aim(s: GrabSolver, part: string, { pose = 'full', grip, depthMM, twistDeg = 0, shift = [0, 0] }: Aim): void {
  const [u, v] = ANCHORS[part]!;
  const i = (Math.round(v * s.NV) * s.NU + Math.round(u * s.NU)) * 3;
  for (let k = 0; k < 3; k++) {
    s.qTarget[k] = s.rest[i + k]! + s.restN[i + k]! * (0.075 - depthMM / MM) + (shift[k] ?? 0);
    s.normalTarget[k] = s.restN[i + k]!;
  }
  s.qTarget[3] = (twistDeg * Math.PI) / 180;
  POSES[pose]!.forEach((w, f) => { s.qTarget[4 + f] = grip * w; });
}
export function hover(s: GrabSolver, part: string): void {
  aim(s, part, { grip: 0, depthMM: -60 });
  const [t, n] = [s.qTarget, s.normalTarget];
  s.placeHand(t[0]!, t[1]!, t[2]!, n[0]!, n[1]!, n[2]!, null);
}

// ---- independent penetration metric: capsule axis segment vs. every skin triangle --------------------------------
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mad = (a: Vec, b: Vec, t: number): Vec => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sat = (x: number): number => Math.min(1, Math.max(0, x));

function segSegSq(p: Vec, q: Vec, a: Vec, b: Vec): number {
  const u = sub(q, p), v = sub(b, a), r = sub(p, a);
  const A = dot(u, u), E = dot(v, v), B = dot(u, v), c = dot(u, r), f = dot(v, r), D = A * E - B * B;
  let s = D > 1e-14 ? sat((B * f - c * E) / D) : 0;
  let t = (B * s + f) / E;
  if (t < 0) { t = 0; s = sat(-c / A); } else if (t > 1) { t = 1; s = sat((B - c) / A); }
  const w = sub(mad(p, u, s), mad(a, v, t));
  return dot(w, w);
}

export type SkinAndHand = Pick<GrabSolver, 'NCAP' | 'capA' | 'capB' | 'capR'> & { pos: ArrayLike<number>; tri: ArrayLike<number> };
export function penetration(s: SkinAndHand): { worstMM: number; pierced: number } {
  let worst = 0, pierced = 0;
  const at = (arr: ArrayLike<number>, i: number): Vec => [arr[i * 3]!, arr[i * 3 + 1]!, arr[i * 3 + 2]!];
  for (let c = 0; c < s.NCAP; c++) {
    const P = at(s.capA, c), Q = at(s.capB, c), r = s.capR[c]!;
    let best = Infinity, hit = false;
    for (let t = 0; t < s.tri.length; t += 3) {
      const V = [at(s.pos, s.tri[t]!), at(s.pos, s.tri[t + 1]!), at(s.pos, s.tri[t + 2]!)] as [Vec, Vec, Vec];
      let apart = false;
      for (let k = 0; k < 3 && !apart; k++) {
        apart = Math.max(V[0][k]!, V[1][k]!, V[2][k]!) < Math.min(P[k]!, Q[k]!) - r || Math.min(V[0][k]!, V[1][k]!, V[2][k]!) > Math.max(P[k]!, Q[k]!) + r;
      }
      if (apart) continue;
      const n = cross(sub(V[1], V[0]), sub(V[2], V[0])), nn = dot(n, n);
      if (nn < 1e-16) continue;
      const inside = (p: Vec): boolean => [0, 1, 2].every((k) => dot(cross(sub(V[(k + 1) % 3]!, V[k]!), sub(p, V[k]!)), n) >= 0);
      best = Math.min(best, segSegSq(P, Q, V[0], V[1]), segSegSq(P, Q, V[1], V[2]), segSegSq(P, Q, V[2], V[0]));
      const dp = dot(sub(P, V[0]), n), dq = dot(sub(Q, V[0]), n);
      if (inside(mad(P, n, -dp / nn))) best = Math.min(best, (dp * dp) / nn);
      if (inside(mad(Q, n, -dq / nn))) best = Math.min(best, (dq * dq) / nn);
      if (dp * dq < 0 && inside(mad(P, sub(Q, P), dp / (dp - dq)))) hit = true;
    }
    if (hit) { pierced++; best = 0; }
    if (best < r * r) worst = Math.max(worst, r - Math.sqrt(best));
  }
  return { worstMM: worst * MM, pierced };
}

export function flippedTriangles(s: GrabSolver): number {
  let flipped = 0;
  const at = (i: number): Vec => [s.pos[i * 3]!, s.pos[i * 3 + 1]!, s.pos[i * 3 + 2]!];
  for (let t = 0; t < s.tri.length; t += 3) {
    const i = s.tri[t]!, A = at(i);
    const n = cross(sub(at(s.tri[t + 1]!), A), sub(at(s.tri[t + 2]!), A));
    if (dot(n, [s.restN[i * 3]!, s.restN[i * 3 + 1]!, s.restN[i * 3 + 2]!]) < 0) flipped++;
  }
  return flipped;
}

// ---- full page runtime with a minimal DOM ------------------------------------------------------------------------
type Handler = (e: Record<string, unknown>) => void;
class FakeElement {
  tagName = 'DIV'; value = '0'; textContent = ''; innerHTML = '';
  clientWidth = 276; clientHeight = 44; width = 0; height = 0;
  dataset: Record<string, string> = {}; style: Record<string, string> = {};
  handlers = new Map<string, Handler[]>();
  classes = new Set<string>();
  classList = {
    add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
    remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
    toggle: (c: string, force?: boolean) => { const on = force ?? !this.classes.has(c); if (on) this.classes.add(c); else this.classes.delete(c); return on; },
    contains: (c: string) => this.classes.has(c),
  };
  get className(): string { return [...this.classes].join(' '); }
  set className(v: string) { this.classes = new Set(v.split(' ')); }
  addEventListener(type: string, fn: Handler): void { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  setAttribute(): void {}
  getAttribute(): null { return null; }
  setPointerCapture(): void {}
  appendChild<T>(x: T): T { return x; }
  blur(): void {}
  getBoundingClientRect(): object { return { left: 0, top: 0, width: 1280, height: 800 }; }
  getContext(): object { return new Proxy({}, { get: () => () => undefined, set: () => true }); }
  fire(type: string, e: Record<string, unknown> = {}): void { (this.handlers.get(type) ?? []).forEach((f) => f({ preventDefault() {}, target: this, ...e })); }
}

export interface Studio {
  version: string;
  SEG_U: number; SEG_V: number;
  state: { part: string; graspPose: string; gripClosure: number; wristTwistDeg: number; depthMM: number; hold: boolean; autoDemo: boolean; mode: string };
  ctrl: { phase: string; engage: number; wantPoint: THREE.Vector3; point: THREE.Vector3 };
  solver: GrabSolver;
  softBody: { pos: Float32Array; restPos: Float32Array; normals: Float32Array; colors: Float32Array; indices: Uint32Array };
  handRig: { root: THREE.Group; joints: Array<{ group: THREE.Group; finger: number; seg: number }> };
  orbit: { targetTheta: number; targetPhi: number; targetRadius: number };
  test: { active: boolean; done: boolean; passed: boolean; label: string };
  camera: THREE.PerspectiveCamera;
  renderer: { domElement: FakeElement };
  skinMaterial: THREE.MeshPhysicalMaterial;
  stepFrame(dt: number): number;
  rebuildRestShape(reset: boolean): void;
  startStabilityTest(): void;
  signedVolume(p: Float32Array): number;
  buildOBJ(deformed?: boolean): string;
  buildSnapshotJSON(): string;
  element(id: string): FakeElement;
  key(code: string): void;
  frames(n: number): void;
  /** Screen position of the current grab anchor. */
  anchorOnScreen(): { x: number; y: number };
}

export function bootStudio(): Studio {
  const elements = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id)!;
  };
  class FakeRenderer {
    domElement = element('canvas'); shadowMap = {}; info = { programs: [] };
    setPixelRatio(): void {} setSize(): void {} compile(): void {} render(): void {}
  }
  const windowTarget = new FakeElement();
  const win: Record<string, unknown> = {
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1, location: { search: '?debug&demo=0&quality=low' },
    addEventListener: windowTarget.addEventListener.bind(windowTarget), matchMedia: () => ({ matches: false }),
  };
  win.window = win;
  vm.runInNewContext(inlineScript, {
    window: win, THREE: { ...THREE, WebGLRenderer: FakeRenderer }, console, performance, setTimeout: () => 0, clearTimeout: () => undefined,
    requestAnimationFrame: () => 0, URLSearchParams, Blob: class {}, URL: {},
    document: { body: new FakeElement(), activeElement: new FakeElement(), addEventListener() {}, getElementById: element, querySelectorAll: () => [], createElement: () => new FakeElement() },
  });
  const hook = win.__biomorphHandGrab as Studio | undefined;
  if (!hook) throw new Error(`studio failed to boot: ${element('error-message').textContent}`);
  hook.element = element;
  hook.key = (code) => windowTarget.fire('keydown', { code });
  hook.frames = (n) => { for (let i = 0; i < n; i++) hook.stepFrame(1 / 60); };
  hook.anchorOnScreen = () => {
    hook.camera.updateMatrixWorld();
    const p = hook.ctrl.wantPoint.clone().project(hook.camera);
    return { x: ((p.x + 1) / 2) * 1280, y: ((1 - p.y) / 2) * 800 };
  };
  return hook;
}
