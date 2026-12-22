import { describe, expect, it, vi } from 'vitest';
import { ANCHORS, POSES, aim, hover, makeSolver, penetration } from './handGrabV37.harness';

vi.setConfig({ testTimeout: 30_000 }); // real physics; CI machines are slower than a desktop

describe('v3.7-grab non-penetration', () => {
  it('uses a metric that does detect a hand placed inside the body', () => {
    const s = makeSolver('arm');
    aim(s, 'arm', { grip: 0.9, depthMM: 24 });
    const [t, n] = [s.qTarget, s.normalTarget];
    s.placeHand(t[0]!, t[1]!, t[2]!, n[0]!, n[1]!, n[2]!, [0.8, 0.8, 0.8, 0.8, 0.8]);
    const p = penetration(s);
    expect(p.pierced).toBeGreaterThan(2);
    expect(p.worstMM).toBeGreaterThan(5);
  });

  // v3.6-grab measured 11 to 21 mm (a whole finger radius) in every one of these cases.
  describe.each(Object.keys(ANCHORS))('%s', (part) => {
    it.each(Object.keys(POSES))('is never penetrated by the hand (%s)', (pose) => {
      const s = makeSolver(part, { maxFingerNm: 1.5 });
      hover(s, part);
      let touched = 0;
      for (let f = 0; f < 60; f++) {
        aim(s, part, { pose, grip: 0.9, depthMM: 24 });
        s.advance(1 / 60);
        touched = Math.max(touched, s.stats.contacts);
        if (f % 6 === 5) {
          const p = penetration(s);
          expect(p.pierced).toBe(0);
          expect(p.worstMM).toBeLessThan(0.05);
        }
      }
      expect(touched).toBeGreaterThan(3);
    });
  });
});
