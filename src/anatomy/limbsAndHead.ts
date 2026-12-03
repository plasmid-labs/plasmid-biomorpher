// Parametric arm, leg, head/neck and glutes evaluators (index.html §7, L1925–2012).
import { clamp, gaussian, lerp, smoothstep } from '../core/math';
import type { AnatomyEvalContext, AnatomySample } from './evaluator';

export function evaluateArm(ctx: Readonly<AnatomyEvalContext>): AnatomySample {
  const { u, g, mus, fat, girth, ageW, sinT, cosT, absSinT, frontMask, backMask, capFactor } = ctx;

  const height = 1.44;
  const y = (u - 0.5) * height;
  const deltoidCap = (0.052 + 0.042 * mus + 0.024 * g) * gaussian(u - 0.82, 0.11);
  // Age: slightly softer muscle definition plus posterior upper-arm (triceps) laxity
  const bicepBelly = (0.030 + 0.044 * mus + 0.020 * fat) * gaussian(u - 0.62, 0.13) * frontMask * (1.0 - 0.12 * ageW);
  const tricepBelly = (0.024 + 0.038 * mus + 0.024 * fat) * gaussian(u - 0.64, 0.14) * backMask * (1.0 - 0.12 * ageW);
  const tricepLax = 0.007 * ageW * gaussian(u - 0.56, 0.13) * backMask;
  const elbowJoint = -0.018 * gaussian(u - 0.45, 0.055);
  const forearmBelly = (0.022 + 0.026 * mus + 0.014 * fat) * gaussian(u - 0.33, 0.11);
  const wristTaper = lerp(0.54, 1.0, smoothstep(0.04, 0.36, u));

  const rBase = (0.142 + 0.018 * g + 0.032 * fat + deltoidCap + elbowJoint + forearmBelly) * wristTaper * girth;
  const rx = rBase * (1.0 + 0.06 * absSinT);
  const rz = (rBase + bicepBelly + tricepBelly + tricepLax) * 0.96;

  const x = rx * sinT * capFactor;
  const z = rz * cosT * capFactor;
  const compliance = clamp(0.28 + 0.42 * fat + 0.25 * (bicepBelly + tricepBelly) * 6.0, 0.20, 0.95);

  return { x, y, z, compliance, shadeMod: 0.0, areolaMask: 0.0, chestSide: 0 };
}

export function evaluateLeg(ctx: Readonly<AnatomyEvalContext>): AnatomySample {
  const { u, fem, mus, fat, girth, ageW, sinT, cosT, frontMask, backMask, capFactor } = ctx;

  const height = 1.56;
  const y = (u - 0.5) * height;
  const thighSweep = (0.092 + 0.036 * fem + 0.056 * fat + 0.048 * mus) * gaussian(u - 0.76, 0.20);
  const quadRidge = (0.022 + 0.038 * mus) * gaussian(u - 0.68, 0.16) * frontMask;
  const hamstring = (0.018 + 0.030 * mus + 0.024 * fat) * gaussian(u - 0.70, 0.16) * backMask;
  const kneeCap = 0.016 * gaussian(u - 0.47, 0.045) * frontMask - 0.022 * gaussian(u - 0.47, 0.055) * backMask;
  const calfGastroc = (0.032 + 0.042 * mus + 0.018 * fat) * gaussian(u - 0.29, 0.105) * backMask;
  const ankleTaper = lerp(0.46, 1.0, smoothstep(0.03, 0.26, u));

  const rx = (0.155 + thighSweep * 0.92 + 0.022 * calfGastroc) * ankleTaper * girth;
  // Age: posterior thigh softening, knee fullness, slightly softer quadriceps ridge
  const legAge = ageW * (0.007 * gaussian(u - 0.72, 0.17) * backMask + 0.006 * gaussian(u - 0.47, 0.06) - 0.004 * gaussian(u - 0.68, 0.16) * frontMask);
  const rz = (0.155 + thighSweep + quadRidge + hamstring + kneeCap + calfGastroc + legAge) * ankleTaper * girth;

  const x = rx * sinT * capFactor;
  const z = rz * cosT * capFactor;
  const compliance = clamp(0.26 + 0.46 * fat + 0.25 * smoothstep(0.50, 0.85, u), 0.20, 1.05);

  return { x, y, z, compliance, shadeMod: 0.0, areolaMask: 0.0, chestSide: 0 };
}

export function evaluateHead(ctx: Readonly<AnatomyEvalContext>): AnatomySample {
  const { u, g, fem, mus, fat, girth, ageW, sinT, cosT, absSinT, frontMask, backMask, capFactor } = ctx;

  let x = 0;
  const height = 1.18;
  const y = (u - 0.5) * height;
  const neckCol = smoothstep(0.36, 0.10, u);
  const craniumDome = gaussian(u - 0.66, 0.24);
  const jawWidth = (0.022 * g - 0.014 * fem) * gaussian(u - 0.37, 0.085);
  const cheekBone = (0.018 + 0.014 * fat) * gaussian(u - 0.54, 0.075) * smoothstep(0.15, 0.72, absSinT) * frontMask;
  // Preserves index.html L1969 order: `x` is still 0 when `noseBridge` is evaluated (`gaussian(0, 0.032) === 1`).
  const noseBridge = 0.046 * gaussian(x, 0.032) * gaussian(u - 0.53, 0.068) * smoothstep(0.75, 0.98, cosT);
  const browRidge = (0.010 + 0.012 * g) * gaussian(u - 0.64, 0.042) * frontMask;
  const chinProj = (0.026 + 0.014 * g) * gaussian(u - 0.34, 0.052) * smoothstep(0.60, 0.98, cosT);

  // Neck muscle (sternocleidomastoid anterolateral, trapezius posterior), zero at the default muscle 0.42.
  const neckBand = gaussian(u - 0.20, 0.10);
  const scmProfile = neckBand * smoothstep(0.25, 0.80, absSinT) * smoothstep(-0.10, 0.60, cosT);
  const trapProfile = neckBand * (0.35 + 0.65 * smoothstep(0.10, 0.70, absSinT)) * backMask;
  const neckMuscle = (mus - 0.42) * (0.014 * scmProfile + 0.020 * trapProfile);
  // Age: jowl fullness at the jaw line, submental fullness and frontal neck laxity
  const jowl = 0.008 * ageW * gaussian(u - 0.39, 0.045) * smoothstep(0.30, 0.80, absSinT) * frontMask;
  const submental = 0.006 * ageW * gaussian(u - 0.31, 0.05) * smoothstep(0.55, 0.95, cosT);
  const neckLaxFront = 0.006 * ageW * gaussian(u - 0.20, 0.10) * smoothstep(0.20, 0.90, cosT);

  const rx = (lerp(0.145, 0.275, craniumDome) + jawWidth + cheekBone - 0.08 * neckCol + neckMuscle + jowl) * girth;
  const rz = (lerp(0.150, 0.320, craniumDome) + browRidge + chinProj - 0.07 * neckCol + neckMuscle + submental + neckLaxFront) * girth;

  x = rx * sinT * capFactor;
  const z = (rz * cosT + noseBridge) * capFactor;
  const compliance = clamp(0.14 + 0.35 * cheekBone * 12.0 + 0.22 * fat, 0.10, 0.65);

  return { x, y, z, compliance, shadeMod: 0.0, areolaMask: 0.0, chestSide: 0 };
}

export function evaluateGlutes(ctx: Readonly<AnatomyEvalContext>): AnatomySample {
  const { u, g, fem, mus, fat, girth, ageNorm, ageW, sinT, cosT, backMask, capFactor } = ctx;

  let shadeMod = 0.0;
  const height = 1.24;
  const y = (u - 0.5) * height;
  const waistNarrow = -0.095 * (1.0 - 0.45 * fat) * gaussian(u - 0.84, 0.14);
  const hipRound = (0.145 * fem + 0.055 * g + 0.068 * fat) * gaussian(u - 0.48, 0.24);
  const thighBase = -0.045 * smoothstep(0.32, 0.04, u);

  const rx = (0.315 + waistNarrow + hipRound + thighBase) * girth;
  const rz = (0.225 + 0.036 * fat + 0.042 * gaussian(u - 0.48, 0.24)) * girth;

  const x = rx * sinT * capFactor;
  let z = rz * cosT * capFactor;

  // Pronounced bilateral gluteal globes (anatomical posterior on -Z)
  // Age: slight lowering and flattening of the gluteal globes (zero at age 26)
  const gluteVol = (0.165 * fem + 0.095 * g + 0.075 * fat + 0.045 * mus) * girth * (1.0 - 0.06 * ageW);
  const dome = gluteVol * gaussian(Math.abs(x) - 0.145 * girth, 0.125 * girth) * gaussian(u - (0.47 - 0.008 * ageW), 0.19) * backMask;
  const cleft = -(0.062 + 0.025 * fem) * gaussian(x, 0.030) * gaussian(u - 0.45, 0.20) * backMask;
  const crease = -0.028 * gaussian(u - 0.24, 0.036) * smoothstep(0.03, 0.20, Math.abs(x)) * backMask;

  z -= (dome + cleft + crease);
  shadeMod += (cleft * 5.2 + crease * 4.5);
  const compliance = clamp(0.35 + 0.68 * (dome / Math.max(0.06, gluteVol)) + 0.32 * fat + 0.18 * ageNorm, 0.25, 1.32);

  return { x, y, z, compliance, shadeMod, areolaMask: 0.0, chestSide: 0 };
}
