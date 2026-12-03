// Simulation and skin optics presets ported verbatim from index.html (§12/§16, L3840–L3864).
import type { AnatomyState, PhysicsState, SkinOpticsState } from './studioState';

export type SimPresetId = 'athletic-f' | 'curvy-f' | 'muscular-m' | 'soft-tissue';

export type SimPreset = {
  anatomy: AnatomyState;
  physics: PhysicsState;
};

export type OpticsPresetId = 'natural' | 'macro' | 'sss' | 'dewy';

export const SIM_PRESETS: Readonly<Record<SimPresetId, Readonly<SimPreset>>> = {
  'athletic-f': {
    anatomy: { gender: 0.06, chestVolume: 0.92, breastSpacing: 0.48, breastPtosis: 0.22, breastAsymmetry: 0, chestOffsetX: 0, breastShape: 'round', pecShape: 'athletic', muscle: 0.74, fat: 0.16, girth: 0.98, age: 24 },
    physics: { stiffness: 46, damping: 0.28, poisson: 0.46, gravity: 1, radius: 0.22, force: 0.7 },
  },
  'curvy-f': {
    anatomy: { gender: 0.0, chestVolume: 1.55, breastSpacing: 0.36, breastPtosis: 0.58, breastAsymmetry: 0.04, chestOffsetX: 0, breastShape: 'teardrop', pecShape: 'athletic', muscle: 0.30, fat: 0.66, girth: 1.10, age: 31 },
    physics: { stiffness: 16, damping: 0.18, poisson: 0.49, gravity: 1.05, radius: 0.28, force: 0.75 },
  },
  'muscular-m': {
    anatomy: { gender: 1.0, chestVolume: 1.20, breastSpacing: 0.5, breastPtosis: 0.2, breastAsymmetry: 0, chestOffsetX: 0, breastShape: 'teardrop', pecShape: 'sculpted', muscle: 0.90, fat: 0.14, girth: 1.14, age: 27 },
    physics: { stiffness: 64, damping: 0.34, poisson: 0.42, gravity: 1, radius: 0.22, force: 0.8 },
  },
  'soft-tissue': {
    anatomy: { gender: 0.12, chestVolume: 1.35, breastSpacing: 0.40, breastPtosis: 0.70, breastAsymmetry: 0.06, chestOffsetX: 0, breastShape: 'bell', pecShape: 'lean', muscle: 0.20, fat: 0.84, girth: 1.20, age: 38 },
    physics: { stiffness: 10, damping: 0.16, poisson: 0.49, gravity: 1.15, radius: 0.32, force: 0.85 },
  },
};

export const OPTICS_PRESETS: Readonly<Record<OpticsPresetId, Readonly<SkinOpticsState>>> = {
  natural: { sssStrength: 0.78, poreDepth: 0.55, poreScale: 1.0, sebumSpec: 0.72, roughness: 0.46, vellusSheen: 0.40 },
  macro: { sssStrength: 0.64, poreDepth: 1.18, poreScale: 1.75, sebumSpec: 0.58, roughness: 0.52, vellusSheen: 0.30 },
  sss: { sssStrength: 1.28, poreDepth: 0.32, poreScale: 0.85, sebumSpec: 0.50, roughness: 0.38, vellusSheen: 0.22 },
  dewy: { sssStrength: 0.88, poreDepth: 0.42, poreScale: 1.05, sebumSpec: 1.28, roughness: 0.24, vellusSheen: 0.62 },
};
