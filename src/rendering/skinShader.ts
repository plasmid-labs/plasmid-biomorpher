// Multilayer GPU Gems 3 skin shader, uniforms, decoupled fluid appearance, and announced fallback (index.html §5, §19-20).
import * as THREE from 'three';
import { lerp } from '../core/math';
import {
  createDefaultState,
  type FluidType,
  type SkinOpticsState,
  type ViewMode,
} from '../state/studioState';
import skinVertexCommon from '../shaders/skinVertexCommon.glsl?raw';
import skinVertexBeginNormal from '../shaders/skinVertexBeginNormal.glsl?raw';
import skinCommon from '../shaders/skinCommon.glsl?raw';
import skinMapFragment from '../shaders/skinMapFragment.glsl?raw';
import skinColorFragment from '../shaders/skinColorFragment.glsl?raw';
import skinNormalBump from '../shaders/skinNormalBump.glsl?raw';
import skinMultipoleSSS from '../shaders/skinMultipoleSSS.glsl?raw';

export const SKIN_SHADER_CACHE_KEY = 'biomorph-multilayer-skin-v3-7-fluid-film-sss' as const;
export const SAFE_SKIN_CACHE_KEY = 'biomorph-skin-safe-v1' as const;

export interface FluidAppearanceValues {
  fluidType: FluidType;
  wetness: number;
  baseRoughness: number;
  trailTexture?: THREE.Texture;
}

export interface SkinUniforms {
  uSssStrength: THREE.IUniform<number>;
  uPoreDepth: THREE.IUniform<number>;
  uPoreScale: THREE.IUniform<number>;
  uSebumSpec: THREE.IUniform<number>;
  uSkinRoughness: THREE.IUniform<number>;
  uVellusSheen: THREE.IUniform<number>;
  uWetness: THREE.IUniform<number>;
  uFluidType: THREE.IUniform<number>;
  uFluidTrailMap: THREE.IUniform<THREE.Texture>;
  uSkinViewMode: THREE.IUniform<number>;
  uTexMix: THREE.IUniform<number>;
  uHasCustomTex: THREE.IUniform<number>;
}

export interface CreateSkinShaderOptions {
  initialMaps: {
    albedo: THREE.Texture;
    bump: THREE.Texture;
  };
  trailTexture: THREE.Texture;
  initialOptics?: Readonly<SkinOpticsState>;
  initialFluid?: {
    type: FluidType;
    wetness: number;
  };
  initialTexMix?: number;
  initialHasCustomTex?: boolean;
  initialViewMode?: ViewMode;
  onFallback?: (reason?: string) => void;
}

export interface SkinShaderController {
  readonly material: THREE.MeshPhysicalMaterial;
  readonly uniforms: SkinUniforms;
  syncOptics(optics: Readonly<SkinOpticsState>, texMix: number): void;
  applyFluidAppearance(values: FluidAppearanceValues): void;
  applyTextureMaps(
    maps: { albedo?: THREE.Texture; bump?: THREE.Texture },
    bumpScale?: number,
    hasCustomDiffuse?: boolean,
  ): void;
  setViewMode(mode: ViewMode): void;
  checkPrograms(renderer: THREE.WebGLRenderer): boolean;
  restoreSafeSkin(reason?: string): void;
  isFallback(): boolean;
}

interface ProgramDiagnostics {
  runnable?: boolean;
  fragmentShader?: {
    log?: string;
  };
}

interface ProgramWithDiagnostics {
  diagnostics?: ProgramDiagnostics;
}

interface MaterialWithExtensions extends THREE.MeshPhysicalMaterial {
  extensions?: {
    derivatives?: boolean;
  };
}

export function fluidTypeToIndex(fluidType: FluidType): number {
  if (fluidType === 'sweat') return 1;
  if (fluidType === 'oil') return 2;
  if (fluidType === 'serum') return 3;
  return 0;
}

export function createSkinShader(options: CreateSkinShaderOptions): SkinShaderController {
  const defaults = createDefaultState();
  const initialOptics = options.initialOptics ?? defaults.skinOptics;
  const initialFluid = options.initialFluid ?? {
    type: defaults.fluid.type,
    wetness: defaults.fluid.wetness,
  };
  const initialTexMix = options.initialTexMix ?? defaults.texture.texMix;
  const initialHasCustomTex = options.initialHasCustomTex ?? defaults.texture.hasCustomDiffuse;
  const initialViewMode = options.initialViewMode ?? defaults.viewMode;

  const uniforms: SkinUniforms = {
    uSssStrength: { value: initialOptics.sssStrength },
    uPoreDepth: { value: initialOptics.poreDepth },
    uPoreScale: { value: initialOptics.poreScale },
    uSebumSpec: { value: initialOptics.sebumSpec },
    uSkinRoughness: { value: initialOptics.roughness },
    uVellusSheen: { value: initialOptics.vellusSheen },
    uWetness: { value: initialFluid.wetness },
    uFluidType: { value: fluidTypeToIndex(initialFluid.type) },
    uFluidTrailMap: { value: options.trailTexture },
    uSkinViewMode: { value: initialViewMode === 'anatomical' ? 0 : 1 },
    uTexMix: { value: initialTexMix },
    uHasCustomTex: { value: initialHasCustomTex ? 1 : 0 },
  };

  // Single skinMaterial declaration (AGENTS.md §6.4). Dry skin keeps clearcoat = 0.0 (AGENTS.md §6.2).
  const skinMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: options.initialMaps.albedo,
    bumpMap: options.initialMaps.bump,
    bumpScale: 0.0018,
    roughness: initialOptics.roughness,
    metalness: 0.0,
    clearcoat: 0.0,
    clearcoatRoughness: 0.36,
    reflectivity: 0.42,
    envMapIntensity: 0.38,
    wireframe: initialViewMode === 'wireframe',
  });
  (skinMaterial as MaterialWithExtensions).extensions = { derivatives: true };

  if (options.initialFluid) {
    applyFluidAppearance({
      fluidType: initialFluid.type,
      wetness: initialFluid.wetness,
      baseRoughness: initialOptics.roughness,
    });
  }

  skinMaterial.onBeforeCompile = (shader: THREE.Shader): void => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', skinVertexCommon)
      .replace('#include <beginnormal_vertex>', skinVertexBeginNormal);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', skinCommon)
      .replace('#include <map_fragment>', skinMapFragment)
      .replace('#include <color_fragment>', skinColorFragment)
      .replace('#include <normal_fragment_maps>', skinNormalBump)
      .replace('#include <lights_fragment_end>', skinMultipoleSSS);
  };

  skinMaterial.customProgramCacheKey = (): string => SKIN_SHADER_CACHE_KEY;

  let fallback = false;
  let checkedProgramCount = 0;

  function syncOptics(optics: Readonly<SkinOpticsState>, texMix: number): void {
    uniforms.uSssStrength.value = optics.sssStrength;
    uniforms.uPoreDepth.value = optics.poreDepth;
    uniforms.uPoreScale.value = optics.poreScale;
    uniforms.uSebumSpec.value = optics.sebumSpec;
    uniforms.uSkinRoughness.value = optics.roughness;
    uniforms.uVellusSheen.value = optics.vellusSheen;
    uniforms.uTexMix.value = texMix;
  }

  function applyFluidAppearance(values: FluidAppearanceValues): void {
    uniforms.uFluidType.value = fluidTypeToIndex(values.fluidType);
    uniforms.uWetness.value = values.wetness;
    if (values.trailTexture !== undefined) {
      uniforms.uFluidTrailMap.value = values.trailTexture;
    }

    skinMaterial.roughness = lerp(values.baseRoughness, 0.11, values.wetness);
    skinMaterial.clearcoat = values.wetness * 0.90;
    skinMaterial.clearcoatRoughness = lerp(0.36, 0.05, values.wetness);
  }

  function applyTextureMaps(
    maps: { albedo?: THREE.Texture; bump?: THREE.Texture },
    bumpScale?: number,
    hasCustomDiffuse?: boolean,
  ): void {
    if (maps.albedo !== undefined) skinMaterial.map = maps.albedo;
    if (maps.bump !== undefined) skinMaterial.bumpMap = maps.bump;
    if (bumpScale !== undefined) skinMaterial.bumpScale = bumpScale;
    if (hasCustomDiffuse !== undefined) {
      uniforms.uHasCustomTex.value = hasCustomDiffuse ? 1 : 0;
    }
    skinMaterial.needsUpdate = true;
  }

  function setViewMode(mode: ViewMode): void {
    skinMaterial.wireframe = mode === 'wireframe';
    uniforms.uSkinViewMode.value = mode === 'anatomical' ? 0 : 1;
  }

  function restoreSafeSkin(reason?: string): void {
    if (fallback) return;
    fallback = true;
    skinMaterial.onBeforeCompile = (): void => {};
    skinMaterial.customProgramCacheKey = (): string => SAFE_SKIN_CACHE_KEY;
    skinMaterial.bumpScale = 0.016;
    skinMaterial.roughness = Math.max(skinMaterial.roughness, 0.5);
    skinMaterial.needsUpdate = true;
    console.warn('BioMorph: multilayer skin shader unavailable, using standard skin.', reason || '');
    options.onFallback?.(reason);
  }

  function checkPrograms(renderer: THREE.WebGLRenderer): boolean {
    const programs = (renderer.info.programs ?? []) as unknown as ProgramWithDiagnostics[];
    if (programs.length === checkedProgramCount) return fallback;
    checkedProgramCount = programs.length;
    const failed = programs.find((p) => p.diagnostics && p.diagnostics.runnable === false);
    if (failed) {
      restoreSafeSkin(failed.diagnostics?.fragmentShader?.log);
    }
    return fallback;
  }

  return {
    material: skinMaterial,
    uniforms,
    syncOptics,
    applyFluidAppearance,
    applyTextureMaps,
    setViewMode,
    checkPrograms,
    restoreSafeSkin,
    isFallback: () => fallback,
  };
}
