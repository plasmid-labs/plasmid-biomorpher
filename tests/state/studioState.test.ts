import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BREAST_SHAPES,
  FLUID_TYPES,
  PART_IDS,
  PEC_SHAPES,
  SNAPSHOT_STORAGE_KEY,
  STUDIO_VERSION,
  TOOL_IDS,
  VIEW_MODES,
  createDefaultState,
  createStudioStore,
  type StudioChange,
} from '../../src/state/studioState';

const root = join(__dirname, '..', '..');

interface GoldenDefaults {
  app: string;
  version: string;
  part: string;
  viewMode: string;
  anatomy: Record<string, unknown>;
  physics: Record<string, unknown>;
  fluid: Record<string, unknown>;
  skinOptics: Record<string, unknown>;
  texture: {
    preset: string;
    texMix: number;
    baseHex: string;
  };
}

describe('studioState', () => {
  it('sets STUDIO_VERSION to v3.8 while v3.7-single/index.html matches golden defaults.json (v3.7)', () => {
    const defaults = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/defaults.json'), 'utf8'),
    ) as GoldenDefaults;
    const html = readFileSync(join(root, 'v3.7-single/index.html'), 'utf8');
    const match = html.match(/const\s+STUDIO_VERSION\s*=\s*'([^']+)'/);

    expect(match).not.toBeNull();
    expect(match?.[1]).toBe('v3.7');
    expect(match?.[1]).toBe(defaults.version);
    expect(STUDIO_VERSION).toBe('v3.8');
    expect(SNAPSHOT_STORAGE_KEY).toBe('biomorph_saved_snapshots_v3');
  });

  it('exports validation arrays matching union types', () => {
    expect(PART_IDS).toEqual(['torso', 'arm', 'leg', 'head', 'glutes']);
    expect(TOOL_IDS).toEqual(['poke', 'grab', 'pressure', 'orbit']);
    expect(VIEW_MODES).toEqual(['anatomical', 'heatmap', 'wireframe']);
    expect(FLUID_TYPES).toEqual(['none', 'sweat', 'oil', 'serum']);
    expect(BREAST_SHAPES).toEqual(['teardrop', 'round', 'bell', 'eastwest']);
    expect(PEC_SHAPES).toEqual(['athletic', 'broad', 'sculpted', 'lean']);
  });

  it('createDefaultState() matches tests/fixtures/golden/defaults.json and sets Phase 3 cloth defaults', () => {
    const defaults = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/defaults.json'), 'utf8'),
    ) as GoldenDefaults;
    const state = createDefaultState();

    expect(state.part).toBe(defaults.part);
    expect(state.viewMode).toBe(defaults.viewMode);
    expect(state.anatomy).toEqual(defaults.anatomy);
    const { solverMode, ...v37Physics } = state.physics;
    expect(v37Physics).toEqual(defaults.physics);
    expect(solverMode).toBe('spring-heuristic');
    expect(state.fluid).toEqual(defaults.fluid);
    expect(state.skinOptics).toEqual(defaults.skinOptics);
    expect({
      preset: state.texture.preset,
      texMix: state.texture.texMix,
      baseHex: state.texture.baseHex,
    }).toEqual(defaults.texture);

    expect(state.tool).toBe('poke');
    expect(state.audioEnabled).toBe(true);
    expect(state.texture.hasCustomDiffuse).toBe(false);
    expect(state.texture.customDiffuseUrl).toBe('');
    expect(state.texture.customDiffuseLabel).toBe('');
    expect(state.texture.hasCustomBump).toBe(false);
    expect(state.cloth).toEqual({
      garment: 'none',
      fabric: 'cotton-jersey',
      fitScale: 1.0,
      stiffnessScale: 1.0,
      friction: 0.45,
      wetAbsorption: 0.65,
      iterations: 10,
      showClothHeatmap: false,
    });
  });

  it('createDefaultState() returns independent deep copies', () => {
    const a = createDefaultState();
    const b = createDefaultState();

    a.part = 'head';
    a.anatomy.gender = 0.9;
    a.physics.stiffness = 99;
    a.physics.solverMode = 'nedo-volumetric';
    a.fluid.wetness = 0.8;
    a.skinOptics.roughness = 0.1;
    a.texture.baseHex = '#000000';
    a.cloth.garment = 'bralette';
    a.cloth.fitScale = 0.9;

    expect(b.part).toBe('torso');
    expect(b.anatomy.gender).toBe(0.5);
    expect(b.physics.stiffness).toBe(28);
    expect(b.physics.solverMode).toBe('spring-heuristic');
    expect(b.fluid.wetness).toBe(0.0);
    expect(b.skinOptics.roughness).toBe(0.46);
    expect(b.texture.baseHex).toBe('#e8b28e');
    expect(b.cloth.garment).toBe('none');
    expect(b.cloth.fitScale).toBe(1.0);
  });

  it('store set() and patch() notify listeners with section and changed keys', () => {
    const store = createStudioStore();
    const events: StudioChange[] = [];
    store.subscribe((change) => {
      events.push(change);
    });

    store.set('part', 'glutes');
    store.set('audioEnabled', false);
    store.patch('anatomy', { gender: 0.2, muscle: 0.8 });
    store.patch('fluid', { type: 'sweat', wetness: 0.65 });
    store.patch('cloth', { garment: 'camisole', fabric: 'silk' });
    store.patch('physics', { solverMode: 'nedo-volumetric' });
    // Applying a 6-key v3.7 preset patch must preserve solverMode
    store.patch('physics', { stiffness: 46 });

    expect(store.get().part).toBe('glutes');
    expect(store.get().audioEnabled).toBe(false);
    expect(store.get().anatomy.gender).toBe(0.2);
    expect(store.get().anatomy.muscle).toBe(0.8);
    expect(store.get().fluid.type).toBe('sweat');
    expect(store.get().fluid.wetness).toBe(0.65);
    expect(store.get().cloth.garment).toBe('camisole');
    expect(store.get().cloth.fabric).toBe('silk');
    expect(store.get().physics.solverMode).toBe('nedo-volumetric');
    expect(store.get().physics.stiffness).toBe(46);

    expect(events).toEqual([
      { section: 'part', keys: ['part'] },
      { section: 'audioEnabled', keys: ['audioEnabled'] },
      { section: 'anatomy', keys: ['gender', 'muscle'] },
      { section: 'fluid', keys: ['type', 'wetness'] },
      { section: 'cloth', keys: ['garment', 'fabric'] },
      { section: 'physics', keys: ['solverMode'] },
      { section: 'physics', keys: ['stiffness'] },
    ]);
  });

  it('store ignores no-op set() and no-op patch() calls', () => {
    const store = createStudioStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.set('part', 'torso');
    store.set('tool', 'poke');
    store.patch('physics', {});
    store.patch('physics', { stiffness: 28, damping: 0.24, solverMode: undefined });
    store.patch('skinOptics', { poreScale: 1.0, roughness: undefined });
    store.patch('cloth', { garment: 'none', iterations: 10 });

    expect(listener).not.toHaveBeenCalled();

    store.patch('physics', { stiffness: 28, gravity: 1.5 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ section: 'physics', keys: ['gravity'] });
  });

  it('store unsubscribe stops future notifications', () => {
    const store = createStudioStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set('viewMode', 'heatmap');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    unsubscribe();
    store.set('viewMode', 'wireframe');
    store.patch('texture', { preset: 'vascular' });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('store clones initial state so external mutations do not leak', () => {
    const initial = createDefaultState();
    initial.cloth.garment = 'bralette';
    initial.physics.solverMode = 'nedo-volumetric';
    const store = createStudioStore(initial);

    initial.anatomy.age = 75;
    initial.cloth.garment = 'veil-drape';
    initial.physics.solverMode = 'spring-heuristic';
    expect(store.get().anatomy.age).toBe(26);
    expect(store.get().cloth.garment).toBe('bralette');
    expect(store.get().physics.solverMode).toBe('nedo-volumetric');

    store.patch('anatomy', { age: 40 });
    store.patch('cloth', { fitScale: 0.92 });
    expect(initial.anatomy.age).toBe(75);
    expect(initial.cloth.fitScale).toBe(1.0);
    expect(store.get().anatomy.age).toBe(40);
    expect(store.get().cloth.fitScale).toBe(0.92);
  });
});
