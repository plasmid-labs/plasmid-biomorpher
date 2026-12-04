import { describe, expect, it, vi } from 'vitest';
import {
  createTactileAudio,
  type ToneBackend,
  type ToneFilterLike,
  type ToneMembraneSynthLike,
  type ToneNoiseSynthLike,
} from '../../src/audio/tactileAudio';

interface MockToneContext {
  backend: ToneBackend;
  startSpy: ReturnType<typeof vi.fn>;
  membraneOpts: Record<string, unknown>[];
  noiseOpts: Record<string, unknown>[];
  filterArgs: Array<[number, string]>;
  membraneSynth: ToneMembraneSynthLike & {
    triggerAttackRelease: ReturnType<typeof vi.fn>;
    toDestination: ReturnType<typeof vi.fn>;
  };
  filterNode: ToneFilterLike & {
    toDestination: ReturnType<typeof vi.fn>;
  };
  noiseSynth: ToneNoiseSynthLike & {
    connect: ReturnType<typeof vi.fn>;
    triggerAttackRelease: ReturnType<typeof vi.fn>;
  };
}

function createMockTone(startImpl: () => unknown = () => Promise.resolve()): MockToneContext {
  const startSpy = vi.fn(startImpl);
  const membraneOpts: Record<string, unknown>[] = [];
  const noiseOpts: Record<string, unknown>[] = [];
  const filterArgs: Array<[number, string]> = [];

  const membraneSynth: MockToneContext['membraneSynth'] = {
    volume: { value: 0 },
    toDestination: vi.fn(),
    triggerAttackRelease: vi.fn(),
  };
  membraneSynth.toDestination.mockReturnValue(membraneSynth);

  const filterNode: MockToneContext['filterNode'] = {
    frequency: { value: 0 },
    toDestination: vi.fn(),
  };
  filterNode.toDestination.mockReturnValue(filterNode);

  const noiseSynth: MockToneContext['noiseSynth'] = {
    volume: { value: 0 },
    connect: vi.fn(),
    triggerAttackRelease: vi.fn(),
  };
  noiseSynth.connect.mockReturnValue(noiseSynth);

  const backend: ToneBackend = {
    start: startSpy,
    MembraneSynth: class implements ToneMembraneSynthLike {
      volume = membraneSynth.volume;
      toDestination = membraneSynth.toDestination;
      triggerAttackRelease = membraneSynth.triggerAttackRelease;
      constructor(opts: Record<string, unknown>) {
        membraneOpts.push(opts);
        return membraneSynth;
      }
    },
    Filter: class implements ToneFilterLike {
      frequency = filterNode.frequency;
      toDestination = filterNode.toDestination;
      constructor(freq: number, type: string) {
        filterArgs.push([freq, type]);
        return filterNode;
      }
    },
    NoiseSynth: class implements ToneNoiseSynthLike {
      volume = noiseSynth.volume;
      connect = noiseSynth.connect;
      triggerAttackRelease = noiseSynth.triggerAttackRelease;
      constructor(opts: Record<string, unknown>) {
        noiseOpts.push(opts);
        return noiseSynth;
      }
    },
  };

  return {
    backend,
    startSpy,
    membraneOpts,
    noiseOpts,
    filterArgs,
    membraneSynth,
    filterNode,
    noiseSynth,
  };
}

describe('createTactileAudio', () => {
  it('is a no-op when audio is disabled', () => {
    const mock = createMockTone();
    const audio = createTactileAudio({ getTone: () => mock.backend, now: () => 100 });

    expect(audio.initAudio(false)).toBe(false);
    expect(audio.isReady()).toBe(false);

    audio.triggerTactileAudio(0.6, { audioEnabled: false, stiffness: 28, wetness: 0.5 });

    expect(mock.startSpy).not.toHaveBeenCalled();
    expect(mock.membraneSynth.triggerAttackRelease).not.toHaveBeenCalled();
    expect(mock.noiseSynth.triggerAttackRelease).not.toHaveBeenCalled();
    expect(audio.isReady()).toBe(false);
  });

  it('lazily initializes ToneBackend on first trigger and sets exact node parameters', () => {
    const mock = createMockTone();
    const audio = createTactileAudio({ getTone: () => mock.backend, now: () => 200 });

    expect(audio.isReady()).toBe(false);

    audio.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0 });

    expect(audio.isReady()).toBe(true);
    expect(mock.startSpy).toHaveBeenCalledTimes(1);
    expect(mock.membraneSynth.toDestination).toHaveBeenCalledTimes(1);
    expect(mock.membraneSynth.volume.value).toBe(-16);
    expect(mock.filterArgs).toEqual([[520, 'bandpass']]);
    expect(mock.filterNode.toDestination).toHaveBeenCalledTimes(1);
    expect(mock.noiseSynth.connect).toHaveBeenCalledWith(mock.filterNode);
    expect(mock.noiseSynth.volume.value).toBe(-24);
    expect(mock.membraneSynth.triggerAttackRelease).toHaveBeenCalledTimes(1);
  });

  it('enforces 75 ms cooldown gating between triggers', () => {
    const mock = createMockTone();
    let clock = 0;
    const audio = createTactileAudio({ getTone: () => mock.backend, now: () => clock });

    audio.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0 });
    clock = 50;
    audio.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0 });
    clock = 74;
    audio.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0 });
    expect(mock.membraneSynth.triggerAttackRelease).toHaveBeenCalledTimes(1);

    clock = 75;
    audio.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0 });
    expect(mock.membraneSynth.triggerAttackRelease).toHaveBeenCalledTimes(2);
  });

  it('computes stiffness frequency formula and gates squish noise on wetness > 0.12', () => {
    const mock = createMockTone();
    let clock = 100;
    const audio = createTactileAudio({ getTone: () => mock.backend, now: () => clock });

    // Boundary wetness = 0.12 should NOT trigger squish noise
    audio.triggerTactileAudio(0.02, { audioEnabled: true, stiffness: 0, wetness: 0.12 });
    expect(mock.membraneSynth.triggerAttackRelease).toHaveBeenLastCalledWith(
      58 + 0.1 * 54 + 0.08 * 22,
      '16n',
      undefined,
      0.08 * 0.45,
    );
    expect(mock.noiseSynth.triggerAttackRelease).not.toHaveBeenCalled();

    // Wetness > 0.12 should update bandpass filter frequency and trigger squish noise
    clock += 100;
    audio.triggerTactileAudio(1.4, { audioEnabled: true, stiffness: 45, wetness: 0.65 });
    expect(mock.membraneSynth.triggerAttackRelease).toHaveBeenLastCalledWith(
      58 + 0.5 * 54 + 1.0 * 22,
      '16n',
      undefined,
      1.0 * 0.45,
    );
    expect(mock.filterNode.frequency.value).toBeCloseTo(380 + 0.65 * 820, 10);
    expect(mock.noiseSynth.triggerAttackRelease).toHaveBeenCalledWith(
      '32n',
      undefined,
      1.0 * 0.65 * 0.4,
    );
  });

  it('handles Tone.start() throwing synchronously or rejecting asynchronously', async () => {
    const throwingTone = createMockTone(() => {
      throw new Error('autoplay blocked');
    });
    const audioThrow = createTactileAudio({ getTone: () => throwingTone.backend, now: () => 100 });

    expect(audioThrow.initAudio(true)).toBe(false);
    expect(audioThrow.isReady()).toBe(false);
    expect(() =>
      audioThrow.triggerTactileAudio(0.5, { audioEnabled: true, stiffness: 28, wetness: 0.5 }),
    ).not.toThrow();

    const rejectingTone = createMockTone(() => Promise.reject(new Error('context suspended')));
    const audioReject = createTactileAudio({ getTone: () => rejectingTone.backend, now: () => 100 });

    audioReject.initAudio(true);
    await Promise.resolve();
    expect(audioReject.isReady()).toBe(false);
  });
});
