/** Clamps `value` to the inclusive range `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Linearly interpolates between `a` and `b` by `t`. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Smooth Hermite interpolation between 0 and 1 across `[edge0, edge1]`, stepping at `edge1` when `|edge1 - edge0| < 1e-8`. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-8) return x < edge1 ? 0 : 1;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Evaluates an unnormalized Gaussian centered at 0 with standard deviation floored at `1e-4`. */
export function gaussian(x: number, sigma: number): number {
  const s = Math.max(1e-4, sigma);
  return Math.exp(-(x * x) / (2 * s * s));
}
