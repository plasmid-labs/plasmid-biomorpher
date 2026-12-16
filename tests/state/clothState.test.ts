import { describe, expect, it, vi } from 'vitest';
import {
  FABRIC_LABELS,
  GARMENT_LABELS,
  SOLVER_MODE_LABELS,
} from '../../src/state/labels';
import { SIM_PRESETS } from '../../src/state/presets';
import {
  CLOTH_ITERATION_CHOICES,
  CLOTH_PARAM_RANGES,
  DEFAULT_CLOTH_STATE,
  DEFAULT_PHYSICS_SOLVER_MODE,
  FABRIC_PRESETS,
  GARMENT_IDS,
  PHYSICS_SOLVER_MODES,
  cloneStudioState,
  createDefaultClothState,
  createDefaultState,
  createStudioStore,
  isDefaultClothState,
  resolvePhysicsSolverMode,
  type ClothState,
  type PhysicsState,
  type StudioChange,
} from '../../src/state/studioState';

function sortedKeys(obj: object): string[] {
  return Object.keys(obj).sort();
}

describe('Phase 3 ClothState & PhysicsSolverMode', () => {
  it('defines expected garment, fabric, iteration, and solver mode constants', () => {
    expect(GARMENT_IDS).toEqual([
      'none',
      'bralette',
      'camisole',
      'drape-sheet',
      'waistband',
      'compression-sleeve',
      'wrap-skirt',
      'veil-drape',
    ]);
    expect(FABRIC_PRESETS).toEqual([
      'silk',
      'cotton-jersey',
      'compression-lycra',
      'heavy-linen',
    ]);
    expect(PHYSICS_SOLVER_MODES).toEqual(['spring-heuristic', 'nedo-volumetric']);
    expect(CLOTH_ITERATION_CHOICES).toEqual([5, 10, 20, 30]);
    expect(DEFAULT_PHYSICS_SOLVER_MODE).toBe('spring-heuristic');
    expect(CLOTH_PARAM_RANGES).toEqual({
      fitScale: { min: 0.86, max: 1.1 },
      stiffnessScale: { min: 0.25, max: 4.0 },
      friction: { min: 0.05, max: 1.2 },
      wetAbsorption: { min: 0.0, max: 1.0 },
      iterations: { min: 5, max: 30 },
    });
  });

  it('has complete non-empty UI labels matching garment, fabric, and solver mode unions', () => {
    expect(sortedKeys(GARMENT_LABELS)).toEqual([...GARMENT_IDS].sort());
    expect(sortedKeys(FABRIC_LABELS)).toEqual([...FABRIC_PRESETS].sort());
    expect(sortedKeys(SOLVER_MODE_LABELS)).toEqual([...PHYSICS_SOLVER_MODES].sort());

    for (const label of [
      ...Object.values(GARMENT_LABELS),
      ...Object.values(FABRIC_LABELS),
      ...Object.values(SOLVER_MODE_LABELS),
    ]) {
      expect(typeof label).toBe('string');
      expect(label.trim().length).toBeGreaterThan(0);
    }
  });

  it('createDefaultClothState() returns isolated copies matching DEFAULT_CLOTH_STATE', () => {
    const a = createDefaultClothState();
    const b = createDefaultClothState();

    expect(a).toEqual(DEFAULT_CLOTH_STATE);
    expect(a).toEqual({
      garment: 'none',
      fabric: 'cotton-jersey',
      fitScale: 1.0,
      stiffnessScale: 1.0,
      friction: 0.45,
      wetAbsorption: 0.65,
      iterations: 10,
      showClothHeatmap: false,
    });

    a.garment = 'bralette';
    a.fitScale = 0.9;
    a.showClothHeatmap = true;

    expect(b).toEqual(DEFAULT_CLOTH_STATE);
    expect(DEFAULT_CLOTH_STATE.garment).toBe('none');
  });

  it('isDefaultClothState() detects deviation on every ClothState field', () => {
    expect(isDefaultClothState(createDefaultClothState())).toBe(true);

    const mutations: Array<Partial<ClothState>> = [
      { garment: 'camisole' },
      { fabric: 'silk' },
      { fitScale: 0.99 },
      { stiffnessScale: 1.5 },
      { friction: 0.5 },
      { wetAbsorption: 0.0 },
      { iterations: 20 },
      { showClothHeatmap: true },
    ];

    for (const patch of mutations) {
      const candidate: ClothState = { ...createDefaultClothState(), ...patch };
      expect(isDefaultClothState(candidate)).toBe(false);
    }
  });

  it('resolvePhysicsSolverMode() defaults safely to spring-heuristic', () => {
    const omitted: Pick<PhysicsState, 'solverMode'> = {};
    expect(resolvePhysicsSolverMode(omitted)).toBe('spring-heuristic');
    expect(resolvePhysicsSolverMode({ solverMode: undefined })).toBe('spring-heuristic');
    expect(resolvePhysicsSolverMode({ solverMode: 'spring-heuristic' })).toBe('spring-heuristic');
    expect(resolvePhysicsSolverMode({ solverMode: 'nedo-volumetric' })).toBe('nedo-volumetric');
  });

  it('cloneStudioState() deep-clones cloth and normalizes omitted physics.solverMode', () => {
    const src = createDefaultState();
    delete src.physics.solverMode;
    src.cloth.garment = 'drape-sheet';
    src.cloth.fabric = 'heavy-linen';

    const cloned = cloneStudioState(src);
    expect(cloned.physics.solverMode).toBe('spring-heuristic');
    expect(cloned.cloth).toEqual(src.cloth);

    cloned.cloth.garment = 'wrap-skirt';
    cloned.physics.solverMode = 'nedo-volumetric';

    expect(src.cloth.garment).toBe('drape-sheet');
    expect(src.physics.solverMode).toBeUndefined();
  });

  it('StudioStore emits targeted change events for cloth and solverMode and keeps solverMode across SIM_PRESETS', () => {
    const store = createStudioStore();
    const events: StudioChange[] = [];
    store.subscribe((change) => events.push(change));

    store.patch('physics', { solverMode: 'nedo-volumetric' });
    store.patch('physics', SIM_PRESETS['curvy-f'].physics);
    store.patch('cloth', {
      garment: 'bralette',
      fabric: 'compression-lycra',
      fitScale: 0.91,
      wetAbsorption: 0,
      iterations: 20,
      showClothHeatmap: true,
    });
    // Repeat identical values: must be ignored
    const countListener = vi.fn();
    store.subscribe(countListener);
    store.patch('cloth', { garment: 'bralette', wetAbsorption: 0 });
    expect(countListener).not.toHaveBeenCalled();

    expect(store.get().physics.solverMode).toBe('nedo-volumetric');
    expect(store.get().physics.stiffness).toBe(SIM_PRESETS['curvy-f'].physics.stiffness);
    expect(store.get().cloth).toEqual({
      garment: 'bralette',
      fabric: 'compression-lycra',
      fitScale: 0.91,
      stiffnessScale: 1.0,
      friction: 0.45,
      wetAbsorption: 0,
      iterations: 20,
      showClothHeatmap: true,
    });

    expect(events[0]).toEqual({ section: 'physics', keys: ['solverMode'] });
    expect(events[1]?.section).toBe('physics');
    expect(events[1]?.keys).not.toContain('solverMode');
    expect(events[2]).toEqual({
      section: 'cloth',
      keys: ['garment', 'fabric', 'fitScale', 'wetAbsorption', 'iterations', 'showClothHeatmap'],
    });
  });

  it('StudioStore.patch() resists __proto__, constructor, prototype, hasOwnProperty, toString, unknown keys, and inherited properties', () => {
    const store = createStudioStore();
    const events: StudioChange[] = [];
    store.subscribe((change) => events.push(change));

    const maliciousPatch = JSON.parse(
      '{"__proto__":{"pollutedStore":true,"toString":null},"constructor":{"prototype":{"pollutedStoreCtor":true}},"prototype":{"y":2},"hasOwnProperty":null,"toString":"bad","evilKey":123}',
    ) as Record<string, unknown>;

    store.patch('cloth', maliciousPatch as Partial<ClothState>);
    store.patch('anatomy', maliciousPatch as Partial<ReturnType<typeof createDefaultState>['anatomy']>);
    store.patch('fluid', maliciousPatch as Partial<ReturnType<typeof createDefaultState>['fluid']>);
    store.patch(
      'skinOptics',
      maliciousPatch as Partial<ReturnType<typeof createDefaultState>['skinOptics']>,
    );
    store.patch('texture', maliciousPatch as Partial<ReturnType<typeof createDefaultState>['texture']>);

    expect(events).toEqual([]);
    expect(store.get().cloth).toEqual(createDefaultClothState());

    const maliciousPhysicsWithValid = JSON.parse(
      '{"__proto__":null,"constructor":{"prototype":{"pollutedStoreCtor":true}},"prototype":{"y":2},"hasOwnProperty":null,"toString":"bad","evilKey":123,"stiffness":44,"solverMode":"nedo-volumetric"}',
    ) as Partial<PhysicsState>;
    store.patch('physics', maliciousPhysicsWithValid);

    expect(events).toEqual([{ section: 'physics', keys: ['stiffness', 'solverMode'] }]);
    expect(store.get().physics.stiffness).toBe(44);
    expect(store.get().physics.solverMode).toBe('nedo-volumetric');

    expect(({} as Record<string, unknown>)['pollutedStore']).toBeUndefined();
    expect(({} as Record<string, unknown>)['pollutedStoreCtor']).toBeUndefined();

    const sections = [
      store.get().anatomy,
      store.get().physics,
      store.get().fluid,
      store.get().skinOptics,
      store.get().texture,
      store.get().cloth,
    ];
    for (const section of sections) {
      expect(Object.getPrototypeOf(section)).toBe(Object.prototype);
      expect((section as Record<string, unknown>)['pollutedStore']).toBeUndefined();
      for (const forbidden of [
        '__proto__',
        'constructor',
        'prototype',
        'hasOwnProperty',
        'toString',
        'evilKey',
      ]) {
        expect(Object.prototype.hasOwnProperty.call(section, forbidden)).toBe(false);
      }
      expect(() => String(section)).not.toThrow();
    }

    const inheritedPatch = Object.create({ garment: 'bralette' }) as Partial<ClothState>;
    store.patch('cloth', inheritedPatch);
    expect(store.get().cloth.garment).toBe('none');
    expect(events).toHaveLength(1);
  });

  it('cloneStudioState() strips own __proto__, constructor, prototype, and extra keys, and createStudioStore initializes solverMode as own property', () => {
    const polluted = createDefaultState();
    polluted.cloth = JSON.parse(
      '{"__proto__":{"pollutedClone":true},"constructor":{"a":1},"prototype":{"b":2},"extraKey":99,"garment":"bralette"}',
    ) as ClothState;
    polluted.physics = JSON.parse(
      '{"__proto__":null,"constructor":{"a":1},"prototype":{"b":2},"extraKey":99,"stiffness":33,"damping":0.24,"poisson":0.48,"gravity":1.0,"radius":0.25,"force":0.65}',
    ) as PhysicsState;

    const cloned = cloneStudioState(polluted);
    expect(({} as Record<string, unknown>)['pollutedClone']).toBeUndefined();

    expect(Object.getPrototypeOf(cloned.cloth)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(cloned.physics)).toBe(Object.prototype);
    for (const forbidden of ['__proto__', 'constructor', 'prototype', 'extraKey']) {
      expect(Object.prototype.hasOwnProperty.call(cloned.cloth, forbidden)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(cloned.physics, forbidden)).toBe(false);
    }
    expect(cloned.cloth.garment).toBe('bralette');
    expect(cloned.cloth.fabric).toBe('cotton-jersey');
    expect(cloned.cloth.wetAbsorption).toBe(0.65);
    expect(cloned.cloth.showClothHeatmap).toBe(false);
    expect(JSON.stringify(cloned.cloth)).not.toContain('__proto__');

    expect(cloned.physics.stiffness).toBe(33);
    expect(cloned.physics.solverMode).toBe('spring-heuristic');
    expect(JSON.stringify(cloned.physics)).not.toContain('__proto__');

    const initial = createDefaultState();
    delete initial.physics.solverMode;
    const store = createStudioStore(initial);
    expect(Object.prototype.hasOwnProperty.call(store.get().physics, 'solverMode')).toBe(true);
    store.patch('physics', { solverMode: 'nedo-volumetric' });
    expect(store.get().physics.solverMode).toBe('nedo-volumetric');
  });
});
