// Saved settings shelf, JSON/pack/OBJ+MTL export, and settings/OBJ file import (index.html §12, L3449–3466, L3541–3608, L3788–3800, L4131–4197).
import type * as THREE from 'three';
import type { MeshBuffers } from '../anatomy/meshBuffers';
import { computeRestNormals } from '../anatomy/normals';
import { MAX_DROPLETS, TRAIL_SEGMENTS, type BioFluidSimulation } from '../fluids/hydrodynamics';
import {
  buildMTL,
  buildOBJ,
  type ClothExportSource,
  type FluidInstanceGeometry,
  type FluidInstanceSource,
} from '../io/objExporter';
import { slugify, type StudioSettings } from '../io/stateSerializer';
import {
  buildShelfPack,
  MAX_SHELF_SNAPSHOTS,
  readShelf,
  writeShelf,
  type SavedSnapshot,
  type ShelfStorage,
} from '../state/storage';
import { STUDIO_VERSION, type StudioStore } from '../state/studioState';

export interface ExportCheckboxOptions {
  deformed: boolean;
  normals: boolean;
  droplets: boolean;
  garment?: boolean;
  baseName: string;
}

export interface SnapshotsShelfOptions {
  store: StudioStore;
  buffers: MeshBuffers;
  fluidSim: BioFluidSimulation;
  dropletGeo: THREE.BufferGeometry;
  trailGeo: THREE.BufferGeometry;
  captureCurrentSettings: () => StudioSettings;
  applySettings: (raw: unknown) => boolean;
  showToast: (message: string) => void;
  storage?: ShelfStorage | null;
  getClothExportSource?: () => ClothExportSource | null | undefined;
}

export interface SnapshotsShelfController {
  renderShelf(list?: readonly SavedSnapshot[]): void;
  saveCurrentSnapshot(): void;
  exportPack(): void;
  exportJSON(): void;
  exportOBJ(baseNameOverride?: string): void;
  importFile(file: File): void;
  buildCurrentOBJ(opts: ExportCheckboxOptions): string;
  buildCurrentMTL(opts?: Pick<ExportCheckboxOptions, 'garment'>): string;
}

export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: mime || 'text/plain' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

export function readExportOptions(): Omit<ExportCheckboxOptions, 'baseName'> {
  const checked = (id: string): boolean => {
    const el = document.getElementById(id);
    if (!el) return true;
    if (typeof HTMLInputElement !== 'undefined') {
      if (!(el instanceof HTMLInputElement)) return true;
      return el.checked;
    }
    const maybeChecked = (el as { checked?: unknown }).checked;
    return typeof maybeChecked === 'boolean' ? maybeChecked : true;
  };
  return {
    deformed: checked('chk-export-deformed'),
    normals: checked('chk-export-normals'),
    droplets: checked('chk-export-droplets'),
    garment: checked('chk-export-garment'),
  };
}

function extractAttributeArray(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
): ArrayLike<number> | null {
  if (!attr || !('array' in attr)) return null;
  return attr.array;
}

function extractInstanceGeometry(geo: THREE.BufferGeometry): FluidInstanceGeometry {
  const posAttr = extractAttributeArray(geo.getAttribute('position'));
  const normAttr = extractAttributeArray(geo.getAttribute('normal'));
  const uvAttr = extractAttributeArray(geo.getAttribute('uv'));
  const indexAttr = geo.getIndex();
  return {
    position: posAttr ?? [],
    normal: normAttr,
    uv: uvAttr,
    index: indexAttr ? indexAttr.array : null,
  };
}

function resolveDefaultStorage(): ShelfStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function createSnapshotsShelf(options: SnapshotsShelfOptions): SnapshotsShelfController {
  const {
    store,
    buffers,
    fluidSim,
    dropletGeo,
    trailGeo,
    captureCurrentSettings,
    applySettings,
    showToast,
  } = options;

  function getStorage(): ShelfStorage | null {
    return options.storage !== undefined ? options.storage : resolveDefaultStorage();
  }

  function buildCurrentMTL(opts?: Pick<ExportCheckboxOptions, 'garment'>): string {
    const state = store.get();
    const includeGarmentMtl = opts?.garment !== false && state.cloth.garment !== 'none';
    return buildMTL({
      baseHex: state.texture.baseHex,
      roughness: state.skinOptics.roughness,
      fluidType: state.fluid.type,
      ...(includeGarmentMtl ? { fabricPreset: state.cloth.fabric } : {}),
    });
  }

  function buildCurrentOBJ(opts: ExportCheckboxOptions): string {
    const state = store.get();
    const bodyNormals = opts.deformed ? buffers.normals : computeRestNormals(buffers);
    let fluid: FluidInstanceSource[] | undefined;

    if (opts.droplets && state.fluid.type !== 'none') {
      const dropletGeoData = extractInstanceGeometry(dropletGeo);
      const trailGeoData = extractInstanceGeometry(trailGeo);
      const activeCount = Math.floor(state.fluid.secretionRate * MAX_DROPLETS);
      fluid = [];
      for (let k = 0; k < activeCount; k++) {
        fluid.push({
          material: 'BioMorph_Fluid',
          geometry: dropletGeoData,
          matrix: fluidSim.dropletMatrices.subarray(k * 16, (k + 1) * 16),
        });
        const tBase = k * TRAIL_SEGMENTS;
        for (let seg = 0; seg < TRAIL_SEGMENTS; seg++) {
          fluid.push({
            material: 'BioMorph_FluidTrail',
            geometry: trailGeoData,
            matrix: fluidSim.trailMatrices.subarray((tBase + seg) * 16, (tBase + seg + 1) * 16),
          });
        }
      }
    }

    let cloth: ClothExportSource | undefined;
    if (opts.garment !== false && state.cloth.garment !== 'none') {
      const clothSrc = options.getClothExportSource?.();
      if (clothSrc) {
        cloth = {
          ...clothSrc,
          garment: clothSrc.garment ?? state.cloth.garment,
          fabric: clothSrc.fabric ?? state.cloth.fabric,
          includeGarment: clothSrc.includeGarment ?? true,
        };
      }
    }

    return buildOBJ({
      buffers,
      bodyNormals,
      metaJson: JSON.stringify(captureCurrentSettings()),
      part: state.part,
      deformed: opts.deformed,
      normals: opts.normals,
      baseName: opts.baseName,
      fluid,
      cloth,
    });
  }

  function exportOBJ(baseNameOverride?: string): void {
    const opts: ExportCheckboxOptions = {
      ...readExportOptions(),
      baseName: baseNameOverride || `biomorph_${store.get().part}_${STUDIO_VERSION}`,
    };
    downloadText(`${opts.baseName}.obj`, buildCurrentOBJ(opts), 'text/plain');
    // Companion material library referenced by `mtllib`; slight delay so browsers accept both downloads.
    globalThis.setTimeout(
      () => downloadText(`${opts.baseName}.mtl`, buildCurrentMTL(opts), 'text/plain'),
      350,
    );
    showToast(`Exported ${opts.baseName}.obj + .mtl`);
  }

  function renderShelf(list?: readonly SavedSnapshot[]): void {
    const storage = getStorage();
    const items = list ?? (storage ? readShelf(storage) : []);
    const host = document.getElementById('saved-snapshots-list');
    const count = document.getElementById('saved-snapshots-count');
    if (count) count.textContent = `(${items.length})`;
    if (!host) return;
    host.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'text-[11px] text-slate-500 italic';
      empty.textContent = 'No saved configurations yet. Name a setup above and tap Save.';
      host.appendChild(empty);
      return;
    }

    for (const snap of items) {
      const row = document.createElement('div');
      row.className = 'flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800';

      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'flex-1 min-w-0 text-left text-[11px] text-slate-200 truncate';
      label.textContent = snap.name || 'Untitled';
      label.title = 'Load this configuration';
      label.addEventListener('click', () => {
        if (applySettings(snap.settings)) {
          showToast(`Loaded ${snap.name || 'profile'}`);
        }
      });

      const exp = document.createElement('button');
      exp.type = 'button';
      exp.className = 'px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-sky-300';
      exp.textContent = 'JSON';
      exp.addEventListener('click', () => {
        downloadText(`${slugify(snap.name)}.json`, JSON.stringify(snap.settings, null, 2), 'application/json');
      });

      const objBtn = document.createElement('button');
      objBtn.type = 'button';
      objBtn.className = 'px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-emerald-300';
      objBtn.textContent = 'OBJ';
      objBtn.title = 'Load this configuration and export it as .OBJ + .MTL';
      objBtn.addEventListener('click', () => {
        if (!applySettings(snap.settings)) {
          showToast('That saved profile could not be loaded');
          return;
        }
        exportOBJ(`${slugify(snap.name)}_${STUDIO_VERSION}`);
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-rose-300';
      del.textContent = 'Del';
      del.addEventListener('click', () => {
        const s = getStorage();
        if (!s) {
          showToast('Could not update the saved shelf');
          return;
        }
        const next = readShelf(s).filter((item) => item.id !== snap.id);
        try {
          const written = writeShelf(s, next);
          renderShelf(written);
        } catch {
          showToast('Could not update the saved shelf');
        }
      });

      row.append(label, exp, objBtn, del);
      host.appendChild(row);
    }
  }

  function saveCurrentSnapshot(): void {
    const input = document.getElementById('input-profile-name');
    const rawName =
      typeof HTMLInputElement !== 'undefined' && input instanceof HTMLInputElement
        ? input.value.trim()
        : '';
    const name = rawName || `profile_${Date.now().toString(36)}`;
    const storage = getStorage();
    if (!storage) {
      showToast('Could not save this profile locally');
      return;
    }
    const list = readShelf(storage);
    list.unshift({
      id: `${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      name,
      savedAt: new Date().toISOString(),
      settings: captureCurrentSettings(),
    });
    try {
      const written = writeShelf(storage, list);
      renderShelf(written);
    } catch {
      showToast('Could not save this profile locally');
      return;
    }
    if (typeof HTMLInputElement !== 'undefined' && input instanceof HTMLInputElement) {
      input.value = '';
    }
    showToast(`Saved ${name}`);
  }

  function exportPack(): void {
    const storage = getStorage();
    const list = storage ? readShelf(storage) : [];
    downloadText('biomorph_settings_pack.json', buildShelfPack(list), 'application/json');
  }

  function exportJSON(): void {
    downloadText(
      `biomorph_${store.get().part}.json`,
      JSON.stringify(captureCurrentSettings(), null, 2),
      'application/json',
    );
    showToast('Exported settings JSON');
  }

  function importFile(file: File): void {
    const reader = new FileReader();
    reader.onload = (): void => {
      const text = String(reader.result || '');
      let data: unknown = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      if (!data) {
        const marker = text.match(/BIOMORPH_(?:META|JSON):(\{.*\})/);
        if (marker?.[1]) {
          try {
            data = JSON.parse(marker[1]);
          } catch {
            data = null;
          }
        }
      }
      if (
        data &&
        typeof data === 'object' &&
        'snapshots' in data &&
        Array.isArray((data as { snapshots: unknown }).snapshots)
      ) {
        const snapshots = (data as { snapshots: SavedSnapshot[] }).snapshots;
        const storage = getStorage();
        if (!storage) {
          showToast('Could not store that profile pack');
          return;
        }
        try {
          const written = writeShelf(storage, snapshots);
          renderShelf(written);
          showToast(`Imported ${Math.min(MAX_SHELF_SNAPSHOTS, snapshots.length)} saved profiles`);
        } catch {
          showToast('Could not store that profile pack');
        }
        return;
      }
      if (data && applySettings(data)) {
        showToast('Imported studio settings');
        return;
      }
      showToast('No BioMorph settings found in that file');
    };
    reader.readAsText(file);
  }

  return {
    renderShelf,
    saveCurrentSnapshot,
    exportPack,
    exportJSON,
    exportOBJ,
    importFile,
    buildCurrentOBJ,
    buildCurrentMTL,
  };
}
