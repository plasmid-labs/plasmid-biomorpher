import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { buildOBJ } from '../../src/io/objExporter';
import {
  captureSettings,
  parseSettings,
  serializeSettings,
  type StudioSettings,
} from '../../src/io/stateSerializer';
import {
  CLOTH_PARAM_RANGES,
  FABRIC_PRESETS,
  GARMENT_IDS,
  createDefaultClothState,
  createDefaultState,
  type CameraSettings,
} from '../../src/state/studioState';

const root = join(__dirname, '..', '..');

const TEST_CAMERA: CameraSettings = {
  theta: 0.42,
  phi: 1.35,
  radius: 3.4,
  target: [0, 0.05, 0],
};

function loadGoldenJson(relPath: string): StudioSettings {
  return JSON.parse(readFileSync(join(root, 'tests/fixtures/golden', relPath), 'utf8')) as StudioSettings;
}

describe('Phase 3 cloth & solverMode state serialization', () => {
  it('omits cloth and solverMode from captureSettings() when defaults are active', () => {
    const state = createDefaultState();
    const captured = captureSettings(state, TEST_CAMERA);

    expect(captured.cloth).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(captured, 'cloth')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(captured.physics, 'solverMode')).toBe(false);
  });

  it('includes cloth when any cloth field differs from default (including wetAbsorption=0 or showClothHeatmap=true)', () => {
    const stateA = createDefaultState();
    stateA.cloth.wetAbsorption = 0;
    const capA = captureSettings(stateA, TEST_CAMERA);
    expect(capA.cloth).toBeDefined();
    expect(capA.cloth?.wetAbsorption).toBe(0);

    const stateB = createDefaultState();
    stateB.cloth.showClothHeatmap = true;
    const capB = captureSettings(stateB, TEST_CAMERA);
    expect(capB.cloth).toBeDefined();
    expect(capB.cloth?.showClothHeatmap).toBe(true);
  });

  it('includes physics.solverMode when set to nedo-volumetric and round-trips every garment & fabric', () => {
    for (const garment of GARMENT_IDS) {
      for (const fabric of FABRIC_PRESETS) {
        const state = createDefaultState();
        state.physics.solverMode = 'nedo-volumetric';
        state.cloth = {
          garment,
          fabric,
          fitScale: 0.92,
          stiffnessScale: 2.25,
          friction: 0.78,
          wetAbsorption: 0.0,
          iterations: 30,
          showClothHeatmap: true,
        };

        const captured = captureSettings(state, TEST_CAMERA);
        expect(captured.physics.solverMode).toBe('nedo-volumetric');
        expect(captured.cloth).toEqual(state.cloth);

        const rawJson: unknown = JSON.parse(serializeSettings(captured));
        const parsed = parseSettings(rawJson, createDefaultState());
        expect(parsed).not.toBeNull();
        expect(parsed?.state.physics.solverMode).toBe('nedo-volumetric');
        expect(parsed?.state.cloth).toEqual(state.cloth);
        expect(parsed?.camera).toEqual(TEST_CAMERA);

        const reCaptured = captureSettings(parsed!.state, parsed!.camera!);
        expect(serializeSettings(reCaptured)).toBe(serializeSettings(captured));
      }
    }
  });

  it('migrates legacy v3.7 JSON snapshots onto a clothed nedo-volumetric session cleanly', () => {
    const active = createDefaultState();
    active.physics.solverMode = 'nedo-volumetric';
    active.cloth = {
      garment: 'bralette',
      fabric: 'compression-lycra',
      fitScale: 0.89,
      stiffnessScale: 1.8,
      friction: 0.7,
      wetAbsorption: 0.9,
      iterations: 20,
      showClothHeatmap: true,
    };

    const legacyDefault = loadGoldenJson('io/default.json');
    const legacyProfile = loadGoldenJson('io/profile.json');

    const parsedDefault = parseSettings(legacyDefault, active);
    expect(parsedDefault).not.toBeNull();
    expect(parsedDefault?.state.cloth).toEqual(createDefaultClothState());
    expect(parsedDefault?.state.physics.solverMode).toBe('spring-heuristic');

    const parsedProfile = parseSettings(legacyProfile, active);
    expect(parsedProfile).not.toBeNull();
    expect(parsedProfile?.state.part).toBe('arm');
    expect(parsedProfile?.state.anatomy.age).toBe(60);
    expect(parsedProfile?.state.cloth).toEqual(createDefaultClothState());
    expect(parsedProfile?.state.physics.solverMode).toBe('spring-heuristic');
  });

  it('migrates legacy # BIOMORPH_META extracted from a v3.7 OBJ header', () => {
    const buffers = createMeshBuffers();
    const legacyMeta = loadGoldenJson('io/profile.json');
    const objText = buildOBJ({
      buffers,
      metaJson: JSON.stringify(legacyMeta),
      part: legacyMeta.part,
      deformed: false,
      normals: true,
      baseName: 'legacy_v37',
    });

    const match = objText.match(/^# BIOMORPH_META:(\{.*\})$/m);
    expect(match?.[1]).toBeDefined();

    const active = createDefaultState();
    active.physics.solverMode = 'nedo-volumetric';
    active.cloth.garment = 'veil-drape';
    active.cloth.fabric = 'silk';

    const parsed = parseSettings(JSON.parse(match![1]!) as unknown, active);
    expect(parsed).not.toBeNull();
    expect(parsed?.state.part).toBe('arm');
    expect(parsed?.state.cloth).toEqual(createDefaultClothState());
    expect(parsed?.state.physics.solverMode).toBe('spring-heuristic');
  });

  it('accepts cloth-only partial patches and preserves unrelated active sections', () => {
    const active = createDefaultState();
    active.part = 'glutes';
    active.anatomy.gender = 0.25;
    active.physics.solverMode = 'nedo-volumetric';

    const clothPatch = parseSettings(
      { cloth: { garment: 'wrap-skirt', fabric: 'heavy-linen', fitScale: 0.96 } },
      active,
    );
    expect(clothPatch).not.toBeNull();
    expect(clothPatch?.state.part).toBe('glutes');
    expect(clothPatch?.state.anatomy.gender).toBe(0.25);
    expect(clothPatch?.state.physics.solverMode).toBe('nedo-volumetric');
    expect(clothPatch?.state.cloth).toEqual({
      ...createDefaultClothState(),
      garment: 'wrap-skirt',
      fabric: 'heavy-linen',
      fitScale: 0.96,
    });

    // Partial non-cloth patch preserves active cloth & solverMode
    const anatomyPatch = parseSettings({ anatomy: { muscle: 0.85 } }, clothPatch!.state);
    expect(anatomyPatch?.state.anatomy.muscle).toBe(0.85);
    expect(anatomyPatch?.state.cloth.garment).toBe('wrap-skirt');
    expect(anatomyPatch?.state.physics.solverMode).toBe('nedo-volumetric');
  });

  it('sanitizes invalid enums, non-finite numbers, arrays, and clamps out-of-range cloth fields', () => {
    const current = createDefaultState();
    current.cloth.garment = 'camisole';
    current.cloth.fabric = 'silk';
    current.physics.solverMode = 'nedo-volumetric';

    const clampedHigh = parseSettings(
      {
        physics: { solverMode: 'invalid-solver', stiffness: 55 },
        cloth: {
          garment: 'ballgown-unknown',
          fabric: 'kevlar',
          fitScale: 99,
          stiffnessScale: 100,
          friction: 9.5,
          wetAbsorption: 3.2,
          iterations: 999,
          showClothHeatmap: 'yes',
          unknownExtraField: 42,
        },
      },
      current,
    );

    expect(clampedHigh).not.toBeNull();
    expect(clampedHigh?.state.physics.stiffness).toBe(55);
    expect(clampedHigh?.state.physics.solverMode).toBe('nedo-volumetric');
    expect(clampedHigh?.state.cloth).toEqual({
      garment: 'camisole',
      fabric: 'silk',
      fitScale: CLOTH_PARAM_RANGES.fitScale.max,
      stiffnessScale: CLOTH_PARAM_RANGES.stiffnessScale.max,
      friction: CLOTH_PARAM_RANGES.friction.max,
      wetAbsorption: CLOTH_PARAM_RANGES.wetAbsorption.max,
      iterations: CLOTH_PARAM_RANGES.iterations.max,
      showClothHeatmap: false,
    });
    expect(Object.prototype.hasOwnProperty.call(clampedHigh!.state.cloth, 'unknownExtraField')).toBe(
      false,
    );

    const clampedLowAndNan = parseSettings(
      {
        physics: { solverMode: 123 },
        cloth: {
          fitScale: 0.01,
          stiffnessScale: -5,
          friction: -1,
          wetAbsorption: -0.2,
          iterations: 12.6,
          showClothHeatmap: true,
        },
      },
      current,
    );

    expect(clampedLowAndNan?.state.physics.solverMode).toBe('nedo-volumetric');
    expect(clampedLowAndNan?.state.cloth).toEqual({
      garment: 'camisole',
      fabric: 'silk',
      fitScale: CLOTH_PARAM_RANGES.fitScale.min,
      stiffnessScale: CLOTH_PARAM_RANGES.stiffnessScale.min,
      friction: CLOTH_PARAM_RANGES.friction.min,
      wetAbsorption: CLOTH_PARAM_RANGES.wetAbsorption.min,
      iterations: 13,
      showClothHeatmap: true,
    });

    const nonFinite = parseSettings(
      {
        cloth: {
          fitScale: Number.NaN,
          stiffnessScale: Number.POSITIVE_INFINITY,
          friction: '0.5',
          wetAbsorption: Number.NEGATIVE_INFINITY,
          iterations: Number.NaN,
        },
      },
      current,
    );
    expect(nonFinite?.state.cloth).toEqual(current.cloth);

    const arraySections = parseSettings({ cloth: ['bralette'], physics: [10] }, current);
    expect(arraySections).not.toBeNull();
    expect(arraySections?.state.cloth).toEqual(current.cloth);
    expect(arraySections?.state.physics).toEqual(current.physics);
  });

  it('rejects prototype pollution, unsafe own keys, and unknown extra keys across JSON-parsed sections and wrapper', () => {
    const current = createDefaultState();
    const maliciousJson = JSON.stringify({
      __proto__: { pollutedSec: true, toString: null },
      constructor: { prototype: { pollutedCtor: true } },
      prototype: { pollutedProp: true },
      hasOwnProperty: null,
      toString: 'bad',
      unknownExtraField: 99,
      anatomy: {
        __proto__: { pollutedSec: true, toString: null },
        constructor: { prototype: { pollutedCtor: true } },
        prototype: { pollutedProp: true },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        muscle: 0.77,
      },
      physics: {
        __proto__: null,
        constructor: { prototype: { pollutedCtor: true } },
        prototype: { pollutedProp: true },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        stiffness: 42,
        solverMode: 'nedo-volumetric',
      },
      fluid: {
        __proto__: { pollutedSec: true },
        constructor: { a: 1 },
        prototype: { b: 2 },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        wetness: 0.35,
      },
      skinOptics: {
        __proto__: { pollutedSec: true },
        constructor: { a: 1 },
        prototype: { b: 2 },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        roughness: 0.31,
      },
      texture: {
        __proto__: { pollutedSec: true },
        constructor: { a: 1 },
        prototype: { b: 2 },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        texMix: 0.4,
      },
      cloth: {
        __proto__: { pollutedSec: true },
        constructor: { a: 1 },
        prototype: { b: 2 },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        garment: 'bralette',
      },
      camera: {
        __proto__: { pollutedSec: true },
        constructor: { a: 1 },
        prototype: { b: 2 },
        hasOwnProperty: null,
        toString: 'bad',
        unknownExtraField: 99,
        theta: 0.5,
        phi: 1.2,
        radius: 3.1,
        target: [0, 0.1, 0],
      },
    });

    const parsedDirect = parseSettings(JSON.parse(maliciousJson) as unknown, current);
    const wrappedJson = `{"__proto__":{"pollutedSec":true},"constructor":{"prototype":{"pollutedCtor":true}},"prototype":{"pollutedProp":true},"settings":${maliciousJson}}`;
    const parsedWrapped = parseSettings(JSON.parse(wrappedJson) as unknown, current);

    for (const parsed of [parsedDirect, parsedWrapped]) {
      expect(parsed).not.toBeNull();
      expect(parsed?.state.anatomy.muscle).toBe(0.77);
      expect(parsed?.state.physics.stiffness).toBe(42);
      expect(parsed?.state.physics.solverMode).toBe('nedo-volumetric');
      expect(parsed?.state.fluid.wetness).toBe(0.35);
      expect(parsed?.state.skinOptics.roughness).toBe(0.31);
      expect(parsed?.state.texture.texMix).toBe(0.4);
      expect(parsed?.state.cloth.garment).toBe('bralette');
      expect(parsed?.camera).toEqual({
        theta: 0.5,
        phi: 1.2,
        radius: 3.1,
        target: [0, 0.1, 0],
      });

      expect(({} as Record<string, unknown>)['pollutedSec']).toBeUndefined();
      expect(({} as Record<string, unknown>)['pollutedCtor']).toBeUndefined();
      expect(({} as Record<string, unknown>)['pollutedProp']).toBeUndefined();

      const targets: object[] = [
        parsed!.state,
        parsed!.state.anatomy,
        parsed!.state.physics,
        parsed!.state.fluid,
        parsed!.state.skinOptics,
        parsed!.state.texture,
        parsed!.state.cloth,
        parsed!.camera!,
      ];
      for (const obj of targets) {
        expect(Object.getPrototypeOf(obj)).toBe(Object.prototype);
        for (const forbidden of [
          '__proto__',
          'constructor',
          'prototype',
          'hasOwnProperty',
          'toString',
          'unknownExtraField',
        ]) {
          expect(Object.prototype.hasOwnProperty.call(obj, forbidden)).toBe(false);
        }
        expect((obj as Record<string, unknown>)['pollutedSec']).toBeUndefined();
        expect(() => String(obj)).not.toThrow();
      }

      const recaptured = captureSettings(parsed!.state, parsed!.camera ?? TEST_CAMERA);
      for (const section of [
        recaptured.anatomy,
        recaptured.physics,
        recaptured.fluid,
        recaptured.skinOptics,
        recaptured.texture,
        recaptured.cloth!,
      ]) {
        const keys = Object.keys(section);
        for (const forbidden of [
          '__proto__',
          'constructor',
          'prototype',
          'hasOwnProperty',
          'toString',
          'unknownExtraField',
        ]) {
          expect(keys).not.toContain(forbidden);
        }
      }
    }
  });

  it('ignores inherited prototype properties across top-level, settings wrapper, app/version, and section objects', () => {
    const active = createDefaultState();
    active.physics.solverMode = 'nedo-volumetric';
    active.cloth.garment = 'camisole';
    active.cloth.fabric = 'silk';

    expect(parseSettings(Object.create({ cloth: { garment: 'bralette' } }), active)).toBeNull();
    expect(
      parseSettings({ settings: Object.create({ cloth: { garment: 'bralette' } }) }, active),
    ).toBeNull();

    const inheritedSnapshotFlag = Object.assign(
      Object.create({ app: 'BioMorph3D', version: 'v3.7' }),
      { anatomy: { muscle: 0.8 } },
    );
    const flagParsed = parseSettings(inheritedSnapshotFlag, active);
    expect(flagParsed).not.toBeNull();
    expect(flagParsed?.state.anatomy.muscle).toBe(0.8);
    expect(flagParsed?.state.cloth).toEqual(active.cloth);
    expect(flagParsed?.state.physics.solverMode).toBe('nedo-volumetric');

    const inheritedSections = Object.assign(
      Object.create({ part: 'arm', viewMode: 'wireframe' }),
      {
        anatomy: Object.create({ muscle: 0.99, gender: 0.1, age: 65 }),
        physics: Object.create({ stiffness: 99, solverMode: 'spring-heuristic' }),
        fluid: Object.create({ type: 'oil', wetness: 0.99 }),
        skinOptics: Object.create({ roughness: 0.11 }),
        texture: Object.create({ preset: 'vascular', texMix: 0.1, baseHex: '#000000' }),
        cloth: Object.create({ garment: 'bralette', fabric: 'heavy-linen', fitScale: 0.9 }),
        camera: Object.create({ theta: 1, phi: 1, radius: 2, target: [1, 2, 3] }),
      },
    );
    const parsedInherited = parseSettings(inheritedSections, active);
    expect(parsedInherited).not.toBeNull();
    expect(parsedInherited?.state).toEqual(active);
    expect(parsedInherited?.camera).toBeUndefined();
  });

  it('treats wrapped snapshots with outer app or version as full snapshots resetting cloth and solverMode', () => {
    const active = createDefaultState();
    active.physics.solverMode = 'nedo-volumetric';
    active.cloth.garment = 'bralette';
    active.cloth.fabric = 'silk';
    active.cloth.fitScale = 0.91;

    const wrappedBoth = parseSettings(
      {
        app: 'BioMorph3D',
        version: 'v3.7',
        settings: { part: 'arm', anatomy: { muscle: 0.8 } },
      },
      active,
    );
    expect(wrappedBoth).not.toBeNull();
    expect(wrappedBoth?.state.part).toBe('arm');
    expect(wrappedBoth?.state.anatomy.muscle).toBe(0.8);
    expect(wrappedBoth?.state.cloth).toEqual(createDefaultClothState());
    expect(wrappedBoth?.state.physics.solverMode).toBe('spring-heuristic');

    const wrappedVersionOnly = parseSettings(
      {
        version: 'v3.7',
        settings: { part: 'head', physics: { gravity: 1.25 } },
      },
      active,
    );
    expect(wrappedVersionOnly).not.toBeNull();
    expect(wrappedVersionOnly?.state.part).toBe('head');
    expect(wrappedVersionOnly?.state.physics.gravity).toBe(1.25);
    expect(wrappedVersionOnly?.state.cloth).toEqual(createDefaultClothState());
    expect(wrappedVersionOnly?.state.physics.solverMode).toBe('spring-heuristic');
  });
});
