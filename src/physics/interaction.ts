// Pointer, multi-touch pinch/orbit, raycast contact reticle, and soft-body interaction input (index.html §6, §9, §10).
// Pure on injected domElement: zero document. or window. references anywhere in this module.
import * as THREE from 'three';
import type { ClothBuffers } from '../cloth/clothBuffers';
import type { ClothPullInput } from '../cloth/cpu/vbdDatCpuSolver';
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
  clothMesh?: THREE.Object3D;
  getActiveCloth?: () => ClothBuffers | null;
  contactReticle: THREE.Object3D;
  orbit: OrbitController;
  getTool: () => ToolId;
  getPhysics: () => Pick<Readonly<PhysicsState>, 'radius' | 'force'>;
  onTactileAudio?: (intensity: number) => void;
  onClothAudio?: (intensity: number) => void;
}

export interface ClothTetherPoints {
  readonly active: boolean;
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
}

export interface InteractionController {
  readonly state: InteractionState;
  toSolverInput(): SoftBodyInteractionInput;
  toClothPullInput(): ClothPullInput | undefined;
  getClothTetherPoints(): ClothTetherPoints;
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
    clothMesh,
    getActiveCloth,
    contactReticle,
    orbit,
    getTool,
    getPhysics,
    onTactileAudio,
    onClothAudio,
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
  const clothTetherFrom = new THREE.Vector3();
  const defaultNormal = new THREE.Vector3(0, 0, 1);

  let isOrbitDragging = false;
  let lastOrbitX = 0;
  let lastOrbitY = 0;
  let pinchStartDist = 0;
  let pinchStartRadius = orbit.state.radius;
  let lastTwoFingerMidX = 0;
  let lastTwoFingerMidY = 0;
  let activeHitTarget: 'body' | 'cloth' = 'body';
  let activeClothVertIdx = -1;
  let activeClothPanelId = -1;
  let activeClothRestPos: [number, number, number] = [0, 0, 0];

  function updateRayFromEvent(clientX: number, clientY: number): void {
    const rect = domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointerNDC, camera);
  }

  function findClosestClothVertex(
    cloth: ClothBuffers,
    pt: THREE.Vector3,
  ): { vertIdx: number; panelId: number; restPos: [number, number, number] } {
    let bestV = 0;
    let bestD2 = Infinity;
    for (let v = 0; v < cloth.vertexCount; v++) {
      const v3 = v * 3;
      const dx = cloth.positions[v3]! - pt.x;
      const dy = cloth.positions[v3 + 1]! - pt.y;
      const dz = cloth.positions[v3 + 2]! - pt.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestV = v;
      }
    }
    return {
      vertIdx: bestV,
      panelId: cloth.panelId[bestV] ?? -1,
      restPos: [
        cloth.restPos[bestV * 3] ?? 0,
        cloth.restPos[bestV * 3 + 1] ?? 0,
        cloth.restPos[bestV * 3 + 2] ?? 0,
      ],
    };
  }

  function raycastScene(
    clientX: number,
    clientY: number,
  ): { hit: THREE.Intersection; target: 'body' | 'cloth' } | null {
    updateRayFromEvent(clientX, clientY);
    if (clothMesh && clothMesh.visible) {
      const hits = raycaster.intersectObjects([clothMesh, bodyMesh], false);
      const first = hits[0];
      if (!first) return null;
      return {
        hit: first,
        target: first.object === clothMesh ? 'cloth' : 'body',
      };
    }
    const hits = raycaster.intersectObject(bodyMesh, false);
    const first = hits[0];
    return first ? { hit: first, target: 'body' } : null;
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
      activeHitTarget = 'body';
      activeClothVertIdx = -1;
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

    const res = raycastScene(e.clientX, e.clientY);
    if (res) {
      const { hit, target } = res;
      state.active = true;
      activeHitTarget = target;
      state.hitPoint.copy(hit.point);
      state.hitNormal.copy(hit.face ? hit.face.normal : defaultNormal).normalize();
      state.grabStartPoint.copy(hit.point);
      state.grabTargetPoint.copy(hit.point);
      camera.getWorldDirection(tmpVecB);
      state.grabPlane.setFromNormalAndCoplanarPoint(tmpVecB.negate(), hit.point);

      const cloth = getActiveCloth?.() ?? null;
      if (target === 'cloth' && cloth) {
        const closest = findClosestClothVertex(cloth, hit.point);
        activeClothVertIdx = closest.vertIdx;
        activeClothPanelId = closest.panelId;
        activeClothRestPos = closest.restPos;
        onClothAudio?.(0.5 * getPhysics().force);
      } else {
        activeClothVertIdx = -1;
        activeClothPanelId = -1;
        onTactileAudio?.(0.55 * getPhysics().force);
      }
      showReticleAt(hit);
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
        const res = raycastScene(e.clientX, e.clientY);
        if (res) {
          const { hit, target } = res;
          activeHitTarget = target;
          state.hitPoint.copy(hit.point);
          state.hitNormal.copy(hit.face ? hit.face.normal : defaultNormal).normalize();
          const cloth = getActiveCloth?.() ?? null;
          if (target === 'cloth' && cloth) {
            const closest = findClosestClothVertex(cloth, hit.point);
            activeClothVertIdx = closest.vertIdx;
            activeClothPanelId = closest.panelId;
            activeClothRestPos = closest.restPos;
          }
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
      activeHitTarget = 'body';
      activeClothVertIdx = -1;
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
      const tool = getTool();
      const bypassBody = tool === 'grab' && activeHitTarget === 'cloth';
      return {
        active: state.active && !bypassBody,
        tool,
        hitPoint: state.hitPoint,
        hitNormal: state.hitNormal,
        grabStartPoint: state.grabStartPoint,
        grabTargetPoint: state.grabTargetPoint,
        prevPeakPressureKPa: state.peakPressureKPa,
      };
    },

    toClothPullInput(): ClothPullInput | undefined {
      const cloth = getActiveCloth?.() ?? null;
      const tool = getTool();
      if (!state.active || !cloth || tool === 'orbit') {
        return undefined;
      }
      if (tool === 'grab') {
        if (activeHitTarget !== 'cloth') return undefined;
        return {
          active: true,
          tool: 'grab',
          panelId: activeClothPanelId,
          hitRestPos: activeClothRestPos,
          targetWorldPos: [
            state.grabTargetPoint.x,
            state.grabTargetPoint.y,
            state.grabTargetPoint.z,
          ],
          hitNormal: [state.hitNormal.x, state.hitNormal.y, state.hitNormal.z],
          radius: getPhysics().radius,
          forceGain: getPhysics().force,
        };
      }
      const closest =
        activeHitTarget === 'cloth' && activeClothVertIdx >= 0
          ? { panelId: activeClothPanelId, restPos: activeClothRestPos }
          : findClosestClothVertex(cloth, state.hitPoint);
      return {
        active: true,
        tool,
        panelId: activeHitTarget === 'cloth' ? closest.panelId : -1,
        hitRestPos: closest.restPos,
        targetWorldPos: [state.hitPoint.x, state.hitPoint.y, state.hitPoint.z],
        hitNormal: [state.hitNormal.x, state.hitNormal.y, state.hitNormal.z],
        radius: getPhysics().radius,
        forceGain: getPhysics().force,
      };
    },

    getClothTetherPoints(): ClothTetherPoints {
      const cloth = getActiveCloth?.() ?? null;
      const isGrabCloth =
        state.active &&
        getTool() === 'grab' &&
        activeHitTarget === 'cloth' &&
        cloth !== null &&
        activeClothVertIdx >= 0 &&
        activeClothVertIdx < cloth.vertexCount;
      if (!isGrabCloth || !cloth) {
        return { active: false, from: clothTetherFrom, to: state.grabTargetPoint };
      }
      const v3 = activeClothVertIdx * 3;
      clothTetherFrom.set(cloth.positions[v3]!, cloth.positions[v3 + 1]!, cloth.positions[v3 + 2]!);
      return {
        active: true,
        from: clothTetherFrom,
        to: state.grabTargetPoint,
      };
    },

    applySolverPeaks(peaks: SoftBodyStepPeaks): void {
      state.peakDispMm = peaks.peakDispMm;
      state.peakPressureKPa = peaks.peakPressureKPa;
    },

    cancel(): void {
      state.active = false;
      activeHitTarget = 'body';
      activeClothVertIdx = -1;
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
