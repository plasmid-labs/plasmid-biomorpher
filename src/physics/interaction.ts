// Pointer, multi-touch pinch/orbit, raycast contact reticle, and soft-body interaction input (index.html §6, §9, §10).
// Pure on injected domElement: zero document. or window. references anywhere in this module.
import * as THREE from 'three';
import { clamp } from '../core/math';
import {
  ORBIT_RADIUS_MAX,
  ORBIT_RADIUS_MIN,
  type OrbitController,
} from '../rendering/cameraOrbit';
import type { PhysicsState, ToolId } from '../state/studioState';
import type { SoftBodyInteractionInput, SoftBodyStepPeaks } from './softBodySolver';

export interface InteractionState {
  active: boolean;
  readonly hitPoint: THREE.Vector3;
  readonly hitNormal: THREE.Vector3;
  readonly grabStartPoint: THREE.Vector3;
  readonly grabTargetPoint: THREE.Vector3;
  readonly grabPlane: THREE.Plane;
  peakPressureKPa: number;
  peakDispMm: number;
}

export interface InteractionPointerTarget {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  setPointerCapture?(pointerId: number): void;
}

export interface CreateInteractionOptions {
  domElement: InteractionPointerTarget;
  camera: THREE.Camera;
  bodyMesh: THREE.Object3D;
  contactReticle: THREE.Object3D;
  orbit: OrbitController;
  getTool: () => ToolId;
  getPhysics: () => Pick<Readonly<PhysicsState>, 'radius' | 'force'>;
  onTactileAudio?: (intensity: number) => void;
}

export interface InteractionController {
  readonly state: InteractionState;
  toSolverInput(): SoftBodyInteractionInput;
  applySolverPeaks(peaks: SoftBodyStepPeaks): void;
  cancel(): void;
  dispose(): void;
}

export function createContactReticle(): THREE.Mesh {
  const reticleGeo = new THREE.RingGeometry(0.045, 0.058, 32);
  const reticleMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.72,
    depthTest: false,
  });
  const contactReticle = new THREE.Mesh(reticleGeo, reticleMat);
  contactReticle.visible = false;
  contactReticle.renderOrder = 10;
  return contactReticle;
}

export function createInteractionController(
  options: CreateInteractionOptions,
): InteractionController {
  const {
    domElement,
    camera,
    bodyMesh,
    contactReticle,
    orbit,
    getTool,
    getPhysics,
    onTactileAudio,
  } = options;

  const state: InteractionState = {
    active: false,
    hitPoint: new THREE.Vector3(),
    hitNormal: new THREE.Vector3(),
    grabStartPoint: new THREE.Vector3(),
    grabTargetPoint: new THREE.Vector3(),
    grabPlane: new THREE.Plane(),
    peakPressureKPa: 0,
    peakDispMm: 0,
  };

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const activePointers = new Map<number, { x: number; y: number }>();
  const tmpVecA = new THREE.Vector3();
  const tmpVecB = new THREE.Vector3();
  const defaultNormal = new THREE.Vector3(0, 0, 1);

  let isOrbitDragging = false;
  let lastOrbitX = 0;
  let lastOrbitY = 0;
  let pinchStartDist = 0;
  let pinchStartRadius = orbit.state.radius;
  let lastTwoFingerMidX = 0;
  let lastTwoFingerMidY = 0;

  function updateRayFromEvent(clientX: number, clientY: number): void {
    const rect = domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointerNDC, camera);
  }

  function raycastBody(clientX: number, clientY: number): THREE.Intersection | null {
    updateRayFromEvent(clientX, clientY);
    const hits = raycaster.intersectObject(bodyMesh, false);
    return hits[0] ?? null;
  }

  function showReticleAt(hit: THREE.Intersection): void {
    const normal = hit.face ? hit.face.normal : defaultNormal;
    contactReticle.visible = true;
    contactReticle.position.copy(hit.point).addScaledVector(normal, 0.008);
    tmpVecA.copy(hit.point).add(normal);
    contactReticle.lookAt(tmpVecA);
    const s = getPhysics().radius * 3.6;
    contactReticle.scale.set(s, s, s);
  }

  const onContextMenu = (evt: Event): void => {
    evt.preventDefault();
  };

  const onPointerDown = (evt: Event): void => {
    const e = evt as PointerEvent;
    domElement.setPointerCapture?.(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger touch -> Pinch zoom & Orbit
    if (activePointers.size === 2) {
      state.active = false;
      contactReticle.visible = false;
      const pts = Array.from(activePointers.values());
      const p0 = pts[0];
      const p1 = pts[1];
      if (p0 && p1) {
        pinchStartDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        pinchStartRadius = orbit.state.radius;
        lastTwoFingerMidX = 0.5 * (p0.x + p1.x);
        lastTwoFingerMidY = 0.5 * (p0.y + p1.y);
      }
      return;
    }

    if (e.button === 2 || e.button === 1 || getTool() === 'orbit') {
      isOrbitDragging = true;
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
      return;
    }

    const hit = raycastBody(e.clientX, e.clientY);
    if (hit) {
      state.active = true;
      state.hitPoint.copy(hit.point);
      state.hitNormal.copy(hit.face ? hit.face.normal : defaultNormal).normalize();
      state.grabStartPoint.copy(hit.point);
      state.grabTargetPoint.copy(hit.point);
      camera.getWorldDirection(tmpVecB);
      state.grabPlane.setFromNormalAndCoplanarPoint(tmpVecB.negate(), hit.point);
      showReticleAt(hit);
      onTactileAudio?.(0.55 * getPhysics().force);
    } else {
      // Clicking empty background orbits camera smoothly
      isOrbitDragging = true;
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
    }
  };

  const onPointerMove = (evt: Event): void => {
    const e = evt as PointerEvent;
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger touch navigation
    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const p0 = pts[0];
      const p1 = pts[1];
      if (p0 && p1) {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        if (pinchStartDist > 10) {
          orbit.state.radius = clamp(
            pinchStartRadius * (pinchStartDist / dist),
            ORBIT_RADIUS_MIN,
            ORBIT_RADIUS_MAX,
          );
        }
        const midX = 0.5 * (p0.x + p1.x);
        const midY = 0.5 * (p0.y + p1.y);
        orbit.state.theta -= (midX - lastTwoFingerMidX) * 0.0085;
        orbit.state.phi -= (midY - lastTwoFingerMidY) * 0.0085;
        lastTwoFingerMidX = midX;
        lastTwoFingerMidY = midY;
        orbit.update();
      }
      return;
    }

    if (isOrbitDragging) {
      const dx = e.clientX - lastOrbitX;
      const dy = e.clientY - lastOrbitY;
      orbit.state.theta -= dx * 0.0082;
      orbit.state.phi -= dy * 0.0082;
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
      orbit.update();
      return;
    }

    if (state.active) {
      if (getTool() === 'grab') {
        updateRayFromEvent(e.clientX, e.clientY);
        raycaster.ray.intersectPlane(state.grabPlane, state.grabTargetPoint);
        contactReticle.position.copy(state.grabTargetPoint);
      } else {
        const hit = raycastBody(e.clientX, e.clientY);
        if (hit) {
          state.hitPoint.copy(hit.point);
          state.hitNormal.copy(hit.face ? hit.face.normal : defaultNormal).normalize();
          showReticleAt(hit);
        }
      }
    }
  };

  const endPointer = (evt: Event): void => {
    const e = evt as PointerEvent;
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) {
      pinchStartDist = 0;
    }
    if (activePointers.size === 0) {
      isOrbitDragging = false;
      state.active = false;
      contactReticle.visible = false;
    }
  };

  const onWheel = (evt: Event): void => {
    const e = evt as WheelEvent;
    e.preventDefault();
    orbit.state.radius = clamp(
      orbit.state.radius + e.deltaY * 0.0018,
      ORBIT_RADIUS_MIN,
      ORBIT_RADIUS_MAX,
    );
    orbit.update();
  };

  domElement.addEventListener('contextmenu', onContextMenu);
  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', endPointer);
  domElement.addEventListener('pointercancel', endPointer);
  domElement.addEventListener('wheel', onWheel, { passive: false });

  return {
    state,

    toSolverInput(): SoftBodyInteractionInput {
      return {
        active: state.active,
        tool: getTool(),
        hitPoint: state.hitPoint,
        hitNormal: state.hitNormal,
        grabStartPoint: state.grabStartPoint,
        grabTargetPoint: state.grabTargetPoint,
        prevPeakPressureKPa: state.peakPressureKPa,
      };
    },

    applySolverPeaks(peaks: SoftBodyStepPeaks): void {
      state.peakDispMm = peaks.peakDispMm;
      state.peakPressureKPa = peaks.peakPressureKPa;
    },

    cancel(): void {
      state.active = false;
      isOrbitDragging = false;
      contactReticle.visible = false;
      activePointers.clear();
      pinchStartDist = 0;
    },

    dispose(): void {
      domElement.removeEventListener('contextmenu', onContextMenu);
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', endPointer);
      domElement.removeEventListener('pointercancel', endPointer);
      domElement.removeEventListener('wheel', onWheel);
    },
  };
}
