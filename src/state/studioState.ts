// Studio state: types, v3.7 defaults and a small typed store (index.html §1).
// Phase 2 S1: ported with identical field names and default values.
export const STUDIO_VERSION = 'v3.7' as const;
export const SNAPSHOT_STORAGE_KEY = 'biomorph_saved_snapshots_v3' as const;

export const PART_IDS = ['torso', 'arm', 'leg', 'head', 'glutes'] as const;
export type PartId = (typeof PART_IDS)[number];

export const TOOL_IDS = ['poke', 'grab', 'pressure', 'orbit'] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const VIEW_MODES = ['anatomical', 'heatmap', 'wireframe'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export const FLUID_TYPES = ['none', 'sweat', 'oil', 'serum'] as const;
export type FluidType = (typeof FLUID_TYPES)[number];

export const BREAST_SHAPES = ['teardrop', 'round', 'bell', 'eastwest'] as const;
export type BreastShape = (typeof BREAST_SHAPES)[number];

export const PEC_SHAPES = ['athletic', 'broad', 'sculpted', 'lean'] as const;
export type PecShape = (typeof PEC_SHAPES)[number];

export const GARMENT_IDS = [
  'none',
  'bralette',
  'camisole',
  'drape-sheet',
  'waistband',
  'compression-sleeve',
  'wrap-skirt',
  'veil-drape',
] as const;
export type GarmentId = (typeof GARMENT_IDS)[number];

export const FABRIC_PRESETS = ['silk', 'cotton-jersey', 'compression-lycra', 'heavy-linen'] as const;
export type FabricPreset = (typeof FABRIC_PRESETS)[number];

export const PHYSICS_SOLVER_MODES = ['spring-heuristic', 'nedo-volumetric'] as const;
export type PhysicsSolverMode = (typeof PHYSICS_SOLVER_MODES)[number];

export const CLOTH_ITERATION_CHOICES = [5, 10, 20, 30] as const;
export type ClothIterationChoice = (typeof CLOTH_ITERATION_CHOICES)[number];

export const DEFAULT_PHYSICS_SOLVER_MODE: PhysicsSolverMode = 'spring-heuristic';

export const CLOTH_PARAM_RANGES = {
  fitScale: { min: 0.86, max: 1.1 },
  stiffnessScale: { min: 0.25, max: 4.0 },
  friction: { min: 0.05, max: 1.2 },
  wetAbsorption: { min: 0.0, max: 1.0 },
  iterations: { min: 5, max: 30 },
} as const;

export interface AnatomyState {
  gender: number;
  chestVolume: number;
  breastSpacing: number;
  breastPtosis: number;
  breastAsymmetry: number;
  chestOffsetX: number;
  breastShape: BreastShape;
  pecShape: PecShape;
  muscle: number;
  fat: number;
  girth: number;
  age: number;
}

export interface PhysicsState {
  stiffness: number;
  damping: number;
  poisson: number;
  gravity: number;
  radius: number;
  force: number;
  solverMode?: PhysicsSolverMode;
}

export interface FluidState {
  type: FluidType;
  wetness: number;
  secretionRate: number;
  viscosity: number;
  beadScale: number;
  adhesion: number;
}

export interface SkinOpticsState {
  sssStrength: number;
  poreDepth: number;
  poreScale: number;
  sebumSpec: number;
  roughness: number;
  vellusSheen: number;
}

export interface TextureState {
  preset: string;
  texMix: number;
  baseHex: string;
  hasCustomDiffuse: boolean;
  customDiffuseUrl: string;
  customDiffuseLabel: string;
  hasCustomBump: boolean;
}

export interface ClothState {
  garment: GarmentId;
  fabric: FabricPreset;
  fitScale: number;
  stiffnessScale: number;
  friction: number;
  wetAbsorption: number;
  iterations: number;
  showClothHeatmap: boolean;
}

export interface StudioState {
  part: PartId;
  tool: ToolId;
  viewMode: ViewMode;
  audioEnabled: boolean;
  anatomy: AnatomyState;
  physics: PhysicsState;
  fluid: FluidState;
  skinOptics: SkinOpticsState;
  texture: TextureState;
  cloth: ClothState;
}

/** Orbit camera snapshot as serialized in settings JSON / `# BIOMORPH_META` (`captureSettings().camera`). */
export interface CameraSettings {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
}

export type StudioSectionKey =
  | 'anatomy'
  | 'physics'
  | 'fluid'
  | 'skinOptics'
  | 'texture'
  | 'cloth';
export type StudioScalarKey = Exclude<keyof StudioState, StudioSectionKey>;

export interface StudioChange {
  section: keyof StudioState;
  keys: string[];
}

export type StudioListener = (change: StudioChange) => void;

/** Read-only view of the state, one level deep: sections can only be changed through `set` / `patch`. */
export type ReadonlyStudioState = {
  readonly [K in keyof StudioState]: StudioState[K] extends object ? Readonly<StudioState[K]> : StudioState[K];
};

export interface StudioStore {
  get(): ReadonlyStudioState;
  set<K extends StudioScalarKey>(key: K, value: StudioState[K]): void;
  patch<S extends StudioSectionKey>(section: S, partial: Partial<StudioState[S]>): void;
  subscribe(listener: StudioListener): () => void;
}

export const DEFAULT_CLOTH_STATE: Readonly<ClothState> = Object.freeze({
  garment: 'none',
  fabric: 'cotton-jersey',
  fitScale: 1.0,
  stiffnessScale: 1.0,
  friction: 0.45,
  wetAbsorption: 0.65,
  iterations: 10,
  showClothHeatmap: false,
});

export function createDefaultClothState(): ClothState {
  return { ...DEFAULT_CLOTH_STATE };
}

export function isDefaultClothState(cloth: Readonly<ClothState>): boolean {
  return (
    cloth.garment === DEFAULT_CLOTH_STATE.garment &&
    cloth.fabric === DEFAULT_CLOTH_STATE.fabric &&
    cloth.fitScale === DEFAULT_CLOTH_STATE.fitScale &&
    cloth.stiffnessScale === DEFAULT_CLOTH_STATE.stiffnessScale &&
    cloth.friction === DEFAULT_CLOTH_STATE.friction &&
    cloth.wetAbsorption === DEFAULT_CLOTH_STATE.wetAbsorption &&
    cloth.iterations === DEFAULT_CLOTH_STATE.iterations &&
    cloth.showClothHeatmap === DEFAULT_CLOTH_STATE.showClothHeatmap
  );
}

export function resolvePhysicsSolverMode(
  physics: Pick<Readonly<PhysicsState>, 'solverMode'>,
): PhysicsSolverMode {
  return physics.solverMode === 'nedo-volumetric' ? 'nedo-volumetric' : DEFAULT_PHYSICS_SOLVER_MODE;
}

export function createDefaultState(): StudioState {
  return {
    part: 'torso',
    tool: 'poke',
    viewMode: 'anatomical',
    audioEnabled: true,
    anatomy: {
      gender: 0.5,
      chestVolume: 1.0,
      breastSpacing: 0.45,
      breastPtosis: 0.42,
      breastAsymmetry: 0.0,
      chestOffsetX: 0.0,
      breastShape: 'teardrop',
      pecShape: 'athletic',
      muscle: 0.42,
      fat: 0.32,
      girth: 1.0,
      age: 26,
    },
    physics: {
      stiffness: 28,
      damping: 0.24,
      poisson: 0.48,
      gravity: 1.0,
      radius: 0.25,
      force: 0.65,
      solverMode: DEFAULT_PHYSICS_SOLVER_MODE,
    },
    fluid: {
      type: 'none',
      wetness: 0.0,
      secretionRate: 0.0,
      viscosity: 0.28,
      beadScale: 1.0,
      adhesion: 0.36,
    },
    skinOptics: {
      sssStrength: 0.78,
      poreDepth: 0.55,
      poreScale: 1.0,
      sebumSpec: 0.72,
      roughness: 0.46,
      vellusSheen: 0.40,
    },
    texture: {
      preset: 'clean',
      texMix: 0.85,
      baseHex: '#e8b28e',
      hasCustomDiffuse: false,
      customDiffuseUrl: '',
      customDiffuseLabel: '',
      hasCustomBump: false,
    },
    cloth: createDefaultClothState(),
  };
}

export function cloneStudioState(source: ReadonlyStudioState): StudioState {
  const defaultCloth = createDefaultClothState();
  const c = source.cloth;
  return {
    part: source.part,
    tool: source.tool,
    viewMode: source.viewMode,
    audioEnabled: source.audioEnabled,
    anatomy: {
      gender: source.anatomy.gender,
      chestVolume: source.anatomy.chestVolume,
      breastSpacing: source.anatomy.breastSpacing,
      breastPtosis: source.anatomy.breastPtosis,
      breastAsymmetry: source.anatomy.breastAsymmetry,
      chestOffsetX: source.anatomy.chestOffsetX,
      breastShape: source.anatomy.breastShape,
      pecShape: source.anatomy.pecShape,
      muscle: source.anatomy.muscle,
      fat: source.anatomy.fat,
      girth: source.anatomy.girth,
      age: source.anatomy.age,
    },
    physics: {
      stiffness: source.physics.stiffness,
      damping: source.physics.damping,
      poisson: source.physics.poisson,
      gravity: source.physics.gravity,
      radius: source.physics.radius,
      force: source.physics.force,
      solverMode: resolvePhysicsSolverMode(source.physics),
    },
    fluid: {
      type: source.fluid.type,
      wetness: source.fluid.wetness,
      secretionRate: source.fluid.secretionRate,
      viscosity: source.fluid.viscosity,
      beadScale: source.fluid.beadScale,
      adhesion: source.fluid.adhesion,
    },
    skinOptics: {
      sssStrength: source.skinOptics.sssStrength,
      poreDepth: source.skinOptics.poreDepth,
      poreScale: source.skinOptics.poreScale,
      sebumSpec: source.skinOptics.sebumSpec,
      roughness: source.skinOptics.roughness,
      vellusSheen: source.skinOptics.vellusSheen,
    },
    texture: {
      preset: source.texture.preset,
      texMix: source.texture.texMix,
      baseHex: source.texture.baseHex,
      hasCustomDiffuse: source.texture.hasCustomDiffuse,
      customDiffuseUrl: source.texture.customDiffuseUrl,
      customDiffuseLabel: source.texture.customDiffuseLabel,
      hasCustomBump: source.texture.hasCustomBump,
    },
    cloth: c
      ? {
          garment: c.garment ?? defaultCloth.garment,
          fabric: c.fabric ?? defaultCloth.fabric,
          fitScale: c.fitScale ?? defaultCloth.fitScale,
          stiffnessScale: c.stiffnessScale ?? defaultCloth.stiffnessScale,
          friction: c.friction ?? defaultCloth.friction,
          wetAbsorption: c.wetAbsorption ?? defaultCloth.wetAbsorption,
          iterations: c.iterations ?? defaultCloth.iterations,
          showClothHeatmap: c.showClothHeatmap ?? defaultCloth.showClothHeatmap,
        }
      : defaultCloth,
  };
}

const UNSAFE_PATCH_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function applySectionPatch<T extends object>(target: T, partial: Partial<T>): string[] {
  const changedKeys: string[] = [];
  if (!partial || typeof partial !== 'object') return changedKeys;
  const targetRecord = target as Record<keyof T, unknown>;
  const partialRecord = partial as Record<string, unknown>;
  for (const key of Object.keys(partial)) {
    if (UNSAFE_PATCH_KEYS.has(key)) continue;
    if (!hasOwn(target, key) || !hasOwn(partial, key)) continue;
    const nextValue = partialRecord[key];
    if (nextValue === undefined) continue;
    const typedKey = key as keyof T;
    if (!Object.is(targetRecord[typedKey], nextValue)) {
      targetRecord[typedKey] = nextValue;
      changedKeys.push(key);
    }
  }
  return changedKeys;
}

export function createStudioStore(initial?: StudioState): StudioStore {
  const state = initial ? cloneStudioState(initial) : createDefaultState();
  const listeners = new Set<StudioListener>();

  function notify(change: StudioChange): void {
    for (const listener of [...listeners]) {
      listener(change);
    }
  }

  return {
    get(): ReadonlyStudioState {
      return state;
    },

    set<K extends StudioScalarKey>(key: K, value: StudioState[K]): void {
      if (Object.is(state[key], value)) return;
      state[key] = value;
      notify({ section: key, keys: [key] });
    },

    patch<S extends StudioSectionKey>(section: S, partial: Partial<StudioState[S]>): void {
      const changedKeys = applySectionPatch(state[section], partial);
      if (changedKeys.length > 0) {
        notify({ section, keys: changedKeys });
      }
    },

    subscribe(listener: StudioListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
