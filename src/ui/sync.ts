// Sidebar, HUD, and shader-uniform UI synchronization.
import type { ClothSolverBackend } from '../cloth/cpu/vbdDatCpuSolver';
import { computeFluidAppearance, hasNoActiveDroplets } from '../fluids/fluidAppearance';
import { MAX_DROPLETS } from '../fluids/hydrodynamics';
import type { SkinShaderController } from '../rendering/skinShader';
import {
  BREAST_SHAPE_LABELS,
  FABRIC_LABELS,
  FLUID_LABELS,
  GARMENT_LABELS,
  PART_LABELS,
  PEC_SHAPE_LABELS,
  SOLVER_MODE_LABELS,
  TOOL_HINTS,
} from '../state/labels';
import { resolvePhysicsSolverMode, type StudioStore, type ViewMode } from '../state/studioState';

export interface FluidMaterialLike {
  color: { set(value: string): unknown };
  opacity: number;
}

export interface UISyncOptions {
  store: StudioStore;
  skinRig: SkinShaderController;
  dropletMat: FluidMaterialLike;
  trailMat: FluidMaterialLike;
  onClearTrails: () => void;
  onUpdateVertexColors: () => void;
  getClothBackend?: () => ClothSolverBackend;
}

export interface UISyncController {
  syncTexMixAvailability(): void;
  syncFluidDropletHint(): void;
  updateFluidAppearance(): void;
  syncSkinOpticsUI(): void;
  syncClothBackendBadge(backend: ClothSolverBackend): void;
  setViewMode(mode: ViewMode): void;
  setSkinTone(hex: string): void;
  syncAllUI(): void;
}

function setInputValue(id: string, value: string | number): void {
  const el = document.getElementById(id);
  if (el instanceof HTMLInputElement) {
    el.value = String(value);
  }
}

function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = text;
  }
}

export function createUISyncController(options: UISyncOptions): UISyncController {
  const { store, skinRig, dropletMat, trailMat, onClearTrails, onUpdateVertexColors } = options;

  // The albedo mix only affects pixels when an external diffuse map is bound
  // (uHasCustomTex == 1). Disable the control otherwise and say why.
  function syncTexMixAvailability(): void {
    const state = store.get();
    const slider = document.getElementById('slider-tex-mix');
    const row = slider ? slider.parentElement : null;
    const hint = document.getElementById('hint-tex-mix');
    const hasAlbedo = state.texture.hasCustomDiffuse === true;
    if (slider instanceof HTMLInputElement) {
      slider.disabled = !hasAlbedo;
    }
    if (row) {
      row.classList.toggle('opacity-50', !hasAlbedo);
    }
    if (hint) {
      hint.classList.toggle('hidden', hasAlbedo);
    }
  }

  // Viscosity, adhesion and bead scale only act on droplets. When none are active
  // (Dry / Clean, or density 0) explain that in the tab and dim those rows.
  function syncFluidDropletHint(): void {
    const state = store.get();
    const noDroplets = hasNoActiveDroplets(state.fluid, MAX_DROPLETS);
    const hint = document.getElementById('fluid-droplet-hint');
    if (hint) {
      hint.classList.toggle('hidden', !noDroplets);
    }
    for (const id of ['row-viscosity', 'row-bead', 'row-adhesion']) {
      const row = document.getElementById(id);
      if (row) {
        row.classList.toggle('opacity-50', noDroplets);
      }
    }
  }

  function updateFluidAppearance(): void {
    const state = store.get();
    const desc = computeFluidAppearance(state.part, state.fluid, state.skinOptics.roughness);

    if (state.fluid.type !== 'none') {
      dropletMat.color.set(desc.dropletColorHex);
      trailMat.color.set(desc.trailColorHex);
    }
    dropletMat.opacity = desc.dropletOpacity;
    trailMat.opacity = desc.trailOpacity;
    if (desc.clearTrails) {
      onClearTrails();
    }

    skinRig.applyFluidAppearance({
      fluidType: desc.fluidType,
      wetness: desc.wetness,
      baseRoughness: desc.baseRoughness,
    });

    setText('hud-subtitle', desc.hudSubtitle);
  }

  function syncSkinOpticsUI(): void {
    const state = store.get();
    skinRig.syncOptics(state.skinOptics, state.texture.texMix);

    updateFluidAppearance();

    const setPair = (sliderId: string, valId: string, value: number, label: string): void => {
      setInputValue(sliderId, value);
      setText(valId, label);
    };

    setPair(
      'slider-sss',
      'val-sss',
      state.skinOptics.sssStrength,
      state.skinOptics.sssStrength.toFixed(2),
    );
    setPair(
      'slider-pore-depth',
      'val-pore-depth',
      state.skinOptics.poreDepth,
      state.skinOptics.poreDepth.toFixed(2),
    );
    setPair(
      'slider-pore-scale',
      'val-pore-scale',
      state.skinOptics.poreScale,
      `${state.skinOptics.poreScale.toFixed(2)}x`,
    );
    setPair(
      'slider-sebum',
      'val-sebum',
      state.skinOptics.sebumSpec,
      state.skinOptics.sebumSpec.toFixed(2),
    );
    setPair(
      'slider-roughness',
      'val-roughness',
      state.skinOptics.roughness,
      state.skinOptics.roughness.toFixed(2),
    );
    setPair(
      'slider-vellus',
      'val-vellus',
      state.skinOptics.vellusSheen,
      state.skinOptics.vellusSheen.toFixed(2),
    );
    setPair(
      'slider-tex-mix',
      'val-tex-mix',
      state.texture.texMix,
      state.texture.texMix.toFixed(2),
    );
    syncTexMixAvailability();
  }

  function setViewMode(mode: ViewMode): void {
    store.set('viewMode', mode);
    skinRig.setViewMode(mode);
    onUpdateVertexColors();

    document.querySelectorAll('.view-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.view === mode;
      btn.className = `view-btn py-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });
  }

  function setSkinTone(hex: string): void {
    store.patch('texture', { baseHex: hex });
    onUpdateVertexColors();
    syncAllUI();
  }

  function syncAllUI(): void {
    const state = store.get();

    // Part buttons
    setText('badge-part', PART_LABELS[state.part] || state.part);
    document.querySelectorAll('.part-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.part === state.part;
      const span = btn.dataset.part === 'glutes' ? 'col-span-2 sm:col-span-1 lg:col-span-2 ' : '';
      btn.className = `part-btn ${span}px-2.5 py-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    // Feminine-only controls: same gate as the breast block in evaluateAnatomy (fem > 0.01).
    // Stored values are never touched, only the enabled state.
    const femOnlyOff = !(1.0 - state.anatomy.gender > 0.01);
    document.querySelectorAll('[data-fem-only]').forEach((row) => {
      if (!(row instanceof HTMLElement)) return;
      row.classList.toggle('opacity-50', femOnlyOff);
      row.classList.toggle('cursor-not-allowed', femOnlyOff);
      row.title = femOnlyOff ? 'Feminine only: no effect at Gender Dimorphism 1.0' : '';
      row.querySelectorAll('input, button').forEach((control) => {
        if (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) {
          control.disabled = femOnlyOff;
        }
      });
    });

    const chestPanel = document.getElementById('torso-chest-controls');
    if (chestPanel) {
      chestPanel.style.display = state.part === 'torso' ? '' : 'none';
    }

    // Gender & Anatomy sliders
    const gVal = state.anatomy.gender;
    const gLabel = gVal < 0.35 ? 'Feminine' : gVal > 0.65 ? 'Masculine' : 'Neutral';
    setInputValue('slider-gender', gVal);
    setText('val-gender', `${gVal.toFixed(2)} (${gLabel})`);

    setInputValue('slider-chest-volume', state.anatomy.chestVolume);
    setText('val-chest-volume', `${state.anatomy.chestVolume.toFixed(2)}x`);

    const sp = state.anatomy.breastSpacing;
    const spLbl = sp < 0.3 ? 'Close' : sp > 0.68 ? 'Open' : 'Natural';
    setInputValue('slider-breast-spacing', sp);
    setText('val-breast-spacing', `${sp.toFixed(2)} (${spLbl})`);

    const pt = state.anatomy.breastPtosis;
    const ptLbl = pt < 0.3 ? 'Tight' : pt > 0.68 ? 'Low' : 'Natural';
    setInputValue('slider-breast-ptosis', pt);
    setText('val-breast-ptosis', `${pt.toFixed(2)} (${ptLbl})`);

    const asym = state.anatomy.breastAsymmetry || 0.0;
    const asymLbl =
      Math.abs(asym) < 0.015
        ? '0.00 (Symmetric)'
        : asym < 0
          ? `${Math.abs(asym).toFixed(2)} (Left +)`
          : `${asym.toFixed(2)} (Right +)`;
    setInputValue('slider-breast-symmetry', asym);
    setText('val-breast-symmetry', asymLbl);

    const offX = state.anatomy.chestOffsetX || 0.0;
    const offMm = offX * 1000.0;
    const offLbl =
      Math.abs(offX) < 0.001
        ? '0.0 mm (Centered)'
        : offX < 0
          ? `${Math.abs(offMm).toFixed(0)} mm Left`
          : `${offMm.toFixed(0)} mm Right`;
    setInputValue('slider-chest-offset-x', offX);
    setText('val-chest-offset-x', offLbl);

    setText(
      'val-breast-shape',
      BREAST_SHAPE_LABELS[state.anatomy.breastShape] || state.anatomy.breastShape,
    );
    document.querySelectorAll('.breast-shape-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.breastShape === state.anatomy.breastShape;
      btn.className = `breast-shape-btn py-1.5 px-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-pink-500/20 border-pink-400/60 text-pink-200'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    setText('val-pec-shape', PEC_SHAPE_LABELS[state.anatomy.pecShape] || state.anatomy.pecShape);
    document.querySelectorAll('.pec-shape-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.pecShape === state.anatomy.pecShape;
      btn.className = `pec-shape-btn py-1.5 px-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    setInputValue('slider-muscle', state.anatomy.muscle);
    setText('val-muscle', state.anatomy.muscle.toFixed(2));
    setInputValue('slider-fat', state.anatomy.fat);
    setText('val-fat', state.anatomy.fat.toFixed(2));
    setInputValue('slider-girth', state.anatomy.girth);
    setText('val-girth', `${state.anatomy.girth.toFixed(2)}x`);
    setInputValue('slider-age', state.anatomy.age);
    setText('val-age', `${Math.round(state.anatomy.age)} yrs`);

    // Physics sliders
    setInputValue('slider-stiffness', state.physics.stiffness);
    setText('val-stiffness', `${Math.round(state.physics.stiffness)}`);
    setInputValue('slider-damping', state.physics.damping);
    setText('val-damping', state.physics.damping.toFixed(2));
    setInputValue('slider-poisson', state.physics.poisson);
    setText('val-poisson', state.physics.poisson.toFixed(2));
    setInputValue('slider-gravity', state.physics.gravity);
    setText('val-gravity', `${state.physics.gravity.toFixed(2)} G`);
    setInputValue('slider-radius', state.physics.radius);
    setText('val-radius', `${state.physics.radius.toFixed(2)} m`);
    setInputValue('slider-force', state.physics.force);
    setText('val-force', `${state.physics.force.toFixed(2)}x`);

    // Fluid sliders
    setText('badge-fluid', FLUID_LABELS[state.fluid.type] || state.fluid.type);
    document.querySelectorAll('.fluid-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.fluid === state.fluid.type;
      btn.className = `fluid-btn py-2 px-2.5 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });
    setInputValue('slider-wetness', state.fluid.wetness);
    setText('val-wetness', state.fluid.wetness.toFixed(2));
    setInputValue('slider-secretion', state.fluid.secretionRate);
    setText('val-secretion', state.fluid.secretionRate.toFixed(2));
    setInputValue('slider-viscosity', state.fluid.viscosity);
    setText('val-viscosity', state.fluid.viscosity.toFixed(2));
    setInputValue('slider-bead', state.fluid.beadScale);
    setText('val-bead', `${state.fluid.beadScale.toFixed(2)}x`);
    const adh = state.fluid.adhesion !== undefined ? state.fluid.adhesion : 0.36;
    setInputValue('slider-adhesion', adh);
    setText('val-adhesion', adh.toFixed(2));

    const hex = (state.texture.baseHex || '#e8b28e').toUpperCase();
    setText('val-skin-hex', hex);
    const colorInput = document.getElementById('input-skin-color');
    if (colorInput instanceof HTMLInputElement && document.activeElement !== colorInput) {
      colorInput.value = state.texture.baseHex;
    }

    document.querySelectorAll('.tone-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = (btn.dataset.tone || '').toLowerCase() === String(state.texture.baseHex).toLowerCase();
      btn.className = `tone-btn w-7 h-7 rounded-full border-2 hover:scale-110 transition ${
        active ? 'border-white ring-2 ring-sky-400/50' : 'border-slate-700'
      }`;
    });

    document.querySelectorAll('.tool-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.tool === state.tool;
      btn.className = `tool-btn flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition ${
        active ? 'bg-sky-500 text-slate-950 shadow' : 'text-slate-300 hover:bg-slate-800'
      }`;
    });
    setText('hud-hint', TOOL_HINTS[state.tool] || TOOL_HINTS.poke);

    const audioOn = document.getElementById('icon-audio-on');
    const audioOff = document.getElementById('icon-audio-off');
    if (audioOn) audioOn.classList.toggle('hidden', !state.audioEnabled);
    if (audioOff) audioOff.classList.toggle('hidden', state.audioEnabled);

    updateFluidAppearance();
    syncFluidDropletHint();

    // Soft-tissue solver mode toggle buttons
    const solverMode = resolvePhysicsSolverMode(state.physics);
    setText('badge-solver-mode', SOLVER_MODE_LABELS[solverMode] || solverMode);
    document.querySelectorAll('.solver-mode-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.solverMode === solverMode;
      btn.className = `solver-mode-btn py-1.5 px-2.5 rounded-lg text-[11px] font-medium border transition ${
        active
          ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    // Cloth garment & fabric presets + sliders
    const cloth = state.cloth;
    setText('badge-garment', GARMENT_LABELS[cloth.garment] || cloth.garment);
    document.querySelectorAll('.garment-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.garment === cloth.garment;
      btn.className = `garment-btn py-1.5 px-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    setText('badge-fabric', FABRIC_LABELS[cloth.fabric] || cloth.fabric);
    document.querySelectorAll('.fabric-btn').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      const active = btn.dataset.fabric === cloth.fabric;
      btn.className = `fabric-btn py-1.5 px-2 rounded-lg text-xs font-medium border transition ${
        active
          ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-200'
          : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:border-slate-500'
      }`;
    });

    setInputValue('slider-cloth-fit', cloth.fitScale);
    setText('val-cloth-fit', `${cloth.fitScale.toFixed(2)}x`);
    setInputValue('slider-cloth-stiffness', cloth.stiffnessScale);
    setText('val-cloth-stiffness', `${cloth.stiffnessScale.toFixed(2)}x`);
    setInputValue('slider-cloth-friction', cloth.friction);
    setText('val-cloth-friction', cloth.friction.toFixed(2));
    setInputValue('slider-cloth-absorption', cloth.wetAbsorption);
    setText('val-cloth-absorption', cloth.wetAbsorption.toFixed(2));
    setInputValue('slider-cloth-iterations', cloth.iterations);
    setText('val-cloth-iterations', `${Math.round(cloth.iterations)}`);

    const heatChk = document.getElementById('chk-cloth-heatmap');
    if (heatChk instanceof HTMLInputElement) {
      heatChk.checked = Boolean(cloth.showClothHeatmap);
    }

    syncClothBackendBadge(options.getClothBackend ? options.getClothBackend() : 'cpu-vbd');
  }

  function syncClothBackendBadge(backend: ClothSolverBackend): void {
    const badge = document.getElementById('hud-cloth-backend');
    if (!badge) return;
    const hasGarment = store.get().cloth.garment !== 'none';
    badge.classList.toggle('hidden', !hasGarment);
    if (!hasGarment) return;
    badge.textContent = backend === 'webgpu' ? 'WebGPU NeDO' : 'CPU VBD';
    badge.className = `text-[10px] font-mono ${
      backend === 'webgpu' ? 'text-emerald-400' : 'text-sky-300'
    }`;
  }

  return {
    syncTexMixAvailability,
    syncFluidDropletHint,
    updateFluidAppearance,
    syncSkinOpticsUI,
    syncClothBackendBadge,
    setViewMode,
    setSkinTone,
    syncAllUI,
  };
}
