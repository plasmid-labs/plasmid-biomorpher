// Hand tool: turns pointer intent into a hand target and steps the grab solver on the studio mesh.
// The solver decides how far the hand really gets; nothing here writes a hand position directly except
// `reappear`, which places the open hand clear of the body. Pure on injected objects: no document/window.
import * as THREE from 'three';
import type { MeshBuffers } from '../../anatomy/meshBuffers';
import { computeSmoothNormals } from '../../anatomy/normals';
import { clamp, lerp, smoothstep } from '../../core/math';
import type { PartId, PhysicsState } from '../../state/studioState';
import type { HandGestures } from '../interaction';
import { createSkinPatch, HAND_MM } from './skinPatch';
import type { GrabSolver } from './solver';

/** The hand works on the limbs. Other parts keep the brush tools. */
export const HAND_PARTS: readonly PartId[] = ['arm', 'leg'];
export const supportsHand = (part: PartId): boolean => HAND_PARTS.includes(part);

export const HAND_POSES = ['full', 'pinch', 'tripod', 'palm'] as const;
export type HandPose = (typeof HAND_POSES)[number];
const POSE_WEIGHTS: Readonly<Record<HandPose, readonly number[]>> = {
  full: [0.95, 0.95, 0.98, 0.92, 0.86],
  pinch: [1.04, 1.06, 0.16, 0.12, 0.1],
  tripod: [1.02, 1.02, 1.0, 0.18, 0.14],
  palm: [-0.1, -0.12, -0.12, -0.12, -0.12],
};

export interface HandSettings {
  grip: number;
  twistDeg: number;
  depthMM: number;
  pose: HandPose;
  hold: boolean;
}
export const HAND_LIMITS = { twistDeg: 45, depthMM: [-10, 40] } as const;

export interface HandTool extends HandGestures {
  readonly solver: GrabSolver;
  readonly settings: Readonly<HandSettings>;
  readonly active: boolean;
  activate(part: PartId, gravity: number): void;
  deactivate(): void;
  /** Adopts a rebuilt body. */
  morphologyChanged(part: PartId, gravity: number): void;
  set(partial: Partial<HandSettings>): void;
  /** Lets go, also when Hold is on. */
  release(): void;
  /** Impulse wave through the soft tissue. */
  pulse(force: number): void;
  /** Steps and writes the skin. Returns true when mesh positions changed. */
  step(dt: number, physics: Readonly<PhysicsState>): boolean;
}

export interface HandToolOptions {
  readonly buffers: MeshBuffers;
  readonly onChange?: () => void;
  readonly onTouch?: () => void;
  /** Clock in ms, used to lower solver substeps on slow devices. */
  readonly now?: () => number;
}

const PALM_OFFSET = 0.075; // palm origin to skin when the palm just touches
const HOVER = 0.16;
const MAX_LIFT = 0.6;
const MAX_BLOCKED = 0.15; // s
const MAX_PULL = 0.55;
const DEFAULT_FORCE = 0.65; // physics.force at which the hand has its nominal strength
const ANCHORS: Partial<Record<PartId, readonly [number, number]>> = { arm: [0.6, 0.6], leg: [0.62, 0.66] };

export function createHandTool(options: HandToolOptions): HandTool {
  const { buffers, onChange, onTouch, now } = options;
  const patch = createSkinPatch(buffers);
  const { solver } = patch;
  const settings: HandSettings = { grip: 0.6, twistDeg: 0, depthMM: 22, pose: 'full', hold: false };

  const pickGeometry = new THREE.BufferGeometry();
  const pickPositions = new THREE.BufferAttribute(patch.rest, 3);
  pickGeometry.setAttribute('position', pickPositions);
  pickGeometry.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
  const pickMesh = new THREE.Mesh(pickGeometry); // undeformed copy: a dent must not move its own target
  const pickNormals = new Float32Array(patch.rest.length);

  let active = false;
  let currentPart: PartId = 'arm';
  let grabbing = false;
  let engage = 0; // 0 = open hand hovering, 1 = pose fully applied
  let lift = 0;
  let stuck = 0;
  let dirty = false;
  let touching = false;
  let gravityUsed = NaN;
  const point = new THREE.Vector3();
  const normal = new THREE.Vector3(0, 0, 1);
  const wantPoint = new THREE.Vector3();
  const wantNormal = new THREE.Vector3(0, 0, 1);
  const lastSurface = new THREE.Vector3();
  const hitNormal = new THREE.Vector3();
  const plane = new THREE.Plane();
  const planeHit = new THREE.Vector3();
  const viewDir = new THREE.Vector3();
  const pair = { grip: 0, twistDeg: 0 };
  const governor = { limit: 10, ms: 0, slow: 0, fast: 0 };

  function changed(): void {
    settings.grip = clamp(settings.grip, 0, 1);
    settings.twistDeg = clamp(settings.twistDeg, -HAND_LIMITS.twistDeg, HAND_LIMITS.twistDeg);
    settings.depthMM = clamp(settings.depthMM, HAND_LIMITS.depthMM[0], HAND_LIMITS.depthMM[1]);
    onChange?.();
  }

  function refreshRest(gravity: number, reset: boolean): void {
    gravityUsed = gravity;
    patch.setRest(gravity, reset);
    computeSmoothNormals(patch.rest, buffers.indices, pickNormals);
    pickPositions.needsUpdate = true;
    pickGeometry.computeBoundingSphere();
    dirty = true;
  }

  function reappear(): void {
    point.copy(wantPoint);
    normal.copy(wantNormal);
    engage = 0;
    for (lift = 0; ; lift += 0.05) {
      const off = PALM_OFFSET + HOVER + lift;
      solver.placeHand(
        point.x + normal.x * off, point.y + normal.y * off, point.z + normal.z * off,
        normal.x, normal.y, normal.z, null,
      );
      if (lift > MAX_LIFT || solver.measurePenetrationMM() === 0) break;
    }
  }

  function goToAnchor(part: PartId): void {
    const [u, v] = ANCHORS[part] ?? [0.6, 0.6];
    const i = (Math.round(v * solver.NV) * solver.NU + Math.round(u * solver.NU)) * 3;
    wantPoint.set(solver.rest[i]!, solver.rest[i + 1]!, solver.rest[i + 2]!);
    wantNormal.set(solver.restN[i]!, solver.restN[i + 1]!, solver.restN[i + 2]!);
    lastSurface.copy(wantPoint);
    reappear();
  }

  function pick(raycaster: THREE.Raycaster): THREE.Vector3 | null {
    const hit = raycaster.intersectObject(pickMesh, false)[0];
    if (!hit?.face) return null;
    // Smooth normal: a facet normal would make the wrist tick from triangle to triangle.
    hitNormal.set(0, 0, 0);
    for (const v of [hit.face.a, hit.face.b, hit.face.c]) {
      hitNormal.x += pickNormals[v * 3]!;
      hitNormal.y += pickNormals[v * 3 + 1]!;
      hitNormal.z += pickNormals[v * 3 + 2]!;
    }
    hitNormal.normalize();
    return hit.point;
  }

  function aim(surface: THREE.Vector3): void {
    wantPoint.copy(surface);
    wantNormal.copy(hitNormal);
    lastSurface.copy(surface);
  }

  function updateTarget(dt: number): void {
    const wanted = grabbing || settings.hold;
    engage = clamp(engage + (wanted ? 3.4 : -4.5) * dt, 0, 1);
    // Letting go must always end without contact, also when a finger is caught behind a bulge.
    if (!wanted && engage === 0 && solver.stats.contacts > 0) {
      stuck += dt;
      lift = Math.min(lift + 0.5 * dt, MAX_LIFT);
      if (stuck > 1.5) { reappear(); stuck = 0; }
    } else stuck = 0;
    // Forced where the skin cannot follow: the hand slips off and closes again.
    if (solver.stats.blockedS > MAX_BLOCKED) reappear();
    const k = 1 - Math.exp(-16 * dt);
    point.lerp(wantPoint, k);
    normal.lerp(wantNormal, k);
    if (normal.lengthSq() < 0.01) normal.copy(wantNormal);
    normal.normalize();

    // The palm lands first and the fingers close second; letting go plays it backwards.
    const land = smoothstep(0, 0.55, engage);
    const close = smoothstep(0.4, 1, engage);
    const off = PALM_OFFSET + lerp(HOVER + lift, -settings.depthMM / HAND_MM, land);
    const target = solver.qTarget;
    target[0] = point.x + normal.x * off;
    target[1] = point.y + normal.y * off;
    target[2] = point.z + normal.z * off;
    target[3] = THREE.MathUtils.degToRad(settings.twistDeg) * land;
    POSE_WEIGHTS[settings.pose].forEach((w, f) => { target[4 + f] = lerp(0.02, settings.grip * w, close); });
    solver.normalTarget[0] = normal.x;
    solver.normalTarget[1] = normal.y;
    solver.normalTarget[2] = normal.z;
  }

  function applyPhysics(physics: Readonly<PhysicsState>): void {
    if (physics.gravity !== gravityUsed) refreshRest(physics.gravity, false);
    const p = solver.params;
    const strength = physics.force / DEFAULT_FORCE;
    const next = {
      stiffnessKPa: physics.stiffness, poisson: physics.poisson, dampingRatio: physics.damping, laxity: 0,
      maxPressN: 45 * strength, maxFingerNm: Math.min(0.5 * strength, 1.5), substeps: governor.limit,
    };
    const keys = Object.keys(next) as (keyof typeof next)[];
    if (keys.every((key) => p[key] === next[key])) return;
    Object.assign(p, next);
    solver.updateMaterial();
    solver.wake();
  }

  function govern(ms: number, dt: number): void {
    governor.ms += (ms - governor.ms) * 0.08;
    governor.slow = governor.ms > 13 ? governor.slow + dt : 0;
    governor.fast = governor.ms < 6 && governor.limit < 10 ? governor.fast + dt : 0;
    if (governor.slow > 0.75 && governor.limit > 6) { governor.limit -= 2; governor.slow = 0; }
    if (governor.fast > 3) { governor.limit += 2; governor.fast = 0; }
  }

  return {
    solver,
    settings,
    get active(): boolean { return active; },
    get grabbing(): boolean { return grabbing; },

    activate(part, gravity): void {
      active = true;
      currentPart = part;
      grabbing = false;
      settings.hold = false;
      refreshRest(gravity, true);
      patch.adoptMesh();
      goToAnchor(part);
      changed();
    },

    deactivate(): void {
      active = false;
      grabbing = false;
      settings.hold = false;
      buffers.velocities.fill(0); // the brush solver takes over from the current shape
      changed();
    },

    morphologyChanged(part, gravity): void {
      if (part !== currentPart) {
        currentPart = part;
        grabbing = false;
        refreshRest(gravity, true);
        goToAnchor(part);
        return;
      }
      // Sliders reshape the limb under the hand; contact pushes it out unless the change was a jump.
      refreshRest(gravity, false);
      if (solver.measurePenetrationMM() > 5) reappear();
    },

    set(partial): void {
      Object.assign(settings, partial);
      changed();
    },

    release(): void {
      grabbing = false;
      settings.hold = false;
      changed();
    },

    pulse(force): void {
      solver.impulse((node, vel) => {
        const kick = ((1 - solver.pin[node]!) * force) / DEFAULT_FORCE;
        vel[node * 3]! += 1.6 * kick;
        vel[node * 3 + 1]! -= 4.2 * kick;
      });
    },

    step(dt, physics): boolean {
      const start = now?.() ?? 0;
      applyPhysics(physics);
      updateTarget(dt);
      const ticks = solver.advance(dt);
      if (!Number.isFinite(solver.stats.kineticMJ) || !Number.isFinite(solver.q[0])) {
        solver.qVel.fill(0);
        refreshRest(gravityUsed, true);
        grabbing = false;
        reappear();
      }
      const write = dirty || patch.fading || (ticks > 0 && !solver.stats.asleep);
      if (write) patch.writeMesh(dt);
      dirty = false;
      if (solver.stats.contacts > 0 && !touching) onTouch?.();
      touching = solver.stats.contacts > 0;
      if (now) govern(now() - start, dt);
      return write;
    },

    begin(raycaster): boolean {
      const surface = pick(raycaster);
      if (!surface) return false;
      const far = point.distanceTo(surface) > 0.45 || normal.dot(hitNormal) < 0.3;
      aim(surface);
      if (far) reappear();
      grabbing = true;
      return true;
    },

    drag(raycaster, camera): void {
      const surface = pick(raycaster);
      if (surface) { aim(surface); return; }
      // Off the silhouette: pull away from the last surface point, in the view plane.
      camera.getWorldDirection(viewDir);
      plane.setFromNormalAndCoplanarPoint(viewDir.negate(), lastSurface);
      if (!raycaster.ray.intersectPlane(plane, planeHit)) return;
      planeHit.sub(lastSurface).clampLength(0, MAX_PULL);
      wantPoint.copy(lastSurface).add(planeHit);
    },

    beginPair(): void {
      pair.grip = settings.grip;
      pair.twistDeg = settings.twistDeg;
    },

    pair(spreadPx, angle): void {
      settings.grip = pair.grip - spreadPx / 220;
      settings.twistDeg = pair.twistDeg - THREE.MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)));
      changed();
    },

    squeeze(step): void {
      settings.grip += step;
      changed();
    },

    end(): void { grabbing = false; },
  };
}
