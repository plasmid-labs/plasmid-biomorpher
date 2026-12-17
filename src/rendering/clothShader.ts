// Dedicated Three.js r128 Fabric PBR Shader (analytical weave/knit bump, Charlie microfiber sheen,
// wet translucency, sRGB->linear vertex colors, safe fallback, and 3D pull-tether line).
// Never declares or mutates skinMaterial; keeps MeshPhysicalMaterial.sheen unused cleanly (AGENTS.md §6.1).
import * as THREE from 'three';
import { FABRIC_PHYSICAL_PARAMS, type ClothBuffers } from '../cloth/clothBuffers';
import { lerp } from '../core/math';
import clothColorFragment from '../shaders/clothColorFragment.glsl?raw';
import clothCommon from '../shaders/clothCommon.glsl?raw';
import clothLightsFragment from '../shaders/clothLightsFragment.glsl?raw';
import clothNormalWeave from '../shaders/clothNormalWeave.glsl?raw';
import clothVertexBeginNormal from '../shaders/clothVertexBeginNormal.glsl?raw';
import clothVertexCommon from '../shaders/clothVertexCommon.glsl?raw';
import type { ViewMode } from '../state/studioState';

export const CLOTH_SHADER_CACHE_KEY = 'biomorph-cloth-weave-v3-8' as const;
export const SAFE_CLOTH_CACHE_KEY = 'biomorph-cloth-safe-v1' as const;

export interface ClothUniforms {
  uWeaveScale: THREE.IUniform<number>;
  uWeaveType: THREE.IUniform<number>;
  uCharlieSheen: THREE.IUniform<number>;
  uWetTranslucency: THREE.IUniform<number>;
  uMeanWetness: THREE.IUniform<number>;
  uClothRoughness: THREE.IUniform<number>;
  uClothViewMode: THREE.IUniform<number>;
}

export interface ClothShaderController {
  readonly material: THREE.MeshPhysicalMaterial;
  readonly uniforms: ClothUniforms;
  syncFromCloth(
    cloth: Pick<ClothBuffers, 'fabric'>,
    meanWetness: number,
    viewMode: ViewMode,
    showHeatmap: boolean,
  ): void;
  checkPrograms(renderer: THREE.WebGLRenderer): boolean;
  restoreSafeCloth(reason?: string): void;
  isFallback(): boolean;
}

interface ClothProgramDiagnostics {
  runnable?: boolean;
  fragmentShader?: { log?: string };
}

interface ClothProgramWithDiagnostics {
  diagnostics?: ClothProgramDiagnostics;
}

interface ClothMaterialWithExt extends THREE.MeshPhysicalMaterial {
  extensions?: { derivatives?: boolean };
}

export function createClothShader(options?: {
  readonly onFallback?: (reason?: string) => void;
}): ClothShaderController {
  const silk = FABRIC_PHYSICAL_PARAMS.silk;
  const uniforms: ClothUniforms = {
    uWeaveScale: { value: silk.weaveScale },
    uWeaveType: { value: silk.weaveType === 'plain' ? 0 : 1 },
    uCharlieSheen: { value: silk.sheen },
    uWetTranslucency: { value: silk.translucency },
    uMeanWetness: { value: 0 },
    uClothRoughness: { value: silk.baseRoughness },
    uClothViewMode: { value: 0 },
  };

  // Dedicated clothMaterial (never skinMaterial; never set scalar .sheen in Three.js r128)
  const clothMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: silk.baseRoughness,
    metalness: 0.0,
    clearcoat: 0.0,
    reflectivity: 0.28,
    envMapIntensity: 0.34,
    wireframe: false,
  });
  (clothMaterial as ClothMaterialWithExt).extensions = { derivatives: true };

  clothMaterial.onBeforeCompile = (shader: THREE.Shader): void => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', clothVertexCommon)
      .replace('#include <beginnormal_vertex>', clothVertexBeginNormal);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', clothCommon)
      .replace('#include <color_fragment>', clothColorFragment)
      .replace('#include <normal_fragment_maps>', clothNormalWeave)
      .replace('#include <lights_fragment_end>', clothLightsFragment);
  };
  clothMaterial.customProgramCacheKey = (): string => CLOTH_SHADER_CACHE_KEY;

  let fallback = false;
  let checkedProgramCount = 0;

  function syncFromCloth(
    cloth: Pick<ClothBuffers, 'fabric'>,
    meanWetness: number,
    viewMode: ViewMode,
    showHeatmap: boolean,
  ): void {
    const f = FABRIC_PHYSICAL_PARAMS[cloth.fabric];
    uniforms.uWeaveScale.value = f.weaveScale;
    uniforms.uWeaveType.value = f.weaveType === 'plain' ? 0 : 1;
    uniforms.uCharlieSheen.value = f.sheen;
    uniforms.uWetTranslucency.value = f.translucency;
    uniforms.uMeanWetness.value = meanWetness;
    uniforms.uClothRoughness.value = f.baseRoughness;
    uniforms.uClothViewMode.value = viewMode !== 'anatomical' || showHeatmap ? 1 : 0;

    clothMaterial.wireframe = viewMode === 'wireframe';
    clothMaterial.roughness = lerp(f.baseRoughness, 0.22, meanWetness);
    clothMaterial.clearcoat = meanWetness * 0.25;
  }

  function restoreSafeCloth(reason?: string): void {
    if (fallback) return;
    fallback = true;
    clothMaterial.onBeforeCompile = (): void => {};
    clothMaterial.customProgramCacheKey = (): string => SAFE_CLOTH_CACHE_KEY;
    clothMaterial.needsUpdate = true;
    options?.onFallback?.(reason);
  }

  function checkPrograms(renderer: THREE.WebGLRenderer): boolean {
    if (fallback) return false;
    const programs = (renderer.info?.programs ?? []) as unknown as ReadonlyArray<
      ClothProgramWithDiagnostics & { cacheKey?: string }
    >;
    if (programs.length === checkedProgramCount) return false;
    checkedProgramCount = programs.length;
    for (let i = 0; i < programs.length; i++) {
      const p = programs[i];
      if (!p || !String(p.cacheKey ?? '').includes(CLOTH_SHADER_CACHE_KEY)) continue;
      if (p.diagnostics && p.diagnostics.runnable === false) {
        restoreSafeCloth(p.diagnostics.fragmentShader?.log || 'cloth shader link failure');
        return true;
      }
    }
    return false;
  }

  return {
    material: clothMaterial,
    uniforms,
    syncFromCloth,
    checkPrograms,
    restoreSafeCloth,
    isFallback: () => fallback,
  };
}

/** Creates the scene mesh backing active `ClothBuffers`. */
export function createClothMesh(material: THREE.MeshPhysicalMaterial): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'biomorph-cloth-garment';
  mesh.visible = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** Synchronizes `ClothBuffers` typed arrays into Three.js geometry attributes cleanly without leaking GPU allocations. */
export function syncClothMeshGeometry(mesh: THREE.Mesh, cloth: ClothBuffers | null): void {
  if (!cloth) {
    mesh.visible = false;
    return;
  }
  mesh.visible = true;
  const geo = mesh.geometry;
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const needRebuild = !posAttr || posAttr.count !== cloth.vertexCount;

  if (needRebuild) {
    geo.setAttribute('position', new THREE.BufferAttribute(cloth.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(cloth.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(cloth.uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(cloth.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(cloth.indices, 1));
    geo.computeBoundingSphere();
    return;
  }

  const nrmAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const colAttr = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (posAttr.array !== cloth.positions) {
    geo.setAttribute('position', new THREE.BufferAttribute(cloth.positions, 3));
  } else {
    posAttr.needsUpdate = true;
  }
  if (!nrmAttr || nrmAttr.array !== cloth.normals) {
    geo.setAttribute('normal', new THREE.BufferAttribute(cloth.normals, 3));
  } else {
    nrmAttr.needsUpdate = true;
  }
  if (!colAttr || colAttr.array !== cloth.colors) {
    geo.setAttribute('color', new THREE.BufferAttribute(cloth.colors, 3));
  } else {
    colAttr.needsUpdate = true;
  }
}

export interface PullTetherController {
  readonly line: THREE.Line;
  update(active: boolean, from: THREE.Vector3, to: THREE.Vector3): void;
}

/** Creates a 3D pull-tether guide line visible when dragging a garment point interactively. */
export function createPullTetherLine(): PullTetherController {
  const positions = new Float32Array(6);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.85,
  });
  const line = new THREE.Line(geo, mat);
  line.visible = false;
  line.frustumCulled = false;

  return {
    line,
    update(active: boolean, from: THREE.Vector3, to: THREE.Vector3): void {
      if (!active || from.distanceToSquared(to) < 1e-6) {
        line.visible = false;
        return;
      }
      positions[0] = from.x;
      positions[1] = from.y;
      positions[2] = from.z;
      positions[3] = to.x;
      positions[4] = to.y;
      positions[5] = to.z;
      const attr = geo.getAttribute('position') as THREE.BufferAttribute;
      attr.needsUpdate = true;
      line.visible = true;
    },
  };
}
