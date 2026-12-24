// Inspector sidebar, floating toolbar, preset buttons, and I/O bindings (index.html §13, L3866–4197).
import {
  clearDropletTrails,
  surgeFluidRivulets,
  type BioFluidSimulation,
} from '../fluids/hydrodynamics';
import type { InteractionController } from '../physics/interaction';
import type { OrbitController } from '../rendering/cameraOrbit';
import type { TexturePresetController } from '../rendering/texturePresets';
import { PART_LABELS } from '../state/labels';
import {
  OPTICS_PRESETS,
  SIM_PRESETS,
  type OpticsPresetId,
  type SimPresetId,
} from '../state/presets';
import {
  BREAST_SHAPES,
  FLUID_TYPES,
  PART_IDS,
  PEC_SHAPES,
  TOOL_IDS,
  type ToolId,
  VIEW_MODES,
  type StudioStore,
} from '../state/studioState';
import type { SnapshotsShelfController } from './snapshotsShelf';
import type { UISyncController } from './sync';

export interface SidebarOptions {
  store: StudioStore;
  orbit: OrbitController;
  interaction: InteractionController;
  uiSync: UISyncController;
  texturePresets: TexturePresetController;
  snapshotsShelf: SnapshotsShelfController;
  fluidSim: BioFluidSimulation;
  onRebuildMorphology: (preserveMotion: boolean) => void;
  onSelectTool: (tool: ToolId) => void;
  onPulse: () => void;
  onSettle: () => void;
  onClearFluidTrailMap: () => void;
  onInitAudio: (audioEnabled: boolean) => boolean;
  onTriggerAudio: (intensity: number) => void;
  showToast: (message: string) => void;
}

type RangeMode = 'morph' | 'physics' | 'optics';

export function isOneOf<T extends string>(list: readonly T[], value: string | undefined): value is T {
  return value !== undefined && (list as readonly string[]).includes(value);
}

function isOpticsPresetId(value: string | undefined): value is OpticsPresetId {
  return value !== undefined && Object.prototype.hasOwnProperty.call(OPTICS_PRESETS, value);
}

function isSimPresetId(value: string | undefined): value is SimPresetId {
  return value !== undefined && Object.prototype.hasOwnProperty.call(SIM_PRESETS, value);
}

function bindRange(
  id: string,
  apply: (value: number) => void,
  mode: RangeMode,
  uiSync: UISyncController,
  onRebuildMorphology: (preserveMotion: boolean) => void,
): void {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLInputElement)) return;
  el.addEventListener('input', () => {
    apply(Number.parseFloat(el.value));
    if (mode === 'morph') {
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    } else if (mode === 'optics') {
      uiSync.syncSkinOpticsUI();
    } else {
      uiSync.syncAllUI();
    }
  });
}

export function bindSidebarAndToolbar(options: SidebarOptions): void {
  const {
    store,
    orbit,
    interaction,
    uiSync,
    texturePresets,
    snapshotsShelf,
    fluidSim,
    onRebuildMorphology,
    onSelectTool,
    onPulse,
    onSettle,
    onClearFluidTrailMap,
    onInitAudio,
    onTriggerAudio,
    showToast,
  } = options;

  const range = (id: string, apply: (value: number) => void, mode: RangeMode): void =>
    bindRange(id, apply, mode, uiSync, onRebuildMorphology);

  // Navigation tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const id = btn.dataset.tab;
      document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.id !== `tab-${id}`);
      });
      document.querySelectorAll('.tab-btn').forEach((other) => {
        if (!(other instanceof HTMLElement)) return;
        const active = other === btn;
        other.className = `tab-btn py-3 text-xs border-b-2 transition ${
          active
            ? 'font-semibold border-sky-400 text-sky-400'
            : 'font-medium border-transparent text-slate-400 hover:text-slate-200'
        }`;
      });
    });
  });

  // Anatomical segment selector
  document.querySelectorAll('.part-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const part = btn.dataset.part;
      if (!isOneOf(PART_IDS, part)) return;
      store.set('part', part);
      showToast(PART_LABELS[part] || 'Segment updated');
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  });

  // Floating bottom interaction tool selector
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool;
      if (!isOneOf(TOOL_IDS, tool)) return;
      interaction.cancel();
      onSelectTool(tool);
    });
  });

  // Quick dimorphism & chest sculpture shape buttons
  document.querySelectorAll('.gender-quick-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const gender = Number.parseFloat(btn.dataset.genderQuick || '');
      if (!Number.isFinite(gender)) return;
      store.patch('anatomy', { gender });
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  });

  document.querySelectorAll('.breast-shape-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const breastShape = btn.dataset.breastShape;
      if (!isOneOf(BREAST_SHAPES, breastShape)) return;
      store.patch('anatomy', { breastShape });
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  });

  document.querySelectorAll('.pec-shape-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const pecShape = btn.dataset.pecShape;
      if (!isOneOf(PEC_SHAPES, pecShape)) return;
      store.patch('anatomy', { pecShape });
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  });

  // Anatomy & morphology sliders
  range('slider-gender', (v) => store.patch('anatomy', { gender: v }), 'morph');
  range('slider-chest-volume', (v) => store.patch('anatomy', { chestVolume: v }), 'morph');
  range('slider-breast-spacing', (v) => store.patch('anatomy', { breastSpacing: v }), 'morph');
  range('slider-breast-ptosis', (v) => store.patch('anatomy', { breastPtosis: v }), 'morph');
  range('slider-breast-symmetry', (v) => store.patch('anatomy', { breastAsymmetry: v }), 'morph');
  range('slider-chest-offset-x', (v) => store.patch('anatomy', { chestOffsetX: v }), 'morph');
  range('slider-muscle', (v) => store.patch('anatomy', { muscle: v }), 'morph');
  range('slider-fat', (v) => store.patch('anatomy', { fat: v }), 'morph');
  range('slider-girth', (v) => store.patch('anatomy', { girth: v }), 'morph');
  range('slider-age', (v) => store.patch('anatomy', { age: v }), 'morph');

  const btnCenterSymmetry = document.getElementById('btn-center-symmetry');
  if (btnCenterSymmetry instanceof HTMLButtonElement) {
    btnCenterSymmetry.addEventListener('click', () => {
      if (btnCenterSymmetry.disabled) return;
      store.patch('anatomy', { breastAsymmetry: 0 });
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  }

  const btnCenterChestX = document.getElementById('btn-center-chest-x');
  if (btnCenterChestX instanceof HTMLButtonElement) {
    btnCenterChestX.addEventListener('click', () => {
      if (btnCenterChestX.disabled) return;
      store.patch('anatomy', { chestOffsetX: 0 });
      uiSync.syncAllUI();
      onRebuildMorphology(false);
    });
  }

  // Soft-body viscoelastic physics sliders
  range('slider-stiffness', (v) => store.patch('physics', { stiffness: v }), 'physics');
  range('slider-damping', (v) => store.patch('physics', { damping: v }), 'physics');
  range('slider-poisson', (v) => store.patch('physics', { poisson: v }), 'physics');
  range('slider-gravity', (v) => store.patch('physics', { gravity: v }), 'physics');
  range('slider-radius', (v) => store.patch('physics', { radius: v }), 'physics');
  range('slider-force', (v) => store.patch('physics', { force: v }), 'physics');

  // HUD & physics quick actions
  document.getElementById('btn-pulse')?.addEventListener('click', onPulse);
  document.getElementById('btn-physics-pulse')?.addEventListener('click', onPulse);
  document.getElementById('btn-physics-zero')?.addEventListener('click', () => {
    onSettle();
    showToast('Soft tissue settled');
  });
  document.getElementById('btn-reset-view')?.addEventListener('click', () => {
    orbit.reset();
    onSettle();
    showToast('Camera and soft tissue reset');
  });
  document.getElementById('btn-audio')?.addEventListener('click', () => {
    const nextAudio = !store.get().audioEnabled;
    store.set('audioEnabled', nextAudio);
    if (nextAudio) onInitAudio(nextAudio);
    uiSync.syncAllUI();
    showToast(nextAudio ? 'Tactile audio on' : 'Tactile audio muted');
  });

  // Bio-fluids selector & sliders
  document.querySelectorAll('.fluid-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const ft = btn.dataset.fluid;
      if (!isOneOf(FLUID_TYPES, ft)) return;
      if (ft === 'none') {
        store.patch('fluid', { type: 'none', wetness: 0.0, secretionRate: 0.0 });
        onClearFluidTrailMap();
      } else if (ft === 'sweat') {
        store.patch('fluid', {
          type: 'sweat',
          wetness: 0.44,
          secretionRate: 0.65,
          viscosity: 0.18,
          adhesion: 0.28,
        });
      } else if (ft === 'oil') {
        store.patch('fluid', {
          type: 'oil',
          wetness: 0.66,
          secretionRate: 0.46,
          viscosity: 0.52,
          adhesion: 0.44,
        });
      } else if (ft === 'serum') {
        store.patch('fluid', {
          type: 'serum',
          wetness: 0.82,
          secretionRate: 0.40,
          viscosity: 0.66,
          adhesion: 0.54,
        });
      }
      uiSync.syncAllUI();
    });
  });

  // Moving wetness or secretion off Dry / Clean switches the fluid to sweat once; announce it.
  function wakeDryFluid(): void {
    store.patch('fluid', { type: 'sweat' });
    showToast('Switched to Eccrine Sweat so the fluid is visible');
  }

  range(
    'slider-wetness',
    (v) => {
      store.patch('fluid', { wetness: v });
      if (v > 0.02 && store.get().fluid.type === 'none') wakeDryFluid();
    },
    'physics',
  );
  range(
    'slider-secretion',
    (v) => {
      store.patch('fluid', { secretionRate: v });
      if (v > 0.02 && store.get().fluid.type === 'none') wakeDryFluid();
    },
    'physics',
  );
  range('slider-viscosity', (v) => store.patch('fluid', { viscosity: v }), 'physics');
  range('slider-bead', (v) => store.patch('fluid', { beadScale: v }), 'physics');
  range('slider-adhesion', (v) => store.patch('fluid', { adhesion: v }), 'physics');

  document.getElementById('btn-fluid-surge')?.addEventListener('click', () => {
    const nextFluid = surgeFluidRivulets(fluidSim, store.get().fluid);
    store.patch('fluid', nextFluid);
    uiSync.syncAllUI();
    onTriggerAudio(0.42);
    showToast('Fluid rivulet surge released');
  });

  document.getElementById('btn-fluid-clear')?.addEventListener('click', () => {
    onClearFluidTrailMap();
    clearDropletTrails(fluidSim);
    showToast('Cleared surface wet trails');
  });

  // View modes, tones, procedural textures, optics & simulation presets
  document.querySelectorAll('.view-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      if (isOneOf(VIEW_MODES, view)) {
        uiSync.setViewMode(view);
      }
    });
  });

  document.querySelectorAll('.tone-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const tone = btn.dataset.tone;
      if (tone) uiSync.setSkinTone(tone);
    });
  });

  const skinColorInput = document.getElementById('input-skin-color');
  if (skinColorInput instanceof HTMLInputElement) {
    skinColorInput.addEventListener('input', () => {
      uiSync.setSkinTone(skinColorInput.value);
    });
  }

  document.querySelectorAll('.tex-preset-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const presetName = btn.dataset.texPreset;
      if (!presetName) return;
      texturePresets.applyTexturePreset(presetName);
      showToast(`Skin map: ${(btn.textContent || '').trim()}`);
    });
  });

  document.querySelectorAll('.optics-preset-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const id = btn.dataset.opticsPreset;
      if (!isOpticsPresetId(id)) return;
      store.patch('skinOptics', OPTICS_PRESETS[id]);
      uiSync.syncSkinOpticsUI();
      document.querySelectorAll('.optics-preset-btn').forEach((other) => {
        if (!(other instanceof HTMLElement)) return;
        const active = other === btn;
        other.className = `optics-preset-btn py-1.5 px-2 rounded-lg text-[11px] font-medium border transition ${
          active
            ? 'bg-amber-500/15 border-amber-400/50 text-amber-200'
            : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:border-slate-500'
        }`;
      });
    });
  });

  // Multilayer skin optics & texture mix sliders
  range('slider-sss', (v) => store.patch('skinOptics', { sssStrength: v }), 'optics');
  range('slider-pore-depth', (v) => store.patch('skinOptics', { poreDepth: v }), 'optics');
  range('slider-pore-scale', (v) => store.patch('skinOptics', { poreScale: v }), 'optics');
  range('slider-sebum', (v) => store.patch('skinOptics', { sebumSpec: v }), 'optics');
  range('slider-roughness', (v) => store.patch('skinOptics', { roughness: v }), 'optics');
  range('slider-vellus', (v) => store.patch('skinOptics', { vellusSheen: v }), 'optics');
  range('slider-tex-mix', (v) => store.patch('texture', { texMix: v }), 'optics');

  // Custom texture file & URL uploads
  const fileDiffuse = document.getElementById('file-diffuse');
  if (fileDiffuse instanceof HTMLInputElement) {
    fileDiffuse.addEventListener('change', () => {
      const file = fileDiffuse.files?.[0];
      fileDiffuse.value = '';
      if (file) texturePresets.loadImageFile(file, 'diffuse');
    });
  }

  const fileBump = document.getElementById('file-bump');
  if (fileBump instanceof HTMLInputElement) {
    fileBump.addEventListener('change', () => {
      const file = fileBump.files?.[0];
      fileBump.value = '';
      if (file) texturePresets.loadImageFile(file, 'bump');
    });
  }

  document.getElementById('btn-load-url')?.addEventListener('click', () => {
    const input = document.getElementById('input-tex-url');
    const url = input instanceof HTMLInputElement ? input.value : '';
    texturePresets.loadTextureUrl(url);
  });

  // Biomechanical simulation presets
  document.querySelectorAll('.sim-preset-btn').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    btn.addEventListener('click', () => {
      const id = btn.dataset.simPreset;
      if (!isSimPresetId(id)) return;
      const preset = SIM_PRESETS[id];
      store.patch('anatomy', preset.anatomy);
      store.patch('physics', preset.physics);
      uiSync.syncAllUI();
      onRebuildMorphology(false);
      showToast(`Loaded preset: ${(btn.textContent || '').trim()}`);
    });
  });

  // Saved snapshots shelf & multi-mesh export / import
  document.getElementById('btn-save-snapshot')?.addEventListener('click', () => {
    snapshotsShelf.saveCurrentSnapshot();
  });
  document.getElementById('btn-export-pack')?.addEventListener('click', () => {
    snapshotsShelf.exportPack();
  });
  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    snapshotsShelf.exportJSON();
  });
  document.getElementById('btn-export-obj')?.addEventListener('click', () => {
    snapshotsShelf.exportOBJ();
  });

  const fileImportObj = document.getElementById('file-import-obj');
  if (fileImportObj instanceof HTMLInputElement) {
    fileImportObj.addEventListener('change', () => {
      const file = fileImportObj.files?.[0];
      fileImportObj.value = '';
      if (file) snapshotsShelf.importFile(file);
    });
  }
}
