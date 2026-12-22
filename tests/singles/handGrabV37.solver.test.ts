import { describe, expect, it, vi } from 'vitest';
import { MM, aim, coreSource, flippedTriangles, hover, makeSolver, penetration, type Aim, type GrabSolver } from './handGrabV37.harness';

vi.setConfig({ testTimeout: 30_000 }); // real physics; CI machines are slower than a desktop

const settle = (s: GrabSolver, part: string, a: Aim, frames = 90): void => {
  hover(s, part);
  for (let f = 0; f < frames; f++) { aim(s, part, a); s.advance(1 / 60); }
};

describe('v3.7-grab solver core', () => {
  it('has no DOM or Three.js dependency, so it can be ported as a module', () => {
    const code = coreSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(code).not.toMatch(/\b(?:THREE|document|window|state)\s*[.[]/);
  });

  it.each([4, 28, 140])('survives abuse without piercing and recovers its shape (E = %i kPa)', (stiffnessKPa) => {
    const s = makeSolver('arm', { stiffnessKPa, maxFingerNm: 3, maxPressN: 90 });
    hover(s, 'arm');
    for (let f = 0; f < 120; f++) {
      const on = f % 40 < 20;
      aim(s, 'arm', { grip: on ? 1 : 0, depthMM: on ? 41 : -34, twistDeg: on ? 45 : -45, shift: [on ? 0.1 : -0.1, 0] });
      s.advance(1 / 60);
      if (f % 6 === 0) expect(penetration(s).worstMM).toBeLessThan(0.05);
    }
    for (let f = 0; f < 150; f++) { aim(s, 'arm', { grip: 0, depthMM: -60 }); s.advance(1 / 60); }
    expect(s.stats.contacts).toBe(0);
    expect(s.stats.rmsMM).toBeLessThan(0.1);
    expect(flippedTriangles(s)).toBe(0);
    expect(s.pos.every(Number.isFinite)).toBe(true);
  });

  it('gives the same result at 24, 60 and 144 fps', () => {
    const force = [24, 60, 144].map((fps) => {
      const s = makeSolver('arm');
      hover(s, 'arm');
      for (let f = 0; f < fps * 1.5; f++) { aim(s, 'arm', { grip: 0.6, depthMM: 22 }); s.advance(1 / fps); }
      return s.stats.forceN;
    });
    expect(Math.max(...force) / Math.min(...force)).toBeLessThan(1.02);
  });

  it('keeps force within 12% between 6 and 20 substeps, also at full finger torque', () => {
    for (const maxFingerNm of [0.5, 1.5]) {
      const force = [6, 10, 20].map((substeps) => {
        const s = makeSolver('arm', { substeps, maxFingerNm });
        settle(s, 'arm', { grip: 0.6, depthMM: 14 }, 110);
        return s.stats.forceN;
      });
      expect(Math.max(...force) / Math.min(...force)).toBeLessThan(1.12);
    }
  });

  it('dents deeper in soft tissue and pushes back harder in stiff tissue', () => {
    const [soft, stiff] = [8, 120].map((stiffnessKPa) => {
      const s = makeSolver('arm', { stiffnessKPa });
      settle(s, 'arm', { pose: 'palm', grip: 0.2, depthMM: 14 });
      return s.stats;
    });
    expect(soft!.maxDispMM).toBeGreaterThan(stiff!.maxDispMM * 1.5);
    expect(soft!.forceN).toBeLessThan(stiff!.forceN);
  });

  it('respects the arm force limit: tissue pushes the hand back', () => {
    const [weak, strong] = [10, 45].map((maxPressN) => {
      const s = makeSolver('arm', { maxPressN });
      settle(s, 'arm', { pose: 'palm', grip: 0.2, depthMM: 40 });
      return s.stats.forceN;
    });
    expect(weak!).toBeLessThan(13);
    expect(strong!).toBeGreaterThan(weak! * 1.5);
  });

  it('holds a static grip without slip or jitter', () => {
    const s = makeSolver('arm');
    settle(s, 'arm', { grip: 0.6, depthMM: 22 }, 120);
    const before = s.pos.slice();
    s.advance(1 / 60);
    let jump = 0;
    before.forEach((x, i) => { jump = Math.max(jump, Math.abs(x - s.pos[i]!)); });
    expect(jump * MM).toBeLessThan(0.3);
    expect(s.stats.slipRatio).toBeLessThan(0.05);
  });

  it('builds friction torque continuously from the first tenths of a degree, below its slip limit', () => {
    const s = makeSolver('arm');
    settle(s, 'arm', { grip: 0.6, depthMM: 22 }, 100);
    const base = s.stats.torqueNCm, torque: number[] = [];
    for (let f = 0; f <= 120; f++) {
      aim(s, 'arm', { grip: 0.6, depthMM: 22, twistDeg: f / 10 });
      s.advance(1 / 60);
      if (f % 5 === 0) torque.push(Math.abs(s.stats.torqueNCm - base));
      expect(Math.abs(s.stats.torqueNCm)).toBeLessThanOrEqual(s.stats.maxTorqueNCm + 0.01);
    }
    // v3.6-grab jumped from exactly 0 to 26.6 N·cm between 0.4 and 0.6 degrees.
    for (let i = 1; i < torque.length; i++) expect(Math.abs(torque[i]! - torque[i - 1]!)).toBeLessThan(4);
    expect(torque.at(-1)!).toBeGreaterThan(3);
  });

  it('drags the skin along on a rough surface and slides over a slippery one', () => {
    const drag = (frictionMu: number): { slip: number; skinMM: number } => {
      const s = makeSolver('arm', { frictionMu });
      settle(s, 'arm', { grip: 0.6, depthMM: 22 }, 60);
      let slip = 0, moved = 0;
      for (let f = 0; f < 20; f++) { aim(s, 'arm', { grip: 0.6, depthMM: 22, shift: [0, f * 0.00133] }); s.advance(1 / 60); slip += s.stats.slipRatio / 20; }
      for (let i = 0; i < s.N; i++) moved = Math.max(moved, s.pos[i * 3 + 1]! - s.rest[i * 3 + 1]!);
      return { slip, skinMM: moved * MM };
    };
    const ice = drag(0.05), rubber = drag(1.2);
    expect(ice.slip).toBeGreaterThan(rubber.slip + 0.3);
    expect(rubber.skinMM).toBeGreaterThan(ice.skinMM * 1.5);
  });
});
