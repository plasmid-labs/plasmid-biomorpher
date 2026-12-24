// Studio state: types, v3.7 defaults and a small typed store (index.html §1).
// Phase 2 S1: ported with identical field names and default values.
export const STUDIO_VERSION = 'v3.7' as const;
export const SNAPSHOT_STORAGE_KEY = 'biomorph_saved_snapshots_v3' as const;

export const PART_IDS = ['torso', 'arm', 'leg', 'head', 'glutes'] as const;
export type PartId = (typeof PART_IDS)[number];

export const TOOL_IDS = ['poke', 'grab', 'hand', 'pressure', 'orbit'] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const VIEW_MODES = ['anatomical', 'heatmap', 'wireframe'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export const FLUID_TYPES = ['none', 'sweat', 'oil', 'serum'] as const;
export type FluidType = (typeof FLUID_TYPES)[number];

export const BREAST_SHAPES = ['teardrop', 'round', 'bell', 'eastwest'] as const;
export type BreastShape = (typeof BREAST_SHAPES)[number];

export const PEC_SHAPES = ['athletic', 'broad', 'sculpted', 'lean'] as const;
export type PecShape = (typeof PEC_SHAPES)[number];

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
}

/** Orbit camera snapshot as serialized in settings JSON / `# BIOMORPH_META` (`captureSettings().camera`). */
export interface CameraSettings {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
}

export type StudioSectionKey = 'anatomy' | 'physics' | 'fluid' | 'skinOptics' | 'texture';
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
  };
}

function cloneState(source: StudioState): StudioState {
  return {
    part: source.part,
    tool: source.tool,
    viewMode: source.viewMode,
    audioEnabled: source.audioEnabled,
    anatomy: { ...source.anatomy },
    physics: { ...source.physics },
    fluid: { ...source.fluid },
    skinOptics: { ...source.skinOptics },
    texture: { ...source.texture },
  };
}

function applySectionPatch<T extends object>(target: T, partial: Partial<T>): string[] {
  const changedKeys: string[] = [];
  const targetRecord = target as Record<keyof T, unknown>;
  const partialRecord = partial as Record<keyof T, unknown>;
  for (const key of Object.keys(partial) as Array<keyof T>) {
    const nextValue = partialRecord[key];
    if (nextValue === undefined) continue;
    if (!Object.is(targetRecord[key], nextValue)) {
      targetRecord[key] = nextValue;
      changedKeys.push(String(key));
    }
  }
  return changedKeys;
}

export function createStudioStore(initial?: StudioState): StudioStore {
  const state = initial ? cloneState(initial) : createDefaultState();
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
