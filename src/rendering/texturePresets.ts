// Texture preset switching, local image file loading, and URL diffuse texture loading (index.html §11, §17).
import * as THREE from 'three';
import type { StudioStore } from '../state/studioState';
import type { ProceduralMapStore } from './proceduralMaps';
import type { SkinShaderController } from './skinShader';

export interface CreateTexturePresetOptions {
  store: StudioStore;
  mapStore: ProceduralMapStore;
  skinRig: SkinShaderController;
  onSyncTexMix?: () => void;
  showToast?: (message: string) => void;
}

export interface TexturePresetController {
  applyTexturePreset(presetName: string): void;
  loadImageFile(file: File, kind: 'diffuse' | 'bump'): void;
  loadTextureUrl(url: string): void;
}

function setActiveBadge(label: string): void {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('tex-active-badge');
  if (badge) badge.textContent = label;
}

export function createTexturePresetController(
  options: CreateTexturePresetOptions,
): TexturePresetController {
  const { store, mapStore, skinRig, onSyncTexMix, showToast } = options;

  function applyTexturePreset(presetName: string): void {
    const maps = mapStore.getProceduralSkinMaps(presetName);
    const bumpScale = presetName === 'mpfb-pores' ? 0.0028 : 0.0018;
    const hasCustomDiffuse = presetName !== 'clean';

    store.patch('texture', {
      preset: presetName,
      hasCustomDiffuse,
      customDiffuseUrl: '',
      customDiffuseLabel: '',
      hasCustomBump: false,
    });
    skinRig.applyTextureMaps({ albedo: maps.albedo, bump: maps.bump }, bumpScale, hasCustomDiffuse);
    onSyncTexMix?.();

    const badgeLabel =
      presetName === 'clean'
        ? 'Clean Dermis'
        : presetName === 'mpfb-pores'
          ? 'MPFB Enhanced'
          : 'Vascular Map';
    setActiveBadge(badgeLabel);

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tex-preset-btn').forEach((btn) => {
        if (!(btn instanceof HTMLElement)) return;
        const active = btn.dataset.texPreset === presetName;
        btn.className = `tex-preset-btn py-1.5 rounded-lg text-xs font-medium border transition ${
          active
            ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
            : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
        }`;
      });
    }
  }

  function loadImageFile(file: File, kind: 'diffuse' | 'bump'): void {
    const reader = new FileReader();
    reader.onload = (): void => {
      const image = new Image();
      image.onload = (): void => {
        const tex = new THREE.Texture(image);
        tex.needsUpdate = true;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        if (kind === 'diffuse') {
          tex.encoding = THREE.sRGBEncoding;
          store.patch('texture', {
            hasCustomDiffuse: true,
            customDiffuseLabel: file.name,
          });
          skinRig.applyTextureMaps({ albedo: tex }, undefined, true);
          onSyncTexMix?.();
        } else {
          store.patch('texture', { hasCustomBump: true });
          skinRig.applyTextureMaps({ bump: tex }, 0.0045);
        }
        setActiveBadge(kind === 'diffuse' ? 'Custom Albedo' : 'Custom Bump');
        showToast?.(`Loaded ${file.name}`);
      };
      image.onerror = (): void => {
        showToast?.('That image could not be decoded');
      };
      image.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  function loadTextureUrl(url: string): void {
    const trimmed = url.trim();
    if (!trimmed) {
      showToast?.('Paste an image URL first');
      return;
    }
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    loader.load(
      trimmed,
      (tex) => {
        tex.encoding = THREE.sRGBEncoding;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        store.patch('texture', {
          hasCustomDiffuse: true,
          customDiffuseUrl: trimmed,
        });
        skinRig.applyTextureMaps({ albedo: tex }, undefined, true);
        onSyncTexMix?.();
        setActiveBadge('URL Albedo');
        showToast?.('Diffuse map loaded');
      },
      undefined,
      () => {
        showToast?.('Could not load that image URL');
      },
    );
  }

  return {
    applyTexturePreset,
    loadImageFile,
    loadTextureUrl,
  };
}
