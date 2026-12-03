import { describe, expect, it } from 'vitest';
import { evaluateAnatomy } from '../../src/anatomy/evaluator';
import { SEG_U, SEG_V } from '../../src/anatomy/meshBuffers';
import {
  BREAST_SHAPES,
  PART_IDS,
  PEC_SHAPES,
  createDefaultState,
  type AnatomyState,
} from '../../src/state/studioState';

const GENDERS = [0, 0.5, 1] as const;

describe('evaluateAnatomy', () => {
  it('maintains L/R mirror symmetry across theta <-> 2*PI - theta for all parts, genders, and shapes', () => {
    const base = createDefaultState().anatomy;
    const uSamples = [0, 0.05, 0.16, 0.25, 0.375, 0.47, 0.53, 0.62, 0.692, 0.72, 0.81, 0.88, 0.95, 1];
    const deltas = [0, Math.PI / 6, Math.PI / 3, Math.PI / 2, (2 * Math.PI) / 3, (5 * Math.PI) / 6, Math.PI];

    for (const part of PART_IDS) {
      for (const gender of GENDERS) {
        for (const breastShape of BREAST_SHAPES) {
          for (const pecShape of PEC_SHAPES) {
            const anatomy: AnatomyState = {
              ...base,
              gender,
              breastShape,
              pecShape,
              breastAsymmetry: 0,
              chestOffsetX: 0,
            };

            let maxXErr = 0;
            let maxYErr = 0;
            let maxZErr = 0;
            let maxAreolaErr = 0;
            let chestSideMismatch = false;
            let allFinite = true;

            for (const u of uSamples) {
              for (const d of deltas) {
                const thetaL = Math.PI - d;
                const thetaR = Math.PI + d;
                const sL = evaluateAnatomy(u, thetaL, part, anatomy);
                const sR = evaluateAnatomy(u, thetaR, part, anatomy);

                for (const s of [sL, sR]) {
                  if (
                    !Number.isFinite(s.x) ||
                    !Number.isFinite(s.y) ||
                    !Number.isFinite(s.z) ||
                    !Number.isFinite(s.compliance) ||
                    !Number.isFinite(s.shadeMod) ||
                    !Number.isFinite(s.areolaMask)
                  ) {
                    allFinite = false;
                  }
                }

                maxXErr = Math.max(maxXErr, Math.abs(sL.x + sR.x));
                maxYErr = Math.max(maxYErr, Math.abs(sL.y - sR.y));
                maxZErr = Math.max(maxZErr, Math.abs(sL.z - sR.z));
                maxAreolaErr = Math.max(maxAreolaErr, Math.abs(sL.areolaMask - sR.areolaMask));
                const expectedRight = sL.chestSide === 0 ? 0 : -sL.chestSide;
                if (sR.chestSide !== expectedRight) {
                  chestSideMismatch = true;
                }
              }
            }

            expect(allFinite).toBe(true);
            expect(maxXErr).toBeLessThan(1e-5);
            expect(maxYErr).toBeLessThan(1e-5);
            expect(maxZErr).toBeLessThan(1e-5);
            expect(maxAreolaErr).toBeLessThan(1e-5);
            expect(chestSideMismatch).toBe(false);
          }
        }
      }
    }
  });

  it('maintains exact grid-column mirror symmetry and finite values across the full 93x85 mesh grid', () => {
    const base = createDefaultState().anatomy;

    for (const part of PART_IDS) {
      for (const gender of GENDERS) {
        const anatomy: AnatomyState = {
          ...base,
          gender,
          age: gender === 0.5 ? 75 : 26,
          muscle: 0.78,
          fat: 0.55,
          girth: 1.12,
          breastAsymmetry: 0,
          chestOffsetX: 0,
        };

        let maxXErr = 0;
        let maxYErr = 0;
        let maxZErr = 0;
        let maxAreolaErr = 0;
        let chestSideMismatch = false;
        let allFinite = true;

        for (let j = 0; j <= SEG_U; j++) {
          const u = j / SEG_U;
          for (let i = 0; i <= SEG_V / 2; i++) {
            const thetaL = Math.PI + (i / SEG_V) * Math.PI * 2;
            const thetaR = Math.PI + ((SEG_V - i) / SEG_V) * Math.PI * 2;
            const sL = evaluateAnatomy(u, thetaL, part, anatomy);
            const sR = evaluateAnatomy(u, thetaR, part, anatomy);

            for (const s of [sL, sR]) {
              if (
                !Number.isFinite(s.x) ||
                !Number.isFinite(s.y) ||
                !Number.isFinite(s.z) ||
                !Number.isFinite(s.compliance) ||
                !Number.isFinite(s.shadeMod) ||
                !Number.isFinite(s.areolaMask) ||
                (s.chestSide !== -1 && s.chestSide !== 0 && s.chestSide !== 1)
              ) {
                allFinite = false;
              }
            }

            maxXErr = Math.max(maxXErr, Math.abs(sL.x + sR.x));
            maxYErr = Math.max(maxYErr, Math.abs(sL.y - sR.y));
            maxZErr = Math.max(maxZErr, Math.abs(sL.z - sR.z));
            maxAreolaErr = Math.max(maxAreolaErr, Math.abs(sL.areolaMask - sR.areolaMask));
            const expectedRight = sL.chestSide === 0 ? 0 : -sL.chestSide;
            if (sR.chestSide !== expectedRight) {
              chestSideMismatch = true;
            }
          }
        }

        expect(allFinite).toBe(true);
        expect(maxXErr).toBeLessThan(1e-5);
        expect(maxYErr).toBeLessThan(1e-5);
        expect(maxZErr).toBeLessThan(1e-5);
        expect(maxAreolaErr).toBeLessThan(1e-5);
        expect(chestSideMismatch).toBe(false);
      }
    }
  });

  it('produces watertight pole closures at u = 0 and u = 1 with finite non-NaN results', () => {
    const anatomy = createDefaultState().anatomy;
    for (const part of PART_IDS) {
      for (const u of [0, 1]) {
        const s0 = evaluateAnatomy(u, Math.PI, part, anatomy);
        const s1 = evaluateAnatomy(u, 1.5 * Math.PI, part, anatomy);
        const s2 = evaluateAnatomy(u, 2 * Math.PI, part, anatomy);
        for (const s of [s0, s1, s2]) {
          expect(s.x).toBeCloseTo(0, 12);
          expect(Number.isFinite(s.y)).toBe(true);
          expect(Number.isFinite(s.z)).toBe(true);
        }
      }
    }
  });
});
