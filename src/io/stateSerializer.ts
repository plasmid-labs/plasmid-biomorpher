// Settings serialization and validation ported from index.html (§12, L3449–L3530).
// Pure: side effects (UI sync, morphology rebuild, camera/texture application) belong to S7.
import { clamp } from '../core/math';
import {
  CLOTH_PARAM_RANGES,
  DEFAULT_PHYSICS_SOLVER_MODE,
  FABRIC_PRESETS,
  GARMENT_IDS,
  PART_IDS,
  PHYSICS_SOLVER_MODES,
  STUDIO_VERSION,
  cloneStudioState,
  createDefaultClothState,
  isDefaultClothState,
  resolvePhysicsSolverMode,
  type AnatomyState,
  type CameraSettings,
  type ClothState,
  type FabricPreset,
  type FluidState,
  type GarmentId,
  type PartId,
  type PhysicsSolverMode,
  type PhysicsState,
  type ReadonlyStudioState,
  type SkinOpticsState,
  type StudioState,
  type ViewMode,
} from '../state/studioState';

export interface SerializedTextureSettings {
  preset: string;
  texMix: number;
  baseHex: string;
}

export interface StudioSettings {
  app: 'BioMorph3D';
  version: string;
  part: PartId;
  viewMode: ViewMode;
  anatomy: AnatomyState;
  physics: PhysicsState;
  fluid: FluidState;
  skinOptics: SkinOpticsState;
  texture: SerializedTextureSettings;
  cloth?: ClothState;
  camera: CameraSettings;
}

export interface ParsedSettingsResult {
  state: StudioState;
  camera?: CameraSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const ANATOMY_KEY_SET: ReadonlySet<string> = new Set<keyof AnatomyState>([
  'gender',
  'chestVolume',
  'breastSpacing',
  'breastPtosis',
  'breastAsymmetry',
  'chestOffsetX',
  'breastShape',
  'pecShape',
  'muscle',
  'fat',
  'girth',
  'age',
]);

const PHYSICS_BASE_KEY_SET: ReadonlySet<string> = new Set<
  Exclude<keyof PhysicsState, 'solverMode'>
>(['stiffness', 'damping', 'poisson', 'gravity', 'radius', 'force']);

const FLUID_KEY_SET: ReadonlySet<string> = new Set<keyof FluidState>([
  'type',
  'wetness',
  'secretionRate',
  'viscosity',
  'beadScale',
  'adhesion',
]);

const SKIN_OPTICS_KEY_SET: ReadonlySet<string> = new Set<keyof SkinOpticsState>([
  'sssStrength',
  'poreDepth',
  'poreScale',
  'sebumSpec',
  'roughness',
  'vellusSheen',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function ownProp(record: Record<string, unknown>, key: string): unknown {
  return hasOwn(record, key) ? record[key] : undefined;
}

function assignAllowedOwnKeys<T extends object>(
  target: T,
  source: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): void {
  const targetRecord = target as Record<keyof T, unknown>;
  for (const key of Object.keys(source)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    if (!allowedKeys.has(key)) continue;
    if (!hasOwn(target, key) || !hasOwn(source, key)) continue;
    const value = source[key];
    if (value !== undefined) {
      targetRecord[key as keyof T] = value;
    }
  }
}

function isPartId(value: unknown): value is PartId {
  return typeof value === 'string' && (PART_IDS as readonly string[]).includes(value);
}

function isViewMode(value: unknown): value is ViewMode {
  return value === 'anatomical' || value === 'heatmap' || value === 'wireframe';
}

function isGarmentId(value: unknown): value is GarmentId {
  return typeof value === 'string' && (GARMENT_IDS as readonly string[]).includes(value);
}

function isFabricPreset(value: unknown): value is FabricPreset {
  return typeof value === 'string' && (FABRIC_PRESETS as readonly string[]).includes(value);
}

function isPhysicsSolverMode(value: unknown): value is PhysicsSolverMode {
  return typeof value === 'string' && (PHYSICS_SOLVER_MODES as readonly string[]).includes(value);
}

export function slugify(name?: string | null): string {
  return (
    String(name || 'biomorph')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 48) || 'biomorph'
  );
}

export function captureSettings(state: ReadonlyStudioState, camera: CameraSettings): StudioSettings {
  const { solverMode: rawSolverMode, ...basePhysics } = state.physics;
  const solverMode = resolvePhysicsSolverMode({ solverMode: rawSolverMode });
  const physics: PhysicsState =
    solverMode === 'nedo-volumetric' ? { ...basePhysics, solverMode } : { ...basePhysics };

  return {
    app: 'BioMorph3D',
    version: STUDIO_VERSION,
    part: state.part,
    viewMode: state.viewMode,
    anatomy: { ...state.anatomy },
    physics,
    fluid: { ...state.fluid },
    skinOptics: { ...state.skinOptics },
    texture: {
      preset: state.texture.preset,
      texMix: state.texture.texMix,
      baseHex: state.texture.baseHex,
    },
    ...(isDefaultClothState(state.cloth) ? {} : { cloth: { ...state.cloth } }),
    camera: {
      theta: camera.theta,
      phi: camera.phi,
      radius: camera.radius,
      target: [camera.target[0], camera.target[1], camera.target[2]],
    },
  };
}

export function serializeSettings(settings: StudioSettings): string {
  return JSON.stringify(settings, null, 2);
}

function parseCamera(
  rawCamera: unknown,
  currentCamera?: CameraSettings,
): CameraSettings | undefined {
  if (!isRecord(rawCamera)) return undefined;

  const rawTheta = ownProp(rawCamera, 'theta');
  const rawPhi = ownProp(rawCamera, 'phi');
  const rawRadius = ownProp(rawCamera, 'radius');
  const hasValidTheta = isFiniteNumber(rawTheta);
  const hasValidPhi = isFiniteNumber(rawPhi);
  const hasValidRadius = isFiniteNumber(rawRadius);
  const rawTarget = ownProp(rawCamera, 'target');
  const hasValidTarget =
    Array.isArray(rawTarget) &&
    rawTarget.length === 3 &&
    isFiniteNumber(rawTarget[0]) &&
    isFiniteNumber(rawTarget[1]) &&
    isFiniteNumber(rawTarget[2]);

  if (currentCamera) {
    return {
      theta: hasValidTheta ? (rawTheta as number) : currentCamera.theta,
      phi: hasValidPhi ? (rawPhi as number) : currentCamera.phi,
      radius: hasValidRadius ? (rawRadius as number) : currentCamera.radius,
      target: hasValidTarget
        ? [rawTarget[0] as number, rawTarget[1] as number, rawTarget[2] as number]
        : [currentCamera.target[0], currentCamera.target[1], currentCamera.target[2]],
    };
  }

  if (hasValidTheta && hasValidPhi && hasValidRadius && hasValidTarget) {
    return {
      theta: rawTheta as number,
      phi: rawPhi as number,
      radius: rawRadius as number,
      target: [rawTarget[0] as number, rawTarget[1] as number, rawTarget[2] as number],
    };
  }

  return undefined;
}

export function parseSettings(
  raw: unknown,
  current: ReadonlyStudioState,
  currentCamera?: CameraSettings,
): ParsedSettingsResult | null {
  if (!isRecord(raw)) return null;
  const wrapped = ownProp(raw, 'settings');
  const data = isRecord(wrapped) ? wrapped : raw;

  if (
    !ownProp(data, 'anatomy') &&
    !ownProp(data, 'fluid') &&
    !ownProp(data, 'physics') &&
    !ownProp(data, 'skinOptics') &&
    !ownProp(data, 'cloth')
  ) {
    return null;
  }

  const next = cloneStudioState(current);
  const isFullSnapshot =
    ownProp(data, 'app') === 'BioMorph3D' ||
    typeof ownProp(data, 'version') === 'string' ||
    ownProp(raw, 'app') === 'BioMorph3D' ||
    typeof ownProp(raw, 'version') === 'string';
  if (isFullSnapshot) {
    next.physics.solverMode = DEFAULT_PHYSICS_SOLVER_MODE;
    next.cloth = createDefaultClothState();
  }

  const rawPart = ownProp(data, 'part');
  if (isPartId(rawPart)) {
    next.part = rawPart;
  }

  const rawAnatomy = ownProp(data, 'anatomy');
  if (isRecord(rawAnatomy)) {
    assignAllowedOwnKeys(next.anatomy, rawAnatomy, ANATOMY_KEY_SET);
  }

  const rawPhysics = ownProp(data, 'physics');
  if (isRecord(rawPhysics)) {
    const prevSolverMode = resolvePhysicsSolverMode(next.physics);
    assignAllowedOwnKeys(next.physics, rawPhysics, PHYSICS_BASE_KEY_SET);
    const rawSolverMode = ownProp(rawPhysics, 'solverMode');
    next.physics.solverMode = isPhysicsSolverMode(rawSolverMode) ? rawSolverMode : prevSolverMode;
  }

  const rawFluid = ownProp(data, 'fluid');
  if (isRecord(rawFluid)) {
    assignAllowedOwnKeys(next.fluid, rawFluid, FLUID_KEY_SET);
  }

  const rawSkinOptics = ownProp(data, 'skinOptics');
  if (isRecord(rawSkinOptics)) {
    assignAllowedOwnKeys(next.skinOptics, rawSkinOptics, SKIN_OPTICS_KEY_SET);
  }

  const rawTexture = ownProp(data, 'texture');
  if (isRecord(rawTexture)) {
    const preset = ownProp(rawTexture, 'preset');
    const texMix = ownProp(rawTexture, 'texMix');
    const baseHex = ownProp(rawTexture, 'baseHex');
    if (typeof preset === 'string' && preset.length > 0) {
      next.texture.preset = preset;
    }
    if (typeof texMix === 'number') {
      next.texture.texMix = texMix;
    }
    if (typeof baseHex === 'string') {
      next.texture.baseHex = baseHex;
    }
  }

  const rawCloth = ownProp(data, 'cloth');
  if (isRecord(rawCloth)) {
    const garment = ownProp(rawCloth, 'garment');
    const fabric = ownProp(rawCloth, 'fabric');
    const fitScale = ownProp(rawCloth, 'fitScale');
    const stiffnessScale = ownProp(rawCloth, 'stiffnessScale');
    const friction = ownProp(rawCloth, 'friction');
    const wetAbsorption = ownProp(rawCloth, 'wetAbsorption');
    const iterations = ownProp(rawCloth, 'iterations');
    const showClothHeatmap = ownProp(rawCloth, 'showClothHeatmap');

    if (isGarmentId(garment)) {
      next.cloth.garment = garment;
    }
    if (isFabricPreset(fabric)) {
      next.cloth.fabric = fabric;
    }
    if (isFiniteNumber(fitScale)) {
      next.cloth.fitScale = clamp(
        fitScale,
        CLOTH_PARAM_RANGES.fitScale.min,
        CLOTH_PARAM_RANGES.fitScale.max,
      );
    }
    if (isFiniteNumber(stiffnessScale)) {
      next.cloth.stiffnessScale = clamp(
        stiffnessScale,
        CLOTH_PARAM_RANGES.stiffnessScale.min,
        CLOTH_PARAM_RANGES.stiffnessScale.max,
      );
    }
    if (isFiniteNumber(friction)) {
      next.cloth.friction = clamp(
        friction,
        CLOTH_PARAM_RANGES.friction.min,
        CLOTH_PARAM_RANGES.friction.max,
      );
    }
    if (isFiniteNumber(wetAbsorption)) {
      next.cloth.wetAbsorption = clamp(
        wetAbsorption,
        CLOTH_PARAM_RANGES.wetAbsorption.min,
        CLOTH_PARAM_RANGES.wetAbsorption.max,
      );
    }
    if (isFiniteNumber(iterations)) {
      next.cloth.iterations = Math.round(
        clamp(iterations, CLOTH_PARAM_RANGES.iterations.min, CLOTH_PARAM_RANGES.iterations.max),
      );
    }
    if (typeof showClothHeatmap === 'boolean') {
      next.cloth.showClothHeatmap = showClothHeatmap;
    }
  }

  const rawViewMode = ownProp(data, 'viewMode');
  if (isViewMode(rawViewMode)) {
    next.viewMode = rawViewMode;
  }

  next.anatomy.gender = clamp(Number(next.anatomy.gender) || 0, 0, 1);
  next.anatomy.age = clamp(Math.round(Number(next.anatomy.age) || 26), 18, 75);

  const camera = parseCamera(ownProp(data, 'camera'), currentCamera);
  return camera ? { state: next, camera } : { state: next };
}
