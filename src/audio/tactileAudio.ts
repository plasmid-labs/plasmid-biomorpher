import { clamp } from '../core/math';

export interface ToneMembraneSynthLike {
  volume: { value: number };
  toDestination(): ToneMembraneSynthLike;
  triggerAttackRelease(freq: number, duration: string, time: undefined, velocity: number): void;
}

export interface ToneFilterLike {
  frequency: { value: number };
  toDestination(): ToneFilterLike;
}

export interface ToneNoiseSynthLike {
  volume: { value: number };
  connect(node: ToneFilterLike): ToneNoiseSynthLike;
  triggerAttackRelease(duration: string, time: undefined, velocity: number): void;
}

export interface ToneBackend {
  start(): unknown;
  MembraneSynth: new (opts: Record<string, unknown>) => ToneMembraneSynthLike;
  Filter: new (freq: number, type: string) => ToneFilterLike;
  NoiseSynth: new (opts: Record<string, unknown>) => ToneNoiseSynthLike;
}

export interface TactileAudioTriggerParams {
  readonly audioEnabled: boolean;
  readonly stiffness: number;
  readonly wetness: number;
}

export interface CreateTactileAudioOptions {
  getTone?: () => ToneBackend | undefined;
  now?: () => number;
}

export interface TactileAudioController {
  initAudio(audioEnabled: boolean): boolean;
  triggerTactileAudio(intensity: number, params: TactileAudioTriggerParams): void;
  triggerClothRustle(intensity: number, audioEnabled: boolean, wetness?: number): void;
  isReady(): boolean;
}

const AUDIO_COOLDOWN_MS = 75;

function defaultGetTone(): ToneBackend | undefined {
  return (globalThis as unknown as { Tone?: ToneBackend }).Tone;
}

function defaultNow(): number {
  return performance.now();
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> & { catch: (onRejected: () => void) => unknown } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'catch' in value &&
    typeof (value as { catch?: unknown }).catch === 'function'
  );
}

/**
 * Creates a procedural viscoelastic tactile & bio-fluid audio engine backed by Tone.js.
 */
export function createTactileAudio(options?: CreateTactileAudioOptions): TactileAudioController {
  const getTone = options?.getTone ?? defaultGetTone;
  const now = options?.now ?? defaultNow;

  let audioReady = false;
  let thumpSynth: ToneMembraneSynthLike | null = null;
  let squishNoise: ToneNoiseSynthLike | null = null;
  let squishFilter: ToneFilterLike | null = null;
  let lastAudioTrigger = -Infinity;

  function initAudio(audioEnabled: boolean): boolean {
    if (audioReady) return true;
    if (!audioEnabled) return false;
    const tone = getTone();
    if (!tone) return false;

    try {
      const startResult = tone.start();
      if (isPromiseLike(startResult)) {
        startResult.catch(() => {
          audioReady = false;
        });
      }

      thumpSynth = new tone.MembraneSynth({
        pitchDecay: 0.04,
        octaves: 2.2,
        oscillator: { type: 'sine' },
        envelope: { attack: 0.004, decay: 0.14, sustain: 0.0, release: 0.16 },
      }).toDestination();
      thumpSynth.volume.value = -16;

      squishFilter = new tone.Filter(520, 'bandpass').toDestination();
      squishNoise = new tone.NoiseSynth({
        noise: { type: 'pink' },
        envelope: { attack: 0.01, decay: 0.08, sustain: 0.0, release: 0.06 },
      }).connect(squishFilter);
      squishNoise.volume.value = -24;

      audioReady = true;
    } catch {
      audioReady = false;
      thumpSynth = null;
      squishNoise = null;
      squishFilter = null;
    }

    return audioReady;
  }

  function triggerTactileAudio(intensity: number, params: TactileAudioTriggerParams): void {
    if (!params.audioEnabled) return;
    const currentTime = now();
    if (currentTime - lastAudioTrigger < AUDIO_COOLDOWN_MS) return;
    lastAudioTrigger = currentTime;

    if (!audioReady) initAudio(params.audioEnabled);
    if (!audioReady || !thumpSynth) return;

    try {
      const clampedI = clamp(intensity, 0.08, 1.0);
      const stiffnessFactor = clamp(params.stiffness / 90, 0.1, 1.0);
      const freq = 58 + stiffnessFactor * 54 + clampedI * 22;
      thumpSynth.triggerAttackRelease(freq, '16n', undefined, clampedI * 0.45);
      if (params.wetness > 0.12 && squishNoise && squishFilter) {
        squishFilter.frequency.value = 380 + params.wetness * 820;
        squishNoise.triggerAttackRelease('32n', undefined, clampedI * params.wetness * 0.4);
      }
    } catch {
      // Ignore non-critical audio scheduling contention
    }
  }

  function triggerClothRustle(intensity: number, audioEnabled: boolean, wetness = 0): void {
    if (!audioEnabled) return;
    const currentTime = now();
    if (currentTime - lastAudioTrigger < AUDIO_COOLDOWN_MS) return;
    lastAudioTrigger = currentTime;

    if (!audioReady) initAudio(audioEnabled);
    if (!audioReady || !squishNoise || !squishFilter) return;

    try {
      const clampedI = clamp(intensity, 0.05, 0.9);
      squishFilter.frequency.value = lerpFilterFreq(wetness);
      squishNoise.triggerAttackRelease('64n', undefined, clampedI * 0.22);
    } catch {
      // Ignore non-critical audio scheduling contention
    }
  }

  function lerpFilterFreq(wetness: number): number {
    return 1450 - clamp(wetness, 0, 1) * 750;
  }

  function isReady(): boolean {
    return audioReady;
  }

  return {
    initAudio,
    triggerTactileAudio,
    triggerClothRustle,
    isReady,
  };
}
