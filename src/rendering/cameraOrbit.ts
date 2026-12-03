// Spherical orbit camera controller and settings serialization (index.html §4, §12, §18).
import * as THREE from 'three';
import { clamp } from '../core/math';
import type { CameraSettings } from '../state/studioState';

export const ORBIT_PHI_MIN = 0.18;
export const ORBIT_PHI_MAX = Math.PI - 0.18;
export const ORBIT_RADIUS_MIN = 0.85;
export const ORBIT_RADIUS_MAX = 5.2;

export interface OrbitState {
  theta: number;
  phi: number;
  radius: number;
  target: THREE.Vector3;
  defaultTheta: number;
  defaultPhi: number;
  defaultRadius: number;
  defaultTargetY: number;
}

export interface OrbitController {
  readonly state: OrbitState;
  update(): void;
  reset(): void;
  toSettings(): CameraSettings;
  applySettings(raw: unknown): void;
  setDefaultFraming(dist: number, targetY: number): void;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function createCameraOrbit(camera: THREE.PerspectiveCamera): OrbitController {
  const state: OrbitState = {
    theta: 0.0,
    phi: 1.50,
    radius: 2.35,
    target: new THREE.Vector3(0, 0.02, 0),
    defaultTheta: 0.0,
    defaultPhi: 1.50,
    defaultRadius: 2.35,
    defaultTargetY: 0.02,
  };

  function update(): void {
    state.phi = clamp(state.phi, ORBIT_PHI_MIN, ORBIT_PHI_MAX);
    state.radius = clamp(state.radius, ORBIT_RADIUS_MIN, ORBIT_RADIUS_MAX);
    const sinP = Math.sin(state.phi);
    camera.position.set(
      state.target.x + state.radius * sinP * Math.sin(state.theta),
      state.target.y + state.radius * Math.cos(state.phi),
      state.target.z + state.radius * sinP * Math.cos(state.theta),
    );
    camera.lookAt(state.target);
  }

  function reset(): void {
    state.theta = state.defaultTheta;
    state.phi = state.defaultPhi;
    state.radius = state.defaultRadius;
    state.target.set(0, state.defaultTargetY, 0);
    update();
  }

  function toSettings(): CameraSettings {
    return {
      theta: state.theta,
      phi: state.phi,
      radius: state.radius,
      target: [state.target.x, state.target.y, state.target.z],
    };
  }

  function applySettings(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const cam = raw as { theta?: unknown; phi?: unknown; radius?: unknown; target?: unknown };
    if (isFiniteNumber(cam.theta)) state.theta = cam.theta;
    if (isFiniteNumber(cam.phi)) state.phi = cam.phi;
    if (isFiniteNumber(cam.radius)) state.radius = cam.radius;
    if (
      Array.isArray(cam.target)
      && cam.target.length === 3
      && isFiniteNumber(cam.target[0])
      && isFiniteNumber(cam.target[1])
      && isFiniteNumber(cam.target[2])
    ) {
      state.target.set(cam.target[0], cam.target[1], cam.target[2]);
    }
    update();
  }

  function setDefaultFraming(dist: number, targetY: number): void {
    state.radius = dist;
    state.defaultRadius = dist;
    state.defaultTargetY = targetY;
    state.target.set(0, targetY, 0);
  }

  return {
    state,
    update,
    reset,
    toSettings,
    applySettings,
    setDefaultFraming,
  };
}
