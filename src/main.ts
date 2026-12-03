// Minimal /next/ entry harness for Phase 2 S6 rendering verification (S7 will wire full UI & anatomy).
import * as THREE from 'three';
import {
  SEG_U,
  SEG_V,
  VERT_COUNT,
  createMeshBuffers,
  type MeshBuffers,
} from './anatomy/meshBuffers';
import { createStudioStore } from './state/studioState';
import { createScene } from './rendering/sceneSetup';
import { createCameraOrbit } from './rendering/cameraOrbit';
import { frameAnatomy, resizeViewport } from './rendering/framing';
import { createProceduralMapStore } from './rendering/proceduralMaps';
import { createSkinShader } from './rendering/skinShader';
import { attachDebugHook } from './debugHook';

function createFluidTrailTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

function stitchSeamColumns(nArr: ArrayLike<number> & { [index: number]: number }): void {
  for (let j = 0; j <= SEG_U; j++) {
    const i0 = j * (SEG_V + 1) * 3;
    const i1 = (j * (SEG_V + 1) + SEG_V) * 3;
    let nx = (nArr[i0] ?? 0) + (nArr[i1] ?? 0);
    let ny = (nArr[i0 + 1] ?? 0) + (nArr[i1 + 1] ?? 0);
    let nz = (nArr[i0 + 2] ?? 0) + (nArr[i1 + 2] ?? 0);
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    nArr[i0] = nx;
    nArr[i1] = nx;
    nArr[i0 + 1] = ny;
    nArr[i1 + 1] = ny;
    nArr[i0 + 2] = nz;
    nArr[i1 + 2] = nz;
  }
}

function populateEllipsoidBuffers(buffers: MeshBuffers, baseHex: string): THREE.BufferGeometry {
  const baseColor = new THREE.Color(baseHex).convertSRGBToLinear();

  let idx = 0;
  for (let j = 0; j <= SEG_U; j++) {
    const u = j / SEG_U;
    const sinU = Math.sin(u * Math.PI);
    const cosU = Math.cos(u * Math.PI);
    const y = -0.74 * cosU;
    const rx = 0.34 * sinU;
    const rz = 0.24 * sinU;

    for (let i = 0; i <= SEG_V; i++) {
      const vFrac = i / SEG_V;
      const theta = Math.PI + vFrac * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const x = rx * sinT;
      const z = rz * cosT;

      const p3 = idx * 3;
      const p2 = idx * 2;
      buffers.positions[p3] = x;
      buffers.positions[p3 + 1] = y;
      buffers.positions[p3 + 2] = z;

      buffers.restPos[p3] = x;
      buffers.restPos[p3 + 1] = y;
      buffers.restPos[p3 + 2] = z;

      buffers.uvs[p2] = vFrac;
      buffers.uvs[p2 + 1] = u;

      buffers.colors[p3] = baseColor.r;
      buffers.colors[p3 + 1] = baseColor.g;
      buffers.colors[p3 + 2] = baseColor.b;
      idx++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(buffers.positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(buffers.uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(buffers.colors, 3));
  geometry.computeVertexNormals();

  const normAttr = geometry.attributes.normal as THREE.BufferAttribute;
  const normArr = normAttr.array as Float32Array;
  stitchSeamColumns(normArr);
  for (let k = 0; k < VERT_COUNT; k++) {
    const p3 = k * 3;
    const nx = normArr[p3] ?? 0;
    const ny = normArr[p3 + 1] ?? 0;
    const nz = normArr[p3 + 2] ?? 0;
    if (Math.hypot(nx, ny, nz) < 1e-6) {
      const poleDir = k < (SEG_V + 1) ? -1 : 1;
      normArr[p3] = 0;
      normArr[p3 + 1] = poleDir;
      normArr[p3 + 2] = 0;
    }
    buffers.normals[p3] = normArr[p3] ?? 0;
    buffers.normals[p3 + 1] = normArr[p3 + 1] ?? 0;
    buffers.normals[p3 + 2] = normArr[p3 + 2] ?? 0;
  }
  normAttr.needsUpdate = true;
  geometry.computeBoundingSphere();
  return geometry;
}

function bootstrap(): void {
  const bootEl = document.getElementById('boot-status');
  const bootText = document.getElementById('boot-status-text');
  const viewportEl = document.getElementById('viewport-container');

  function setBoot(message: string, isError: boolean): void {
    if (bootText) {
      bootText.textContent = message;
      bootText.className = isError
        ? 'text-sm font-medium text-rose-300'
        : 'text-sm font-medium text-slate-200';
    }
    if (bootEl && isError) {
      bootEl.style.background = '#0b101b';
    }
  }

  function hideBoot(): void {
    if (bootEl && bootEl.parentNode) {
      bootEl.parentNode.removeChild(bootEl);
    }
  }

  let toastTimer = 0;
  function showToast(message: string): void {
    const toast = document.getElementById('toast-banner');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('opacity-0', 'translate-y-2');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.add('opacity-0', 'translate-y-2');
    }, 2400);
  }

  if (!viewportEl) {
    setBoot('Viewport container missing.', true);
    return;
  }

  const store = createStudioStore();
  const state = store.get();

  const handles = createScene({ viewportEl });
  if (!handles) {
    setBoot('WebGL could not start on this device.', true);
    return;
  }

  const orbit = createCameraOrbit(handles.camera);
  const mapStore = createProceduralMapStore();
  const initialMaps = mapStore.getProceduralSkinMaps(state.texture.preset);
  const trailTexture = createFluidTrailTexture();

  const skinRig = createSkinShader({
    initialMaps,
    trailTexture,
    initialOptics: state.skinOptics,
    initialFluid: {
      type: state.fluid.type,
      wetness: state.fluid.wetness,
    },
    initialTexMix: state.texture.texMix,
    initialHasCustomTex: state.texture.hasCustomDiffuse,
    initialViewMode: state.viewMode,
    onFallback: () => {
      const badge = document.getElementById('hud-shader-fallback');
      if (badge) badge.classList.remove('hidden');
      showToast('Multilayer skin shader failed on this GPU — using standard skin');
    },
  });

  const buffers = createMeshBuffers();
  const geometry = populateEllipsoidBuffers(buffers, state.texture.baseHex);
  const bodyMesh = new THREE.Mesh(geometry, skinRig.material);
  bodyMesh.frustumCulled = false;
  bodyMesh.name = 'biomorph-body';
  handles.scene.add(bodyMesh);

  const onResize = (): void => resizeViewport(viewportEl, handles.camera, handles.renderer);
  onResize();
  frameAnatomy(viewportEl, handles.camera, orbit);
  orbit.update();

  window.addEventListener('resize', onResize);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => onResize());
    observer.observe(viewportEl);
  }

  try {
    handles.renderer.compile(handles.scene, handles.camera);
    skinRig.checkPrograms(handles.renderer);
  } catch (err) {
    skinRig.restoreSafeSkin(err instanceof Error ? err.message : String(err));
  }

  hideBoot();
  showToast('BioMorph 3D ready');

  attachDebugHook({
    state,
    renderer: handles.renderer,
    skinMaterial: skinRig.material,
    orbitState: orbit.state,
    get skinShaderFallback() {
      return skinRig.isFallback();
    },
  });

  const animate = (): void => {
    window.requestAnimationFrame(animate);
    handles.renderer.render(handles.scene, handles.camera);
    skinRig.checkPrograms(handles.renderer);
  };
  window.requestAnimationFrame(animate);
}

bootstrap();
