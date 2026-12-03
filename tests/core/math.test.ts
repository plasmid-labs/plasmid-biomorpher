import { describe, expect, it } from 'vitest';
import { clamp, gaussian, lerp, smoothstep } from '../../src/core/math.js';

// Exact inline copies of the original JS formulas from index.html (§1 / lines 845-860)
function origClamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
function origLerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function origSmoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-8) return x < edge1 ? 0 : 1;
  const t = origClamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}
function origGaussian(x: number, sigma: number): number {
  const s = Math.max(1e-4, sigma);
  return Math.exp(-(x * x) / (2 * s * s));
}

describe('clamp', () => {
  it('returns min when value is below min, max when above max, and value inside bounds', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(0, 0, 10)).toBe(0);
    expect(clamp(4.25, 0, 10)).toBe(4.25);
    expect(clamp(10, 0, 10)).toBe(10);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(-3.5, -2, -1)).toBe(-2);
    expect(clamp(-0.5, -2, -1)).toBe(-1);
  });
});

describe('lerp', () => {
  it('returns endpoints at t = 0 and t = 1 and interpolates linearly in between', () => {
    expect(lerp(2, 10, 0)).toBe(2);
    expect(lerp(2, 10, 1)).toBe(10);
    expect(lerp(2, 10, 0.5)).toBe(6);
    expect(lerp(-4, 4, 0.25)).toBe(-2);
    expect(lerp(5, -5, 1)).toBe(-5);
  });
});

describe('smoothstep', () => {
  it('returns 0 at or below edge0, 1 at or above edge1, and 0.5 at the midpoint', () => {
    expect(smoothstep(0, 1, -0.5)).toBe(0);
    expect(smoothstep(0, 1, 0)).toBe(0);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
    expect(smoothstep(0, 1, 1)).toBe(1);
    expect(smoothstep(0, 1, 1.5)).toBe(1);

    expect(smoothstep(2, 6, 2)).toBe(0);
    expect(smoothstep(2, 6, 4)).toBe(0.5);
    expect(smoothstep(2, 6, 6)).toBe(1);
  });

  it('is monotonically non-decreasing across a sample grid for edge0 < edge1', () => {
    const edge0 = -1.5;
    const edge1 = 2.5;
    let prev = smoothstep(edge0, edge1, -2.0);
    for (let i = -20; i <= 30; i += 1) {
      const x = i * 0.1;
      const val = smoothstep(edge0, edge1, x);
      expect(val).toBeGreaterThanOrEqual(prev);
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
      prev = val;
    }
  });

  it('handles degenerate edges (edge0 === edge1 and |denom| < 1e-8) with x < edge1 ? 0 : 1', () => {
    expect(smoothstep(1, 1, 0.999)).toBe(0);
    expect(smoothstep(1, 1, 1)).toBe(1);
    expect(smoothstep(1, 1, 1.001)).toBe(1);

    expect(smoothstep(-2, -2, -2.1)).toBe(0);
    expect(smoothstep(-2, -2, -2)).toBe(1);
    expect(smoothstep(-2, -2, -1.9)).toBe(1);

    // Sub-1e-8 denominator also triggers the step branch
    expect(smoothstep(1, 1 + 5e-9, 1)).toBe(0);
    expect(smoothstep(1, 1 + 5e-9, 1 + 5e-9)).toBe(1);
  });
});

describe('gaussian', () => {
  it('returns 1 at x = 0', () => {
    expect(gaussian(0, 1)).toBe(1);
    expect(gaussian(0, 0.25)).toBe(1);
    expect(gaussian(0, 0)).toBe(1);
    expect(gaussian(0, -2)).toBe(1);
  });

  it('floors sigma at 1e-4 for zero and negative sigma values', () => {
    const testX = [0, 1e-5, 5e-5, 1e-4, 2e-4, -1e-4, 0.01];
    for (const x of testX) {
      const expected = Math.exp(-(x * x) / (2 * 1e-4 * 1e-4));
      expect(gaussian(x, 0)).toBe(expected);
      expect(gaussian(x, -1)).toBe(expected);
      expect(gaussian(x, -0.0005)).toBe(expected);
      expect(gaussian(x, 1e-5)).toBe(expected);
      expect(gaussian(x, 1e-4)).toBe(expected);
    }
  });
});

describe('bit-exact parity with original index.html JS formulas', () => {
  it('matches origClamp, origLerp, origSmoothstep, and origGaussian bit-for-bit on a sample grid', () => {
    const values = [-2.5, -1, -0.33, 0, 0.125, 0.5, 0.75, 1, 1.5, 3.2];
    const edges: ReadonlyArray<readonly [number, number]> = [
      [0, 1],
      [-1, 2],
      [2, -1],
      [0.5, 0.5],
      [1, 1 + 1e-9],
      [1, 1 + 1e-7],
    ];
    const sigmas = [-1, 0, 1e-5, 1e-4, 0.05, 0.35, 1, 4.2];

    for (const v of values) {
      expect(clamp(v, -0.5, 1.25)).toBe(origClamp(v, -0.5, 1.25));
      expect(clamp(v, 0, 1)).toBe(origClamp(v, 0, 1));
    }

    for (const a of [-3.1, 0, 2.75]) {
      for (const b of [-1.2, 0, 5.5]) {
        for (const t of values) {
          expect(lerp(a, b, t)).toBe(origLerp(a, b, t));
        }
      }
    }

    for (const [e0, e1] of edges) {
      for (const x of values) {
        expect(smoothstep(e0, e1, x)).toBe(origSmoothstep(e0, e1, x));
      }
    }

    for (const x of values) {
      for (const s of sigmas) {
        expect(gaussian(x, s)).toBe(origGaussian(x, s));
      }
    }
  });
});
