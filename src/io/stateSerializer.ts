// Settings serialization and validation ported from index.html (§12, L3449–L3530).
// Pure: side effects (UI sync, morphology rebuild, camera/texture application) belong to S7.
import { clamp } from '../core/math';
import {
  PART_IDS,
  STUDIO_VERSION,
  type AnatomyState,
  type CameraSettings,
  type FluidState,
  type PartId,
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
  camera: CameraSettings;
}

export interface ParsedSettingsResult {
  state: StudioState;
  camera?: CameraSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPartId(value: unknown): value is PartId {
  return typeof value === 'string' && (PART_IDS as readonly string[]).includes(value);
}

function isViewMode(value: unknown): value is ViewMode {
  return value === 'anatomical' || value === 'heatmap' || value === 'wireframe';
}

function cloneStudioState(source: ReadonlyStudioState): StudioState {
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
  return {
    app: 'BioMorph3D',
    version: STUDIO_VERSION,
    part: state.part,
    viewMode: state.viewMode,
    anatomy: { ...state.anatomy },
    physics: { ...state.physics },
    fluid: { ...state.fluid },
    skinOptics: { ...state.skinOptics },
    texture: {
      preset: state.texture.preset,
      texMix: state.texture.texMix,
      baseHex: state.texture.baseHex,
    },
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
  if (!isRecord(rawCamera) || Array.isArray(rawCamera)) return undefined;

  const hasValidTheta = isFiniteNumber(rawCamera['theta']);
  const hasValidPhi = isFiniteNumber(rawCamera['phi']);
  const hasValidRadius = isFiniteNumber(rawCamera['radius']);
  const rawTarget = rawCamera['target'];
  const hasValidTarget =
    Array.isArray(rawTarget) && rawTarget.length === 3 && rawTarget.every(isFiniteNumber);

  if (currentCamera) {
    return {
      theta: hasValidTheta ? (rawCamera['theta'] as number) : currentCamera.theta,
      phi: hasValidPhi ? (rawCamera['phi'] as number) : currentCamera.phi,
      radius: hasValidRadius ? (rawCamera['radius'] as number) : currentCamera.radius,
      target: hasValidTarget
        ? [rawTarget[0] as number, rawTarget[1] as number, rawTarget[2] as number]
        : [currentCamera.target[0], currentCamera.target[1], currentCamera.target[2]],
    };
  }

  if (hasValidTheta && hasValidPhi && hasValidRadius && hasValidTarget) {
    return {
      theta: rawCamera['theta'] as number,
      phi: rawCamera['phi'] as number,
      radius: rawCamera['radius'] as number,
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
  const wrapped = raw['settings'];
  const data = isRecord(wrapped) ? wrapped : raw;

  if (!data['anatomy'] && !data['fluid'] && !data['physics'] && !data['skinOptics']) {
    return null;
  }

  const next = cloneStudioState(current);

  if (isPartId(data['part'])) {
    next.part = data['part'];
  }
  if (isRecord(data['anatomy'])) {
    Object.assign(next.anatomy, data['anatomy']);
  }
  if (isRecord(data['physics'])) {
    Object.assign(next.physics, data['physics']);
  }
  if (isRecord(data['fluid'])) {
    Object.assign(next.fluid, data['fluid']);
  }
  if (isRecord(data['skinOptics'])) {
    Object.assign(next.skinOptics, data['skinOptics']);
  }
  if (isRecord(data['texture'])) {
    const tex = data['texture'];
    if (typeof tex['preset'] === 'string' && tex['preset'].length > 0) {
      next.texture.preset = tex['preset'];
    }
    if (typeof tex['texMix'] === 'number') {
      next.texture.texMix = tex['texMix'];
    }
    if (typeof tex['baseHex'] === 'string') {
      next.texture.baseHex = tex['baseHex'];
    }
  }
  if (isViewMode(data['viewMode'])) {
    next.viewMode = data['viewMode'];
  }

  next.anatomy.gender = clamp(Number(next.anatomy.gender) || 0, 0, 1);
  next.anatomy.age = clamp(Math.round(Number(next.anatomy.age) || 26), 18, 75);

  const camera = parseCamera(data['camera'], currentCamera);
  return camera ? { state: next, camera } : { state: next };
}
