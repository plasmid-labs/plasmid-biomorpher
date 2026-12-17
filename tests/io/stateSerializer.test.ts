import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  captureSettings,
  parseSettings,
  serializeSettings,
  slugify,
  type StudioSettings,
} from '../../src/io/stateSerializer';
import {
  createDefaultState,
  STUDIO_VERSION,
  type CameraSettings,
} from '../../src/state/studioState';

const root = join(__dirname, '..', '..');

function loadGoldenJson(relPath: string): string {
  return readFileSync(join(root, 'tests/fixtures/golden', relPath), 'utf8');
}

describe('stateSerializer', () => {
  it('slugifies names identically to index.html v3.7', () => {
    expect(slugify('My Profile! #1')).toBe('my_profile_1');
    expect(slugify('  ___Hello---World___  ')).toBe('hello_world');
    expect(slugify('')).toBe('biomorph');
    expect(slugify(undefined)).toBe('biomorph');
    expect(slugify('---')).toBe('biomorph');
    expect(slugify('a'.repeat(60))).toBe('a'.repeat(48));
  });

  it('produces byte-identical settings JSON for golden io/default.json', () => {
    const goldenText = loadGoldenJson('io/default.json');
    const goldenObj = JSON.parse(goldenText) as StudioSettings;
    const defaults = createDefaultState();

    const captured = captureSettings(defaults, goldenObj.camera);
    expect(captured.version).toBe(STUDIO_VERSION);
    // scripts/golden.mjs appends a trailing newline when writing io/*.json.
    expect(`${serializeSettings({ ...captured, version: 'v3.7' })}\n`).toBe(goldenText);
  });

  it('produces byte-identical settings JSON for golden io/profile.json via parseSettings', () => {
    const defaultText = loadGoldenJson('io/default.json');
    const defaultObj = JSON.parse(defaultText) as StudioSettings;
    const profileText = loadGoldenJson('io/profile.json');

    const defaults = createDefaultState();
    const parsed = parseSettings(
      {
        part: 'arm',
        anatomy: { gender: 1, chestVolume: 1.4, muscle: 0.8, age: 60 },
        fluid: { type: 'oil', wetness: 0.4 },
        camera: defaultObj.camera,
      },
      defaults,
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.camera).toEqual(defaultObj.camera);
    const captured = captureSettings(parsed!.state, parsed!.camera!);
    expect(captured.version).toBe(STUDIO_VERSION);
    expect(`${serializeSettings({ ...captured, version: 'v3.7' })}\n`).toBe(profileText);
  });

  it('round-trips capture -> parse -> capture as identity', () => {
    const profileObj = JSON.parse(loadGoldenJson('io/profile.json')) as StudioSettings;
    const parsed = parseSettings(profileObj, createDefaultState());
    expect(parsed).not.toBeNull();

    const reCaptured = captureSettings(parsed!.state, parsed!.camera!);
    expect(reCaptured.version).toBe(STUDIO_VERSION);
    expect(serializeSettings({ ...reCaptured, version: 'v3.7' })).toBe(
      serializeSettings(profileObj),
    );
    const reParsed = parseSettings(reCaptured, createDefaultState());
    expect(reParsed).not.toBeNull();
    expect(serializeSettings(captureSettings(reParsed!.state, reParsed!.camera!))).toBe(
      serializeSettings(reCaptured),
    );
  });

  it('returns null for invalid inputs and missing required sections', () => {
    const current = createDefaultState();
    expect(parseSettings(null, current)).toBeNull();
    expect(parseSettings(undefined, current)).toBeNull();
    expect(parseSettings('string', current)).toBeNull();
    expect(parseSettings(42, current)).toBeNull();
    expect(parseSettings([], current)).toBeNull();
    expect(parseSettings({}, current)).toBeNull();
    expect(parseSettings({ part: 'arm', viewMode: 'heatmap' }, current)).toBeNull();
    expect(parseSettings({ settings: { part: 'arm' } }, current)).toBeNull();
  });

  it('supports settings wrapper and applies validation rules exactly', () => {
    const current = createDefaultState();
    const cam: CameraSettings = { theta: 0.1, phi: 1.2, radius: 3.5, target: [0, 0.1, 0] };

    const parsed = parseSettings(
      {
        settings: {
          part: 'invalid-part',
          viewMode: 'invalid-mode',
          anatomy: { gender: 2.5, age: 88.6 },
          texture: { preset: '', texMix: 0.5, baseHex: '#112233' },
          camera: { theta: 0.73, phi: Number.NaN, radius: 3.1, target: [0.05, 0.2, -0.1] },
        },
      },
      current,
      cam,
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.state.part).toBe('torso');
    expect(parsed?.state.viewMode).toBe('anatomical');
    expect(parsed?.state.anatomy.gender).toBe(1);
    expect(parsed?.state.anatomy.age).toBe(75);
    expect(parsed?.state.texture.preset).toBe('clean');
    expect(parsed?.state.texture.texMix).toBe(0.5);
    expect(parsed?.state.texture.baseHex).toBe('#112233');
    expect(parsed?.camera).toEqual({
      theta: 0.73,
      phi: 1.2,
      radius: 3.1,
      target: [0.05, 0.2, -0.1],
    });
  });

  it('clamps gender and rounds/clamps age with v3.7 fallbacks', () => {
    const current = createDefaultState();

    const low = parseSettings({ anatomy: { gender: -0.5, age: 12.2 } }, current);
    expect(low?.state.anatomy.gender).toBe(0);
    expect(low?.state.anatomy.age).toBe(18);

    const fallback = parseSettings({ anatomy: { gender: Number.NaN, age: 0 } }, current);
    expect(fallback?.state.anatomy.gender).toBe(0);
    expect(fallback?.state.anatomy.age).toBe(26);

    const validView = parseSettings(
      { part: 'glutes', viewMode: 'wireframe', physics: { stiffness: 45 } },
      current,
    );
    expect(validView?.state.part).toBe('glutes');
    expect(validView?.state.viewMode).toBe('wireframe');
    expect(validView?.state.physics.stiffness).toBe(45);
    expect(validView?.state.physics.damping).toBe(current.physics.damping);
  });

  it('rejects non-finite camera fields when no currentCamera is provided', () => {
    const current = createDefaultState();

    const badTarget = parseSettings(
      { physics: { gravity: 1 }, camera: { theta: 0, phi: 1.5, radius: 3.6, target: [0, 0] } },
      current,
    );
    expect(badTarget?.camera).toBeUndefined();

    const infRadius = parseSettings(
      {
        physics: { gravity: 1 },
        camera: { theta: 0, phi: 1.5, radius: Number.POSITIVE_INFINITY, target: [0, 0, 0] },
      },
      current,
    );
    expect(infRadius?.camera).toBeUndefined();
  });

  it('does not mutate the input current state', () => {
    const current = createDefaultState();
    const parsed = parseSettings({ part: 'head', anatomy: { gender: 0, age: 40 } }, current);
    expect(parsed?.state.part).toBe('head');
    expect(current.part).toBe('torso');
    expect(current.anatomy.gender).toBe(0.5);
    expect(current.anatomy.age).toBe(26);
  });
});
