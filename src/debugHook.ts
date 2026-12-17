// Opt-in ?debug hook for automated Playwright smoke and invariant checks (index.html L4306–4314).
import * as THREE from 'three';
import type { ClothEngine } from './cloth/clothEngine';
import type { DropletState } from './fluids/hydrodynamics';
import type { StudioSettings } from './io/stateSerializer';
import type { VolumetricNedoBodySolver } from './physics/volumetricNedoBody';
import type { OrbitState } from './rendering/cameraOrbit';
import type { ReadonlyStudioState } from './state/studioState';
import type { ExportCheckboxOptions } from './ui/snapshotsShelf';

export interface BiomorphDebugHook {
  state: ReadonlyStudioState;
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  restPos: Float32Array;
  SEG_U: number;
  SEG_V: number;
  rebuildMorphology(preserveMotion: boolean): void;
  stepSoftBodyPhysics(dt: number): void;
  applyBiomechPulse(): void;
  settleSoftTissue(): void;
  velocities: Float32Array;
  updateBioFluids(dt: number): void;
  updateFluidAppearance(): void;
  sampleSurfaceContinuous(
    u: number,
    v: number,
    outPos: THREE.Vector3,
    outNorm: THREE.Vector3,
    outTu?: THREE.Vector3,
    outTv?: THREE.Vector3,
  ): void;
  droplets: DropletState[];
  MAX_DROPLETS: number;
  fluidTrailCanvas: HTMLCanvasElement;
  captureSettings(): StudioSettings;
  applySettings(raw: unknown): boolean;
  buildOBJ(opts: ExportCheckboxOptions): string;
  buildMTL(): string;
  orbitState: OrbitState;
  renderer: THREE.WebGLRenderer;
  skinMaterial: THREE.MeshPhysicalMaterial;
  readonly skinShaderFallback: boolean;
  clothEngine?: ClothEngine;
  clothMaterial?: THREE.MeshPhysicalMaterial;
  clothMesh?: THREE.Mesh;
  volumetricBody?: VolumetricNedoBodySolver;
  stepCloth?(dt: number): void;
}

export function attachDebugHook(hook: BiomorphDebugHook): void {
  if (typeof window === 'undefined') return;
  if (!new URLSearchParams(window.location.search).has('debug')) return;
  (window as unknown as { THREE?: typeof THREE }).THREE = THREE;
  (window as unknown as { __biomorph?: BiomorphDebugHook }).__biomorph = hook;
}
