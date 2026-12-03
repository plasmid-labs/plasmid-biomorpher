// Opt-in ?debug hook for automated Playwright smoke and invariant checks.
import type * as THREE from 'three';
import type { ReadonlyStudioState } from './state/studioState';
import type { OrbitState } from './rendering/cameraOrbit';

export interface BiomorphDebugHook {
  state: ReadonlyStudioState;
  renderer: THREE.WebGLRenderer;
  skinMaterial: THREE.MeshPhysicalMaterial;
  orbitState: OrbitState;
  readonly skinShaderFallback: boolean;
}

export function attachDebugHook(hook: BiomorphDebugHook): void {
  if (typeof window === 'undefined') return;
  if (!new URLSearchParams(window.location.search).has('debug')) return;
  (window as unknown as { __biomorph?: BiomorphDebugHook }).__biomorph = hook;
}
