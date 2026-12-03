// Parametric human anatomy evaluator dispatcher (index.html §7, L1612–1642).
import { clamp, smoothstep } from '../core/math';
import type { AnatomyState, PartId } from '../state/studioState';
import { evaluateArm, evaluateGlutes, evaluateHead, evaluateLeg } from './limbsAndHead';
import { evaluateTorso } from './torso';

export interface AnatomySample {
  x: number;
  y: number;
  z: number;
  compliance: number;
  shadeMod: number;
  areolaMask: number;
  chestSide: -1 | 0 | 1;
}

export interface AnatomyEvalContext {
  readonly u: number;
  readonly theta: number;
  readonly anatomy: Readonly<AnatomyState>;
  readonly g: number;
  readonly fem: number;
  readonly mus: number;
  readonly fat: number;
  readonly girth: number;
  readonly ageNorm: number;
  readonly ageW: number;
  readonly sinT: number;
  readonly cosT: number;
  readonly absSinT: number;
  readonly frontMask: number;
  readonly backMask: number;
  readonly capFactor: number;
}

export function evaluateAnatomy(
  u: number,
  theta: number,
  part: PartId,
  anatomy: Readonly<AnatomyState>,
): AnatomySample {
  const g = anatomy.gender; // 0.0 Feminine -> 1.0 Masculine
  const fem = 1.0 - g;
  const mus = anatomy.muscle;
  const fat = anatomy.fat;
  const girth = anatomy.girth;
  const ageNorm = clamp((anatomy.age - 18) / 57, 0, 1);
  // Age-driven limb/head/glute laxity: zero at the default age 26, full at 75.
  const ageW = clamp((anatomy.age - 26) / 49, 0, 1);

  const rawSinT = Math.sin(theta);
  const sinT = Math.abs(rawSinT) < 1e-12 ? 0 : rawSinT;
  // Clamp both trig terms: cos(3PI/2) and cos(5PI/2) differ in sign at ~1e-16, which
  // would let only one lateral column pass `cosT > 0.0` gates and break L/R mirror symmetry.
  const rawCosT = Math.cos(theta);
  const cosT = Math.abs(rawCosT) < 1e-12 ? 0 : rawCosT; // +1 anterior (+Z), -1 posterior (-Z)
  const absSinT = Math.abs(sinT);
  const frontMask = smoothstep(-0.18, 0.45, cosT);
  const backMask = smoothstep(-0.18, 0.45, -cosT);

  // Watertight rounded pole closures at u = 0 and u = 1
  const capBot = smoothstep(0.0, 0.055, u);
  const capTop = smoothstep(1.0, 0.945, u);
  const capFactor = Math.pow(capBot * capTop, 0.42);

  const ctx: AnatomyEvalContext = {
    u,
    theta,
    anatomy,
    g,
    fem,
    mus,
    fat,
    girth,
    ageNorm,
    ageW,
    sinT,
    cosT,
    absSinT,
    frontMask,
    backMask,
    capFactor,
  };

  switch (part) {
    case 'torso':
      return evaluateTorso(ctx);
    case 'arm':
      return evaluateArm(ctx);
    case 'leg':
      return evaluateLeg(ctx);
    case 'head':
      return evaluateHead(ctx);
    case 'glutes':
      return evaluateGlutes(ctx);
  }
}
