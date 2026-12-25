import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  ORBIT_RADIUS_MAX,
  ORBIT_RADIUS_MIN,
  createCameraOrbit,
} from '../../src/rendering/cameraOrbit';
import {
  createContactReticle,
  createInteractionController,
  type InteractionPointerTarget,
} from '../../src/physics/interaction';
import type { ToolId } from '../../src/state/studioState';

interface FakeEventInit {
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  button?: number;
  deltaY?: number;
}

class FakePointerTarget implements InteractionPointerTarget {
  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  public readonly capturedPointers: number[] = [];

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    _options?: boolean | AddEventListenerOptions,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    _options?: boolean | EventListenerOptions,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 800, height: 600 };
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.push(pointerId);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  dispatch(type: string, init: FakeEventInit = {}): { defaultPrevented: boolean } {
    let defaultPrevented = false;
    const evt = {
      pointerId: init.pointerId ?? 1,
      clientX: init.clientX ?? 0,
      clientY: init.clientY ?? 0,
      button: init.button ?? 0,
      deltaY: init.deltaY ?? 0,
      preventDefault(): void {
        defaultPrevented = true;
      },
    } as unknown as Event;

    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      if (typeof listener === 'function') {
        listener(evt);
      } else {
        listener.handleEvent(evt);
      }
    }
    return { defaultPrevented };
  }
}

function createHarness(initialTool: ToolId = 'poke') {
  const domElement = new FakePointerTarget();
  const camera = new THREE.PerspectiveCamera(36, 800 / 600, 0.05, 40);
  const orbit = createCameraOrbit(camera);
  orbit.update();

  const bodyMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 16, 12),
    new THREE.MeshBasicMaterial(),
  );
  bodyMesh.updateMatrixWorld(true);

  const contactReticle = createContactReticle();
  let tool: ToolId = initialTool;
  const physics = { radius: 0.25, force: 0.65 };
  const onTactileAudio = vi.fn();

  const controller = createInteractionController({
    domElement,
    camera,
    bodyMesh,
    contactReticle,
    orbit,
    getTool: () => tool,
    getPhysics: () => physics,
    onTactileAudio,
  });

  return {
    domElement,
    camera,
    orbit,
    bodyMesh,
    contactReticle,
    controller,
    onTactileAudio,
    physics,
    setTool(next: ToolId) {
      tool = next;
    },
  };
}

describe('createContactReticle', () => {
  it('builds a hidden RingGeometry mesh matching v3.7 defaults', () => {
    const reticle = createContactReticle();
    expect(reticle).toBeInstanceOf(THREE.Mesh);
    expect(reticle.geometry).toBeInstanceOf(THREE.RingGeometry);
    expect(reticle.visible).toBe(false);
    expect(reticle.renderOrder).toBe(10);

    const mat = reticle.material as THREE.MeshBasicMaterial;
    expect(mat.color.getHex()).toBe(0x38bdf8);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.72, 6);
    expect(mat.depthTest).toBe(false);
  });
});

describe('createInteractionController', () => {
  it('center click hits sphere, activates interaction, shows reticle, triggers audio, and populates solver input', () => {
    const h = createHarness('poke');

    h.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 });

    expect(h.domElement.capturedPointers).toEqual([1]);
    expect(h.controller.state.active).toBe(true);
    expect(h.contactReticle.visible).toBe(true);
    expect(h.contactReticle.scale.x).toBeCloseTo(h.physics.radius * 3.6, 6);
    expect(h.onTactileAudio).toHaveBeenCalledTimes(1);
    expect(h.onTactileAudio).toHaveBeenCalledWith(0.55 * h.physics.force);

    expect(h.controller.state.hitPoint.z).toBeGreaterThan(0.2);
    expect(h.controller.state.hitNormal.length()).toBeCloseTo(1, 5);
    expect(h.controller.state.hitNormal.z).toBeGreaterThan(0.8);

    const solverIn = h.controller.toSolverInput();
    expect(solverIn.active).toBe(true);
    expect(solverIn.tool).toBe('poke');
    expect(solverIn.hitPoint.z).toBeCloseTo(h.controller.state.hitPoint.z, 6);
    expect(solverIn.hitNormal.z).toBeCloseTo(h.controller.state.hitNormal.z, 6);

    // Moving pointer while touching with poke tool updates hitPoint & reticle
    const prevHitX = h.controller.state.hitPoint.x;
    h.domElement.dispatch('pointermove', { pointerId: 1, clientX: 430, clientY: 290 });
    expect(h.controller.state.hitPoint.x).toBeGreaterThan(prevHitX);

    h.controller.applySolverPeaks({ peakDispMm: 12.4, peakPressureKPa: 3.8 });
    expect(h.controller.state.peakDispMm).toBe(12.4);
    expect(h.controller.state.peakPressureKPa).toBe(3.8);
    expect(h.controller.toSolverInput().prevPeakPressureKPa).toBe(3.8);

    h.domElement.dispatch('pointerup', { pointerId: 1, clientX: 430, clientY: 290 });
    expect(h.controller.state.active).toBe(false);
    expect(h.contactReticle.visible).toBe(false);

    // Compile-time check that HTMLElement structurally satisfies InteractionPointerTarget
    const _acceptsHtmlElement: (el: HTMLElement) => InteractionPointerTarget = (el) => el;
    expect(typeof _acceptsHtmlElement).toBe('function');
  });

  it('grab tool drags across the grab plane and updates grabTargetPoint & reticle position', () => {
    const h = createHarness('grab');

    h.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 });
    expect(h.controller.state.active).toBe(true);

    const startX = h.controller.state.grabStartPoint.x;
    const startY = h.controller.state.grabStartPoint.y;

    h.domElement.dispatch('pointermove', { pointerId: 1, clientX: 480, clientY: 250 });

    expect(h.controller.state.grabTargetPoint.x).toBeGreaterThan(startX + 0.05);
    expect(h.controller.state.grabTargetPoint.y).toBeGreaterThan(startY + 0.05);
    expect(h.contactReticle.position.x).toBeCloseTo(h.controller.state.grabTargetPoint.x, 6);
    expect(h.contactReticle.position.y).toBeCloseTo(h.controller.state.grabTargetPoint.y, 6);
    expect(h.controller.toSolverInput().grabTargetPoint.x).toBeCloseTo(
      h.controller.state.grabTargetPoint.x,
      6,
    );
  });

  it('background miss or orbit tool drags orbit theta and phi without activating touch', () => {
    // Background miss at corner
    const hMiss = createHarness('poke');
    const initTheta = hMiss.orbit.state.theta;
    const initPhi = hMiss.orbit.state.phi;

    hMiss.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 10, clientY: 10, button: 0 });
    expect(hMiss.controller.state.active).toBe(false);
    expect(hMiss.contactReticle.visible).toBe(false);

    hMiss.domElement.dispatch('pointermove', { pointerId: 1, clientX: 110, clientY: 60 });
    expect(hMiss.orbit.state.theta).toBeCloseTo(initTheta - 100 * 0.0082, 6);
    expect(hMiss.orbit.state.phi).toBeCloseTo(initPhi - 50 * 0.0082, 6);

    // Orbit tool directly over center of sphere still orbits
    const hOrbit = createHarness('orbit');
    hOrbit.domElement.dispatch('pointerdown', { pointerId: 2, clientX: 400, clientY: 300, button: 0 });
    expect(hOrbit.controller.state.active).toBe(false);
    expect(hOrbit.onTactileAudio).not.toHaveBeenCalled();

    hOrbit.domElement.dispatch('pointermove', { pointerId: 2, clientX: 350, clientY: 325 });
    expect(hOrbit.orbit.state.theta).toBeCloseTo(initTheta + 50 * 0.0082, 6);
    expect(hOrbit.orbit.state.phi).toBeCloseTo(initPhi - 25 * 0.0082, 6);
  });

  it('wheel zooms orbit radius within [0.85, 5.2] and prevents default', () => {
    const h = createHarness('poke');
    const initialRadius = h.orbit.state.radius;

    const ev1 = h.domElement.dispatch('wheel', { deltaY: 200 });
    expect(ev1.defaultPrevented).toBe(true);
    expect(h.orbit.state.radius).toBeCloseTo(initialRadius + 200 * 0.0018, 6);

    h.domElement.dispatch('wheel', { deltaY: 100000 });
    expect(h.orbit.state.radius).toBe(ORBIT_RADIUS_MAX);

    h.domElement.dispatch('wheel', { deltaY: -100000 });
    expect(h.orbit.state.radius).toBe(ORBIT_RADIUS_MIN);
  });

  it('two-finger pinch cancels active touch, hides reticle, and adjusts zoom & orbit', () => {
    const h = createHarness('poke');

    // First finger hits the sphere
    h.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 });
    expect(h.controller.state.active).toBe(true);
    expect(h.contactReticle.visible).toBe(true);

    // Second finger lands -> cancels touch and starts pinch
    h.domElement.dispatch('pointerdown', { pointerId: 2, clientX: 500, clientY: 300, button: 0 });
    expect(h.controller.state.active).toBe(false);
    expect(h.contactReticle.visible).toBe(false);

    const startRadius = h.orbit.state.radius;
    const startTheta = h.orbit.state.theta;

    // Spread fingers to 200px apart (pinchStartDist = 100) and pan midpoint right by 20px
    h.domElement.dispatch('pointermove', { pointerId: 2, clientX: 640, clientY: 300 });
    // Now p1=(400,300), p2=(640,300) -> dist=240, mid=(520,300) vs prevMid=(450,300)
    expect(h.orbit.state.radius).toBeCloseTo(startRadius * (100 / 240), 6);
    expect(h.orbit.state.theta).toBeCloseTo(startTheta - 70 * 0.0085, 6);
  });

  it('cancel() and dispose() cleanly reset state and unbind all listeners', () => {
    const h = createHarness('poke');

    expect(h.domElement.listenerCount('contextmenu')).toBe(1);
    expect(h.domElement.listenerCount('pointerdown')).toBe(1);
    expect(h.domElement.listenerCount('pointermove')).toBe(1);
    expect(h.domElement.listenerCount('pointerup')).toBe(1);
    expect(h.domElement.listenerCount('pointercancel')).toBe(1);
    expect(h.domElement.listenerCount('wheel')).toBe(1);

    const ctxEv = h.domElement.dispatch('contextmenu');
    expect(ctxEv.defaultPrevented).toBe(true);

    h.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 });
    expect(h.controller.state.active).toBe(true);
    expect(h.contactReticle.visible).toBe(true);

    h.controller.cancel();
    expect(h.controller.state.active).toBe(false);
    expect(h.contactReticle.visible).toBe(false);

    h.controller.dispose();
    expect(h.domElement.listenerCount('contextmenu')).toBe(0);
    expect(h.domElement.listenerCount('pointerdown')).toBe(0);
    expect(h.domElement.listenerCount('pointermove')).toBe(0);
    expect(h.domElement.listenerCount('pointerup')).toBe(0);
    expect(h.domElement.listenerCount('pointercancel')).toBe(0);
    expect(h.domElement.listenerCount('wheel')).toBe(0);

    // Events after dispose do nothing
    h.domElement.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 });
    expect(h.controller.state.active).toBe(false);
  });

  it('routes pointers to the hand while it grabs, and keeps the camera still', () => {
    const target = new FakePointerTarget();
    const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
    const orbit = createCameraOrbit(camera);
    orbit.update();
    const calls: string[] = [];
    let grabbing = false;
    const controller = createInteractionController({
      domElement: target,
      camera,
      bodyMesh: new THREE.Mesh(new THREE.SphereGeometry(0.5)),
      contactReticle: createContactReticle(),
      orbit,
      getTool: () => 'hand',
      getPhysics: () => ({ radius: 0.25, force: 0.65 }),
      hand: {
        get grabbing(): boolean { return grabbing; },
        begin: () => { calls.push('begin'); grabbing = true; return true; },
        drag: () => { calls.push('drag'); },
        beginPair: () => { calls.push('beginPair'); },
        pair: (px) => { calls.push(`pair ${px}`); },
        squeeze: (step) => { calls.push(`squeeze ${step}`); },
        end: () => { calls.push('end'); grabbing = false; },
      },
    });
    const before = { ...orbit.state };
    target.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 300 });
    target.dispatch('pointermove', { pointerId: 1, clientX: 410, clientY: 300 });
    target.dispatch('wheel', { deltaY: -100 });
    target.dispatch('pointerdown', { pointerId: 2, clientX: 510, clientY: 300 });
    target.dispatch('pointermove', { pointerId: 2, clientX: 490, clientY: 300 });
    target.dispatch('pointerup', { pointerId: 1 });
    expect(calls).toEqual(['begin', 'drag', 'squeeze 0.04', 'beginPair', 'pair -20', 'end']);
    expect(orbit.state.radius).toBe(before.radius);
    expect(orbit.state.theta).toBe(before.theta);
    expect(controller.state.active).toBe(false);
  });
});
