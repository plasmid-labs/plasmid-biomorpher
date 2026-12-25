// Hand tool of the main studio: same solver as singles/v3.7-hand-grab, coupled to the 84 x 92 studio mesh.
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createMeshBuffers, SEG_U, SEG_V, type MeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { createHandTool, HAND_PARTS, HAND_POSES, supportsHand, type HandTool } from '../../src/physics/handGrab/handTool';
import { createGrabSolver } from '../../src/physics/handGrab/solver';
import { createDefaultState, PART_IDS, type AnatomyState, type PartId, type PhysicsState } from '../../src/state/studioState';
import { aim, core, hover, makeSolver, penetration, type GrabSolver } from '../singles/handGrabV37.harness';

vi.setConfig({ testTimeout: 60_000 }); // real physics; CI machines are slower than a desktop

const defaults = createDefaultState();
/** `slowDevice` makes the tool drop to its lowest substep count, as on a weak phone. */
function setup(part: PartId, anatomy: Partial<AnatomyState> = {}, slowDevice = false): { buffers: MeshBuffers; hand: HandTool } {
  const buffers = createMeshBuffers();
  rebuildMorphology(buffers, part, { ...defaults.anatomy, ...anatomy }, '#e8b28e', 'anatomical', false);
  let clock = 0;
  const hand = createHandTool(slowDevice ? { buffers, now: () => (clock += 20) } : { buffers });
  hand.activate(part, 1);
  return { buffers, hand };
}
const camera = new THREE.PerspectiveCamera();
camera.position.set(0, 0.2, 3);
camera.lookAt(0, 0.2, 0);
camera.updateMatrixWorld();
const rayAt = (x: number, y: number): THREE.Raycaster => new THREE.Raycaster(new THREE.Vector3(x, y, 3), new THREE.Vector3(0, 0, -1));
/** Penetration of the hand into the skin that is drawn, not into the solver's own coarse skin. */
const drawn = (hand: HandTool, buffers: MeshBuffers): { worstMM: number; pierced: number } => {
  const { NCAP, capA, capB, capR } = hand.solver;
  return penetration({ NCAP, capA, capB, capR, pos: buffers.positions, tri: buffers.indices });
};
function run(hand: HandTool, frames: number, physics: Partial<PhysicsState> = {}, each?: (frame: number) => void): void {
  for (let f = 0; f < frames; f++) { hand.step(1 / 60, { ...defaults.physics, ...physics }); each?.(f); }
}
/** Curvature the solver grid leaves out between its nodes, except on the rounded ends of the limb. */
const worstDetailMM = (b: MeshBuffers): number => {
  let worst = 0;
  const row = (SEG_V + 1) * 3;
  for (let j = 8; j <= SEG_U - 8; j++) for (let i = 1; i < SEG_V; i++) for (let k = 0; k < 3; k++) {
    const p = j * row + i * 3 + k;
    if ((i & 1) === (j & 1)) continue;
    const step = i & 1 ? 3 : row;
    worst = Math.max(worst, Math.abs(b.restPos[p]! - 0.5 * (b.restPos[p - step]! + b.restPos[p + step]!)));
  }
  return worst * 340;
};
const farthestMM = (b: MeshBuffers): number =>
  b.positions.reduce((m, x, k) => Math.max(m, Math.abs(x - b.restPos[k]!)), 0) * 340;

describe('hand grab module', () => {
  it('matches the solver of the standalone page exactly', () => {
    const original = makeSolver('arm');
    const ported = createGrabSolver({ segU: 48, segV: 42, sceneToMeters: 0.34 });
    Object.assign(ported.params, original.params);
    core.state.part = 'arm';
    ported.setRestShape(core.evalAnatomySurface, true);
    ported.updateMaterial();
    for (const s of [original, ported as unknown as GrabSolver]) {
      hover(s, 'arm');
      for (let f = 0; f < 60; f++) { aim(s, 'arm', { grip: 0.8, depthMM: 22, twistDeg: f / 3 }); s.advance(1 / 60); }
    }
    expect(original.stats.contacts).toBeGreaterThan(3);
    expect([...ported.q]).toEqual([...original.q]);
    expect(Buffer.from(ported.pos.buffer).equals(Buffer.from(original.pos.buffer))).toBe(true);
  });

  it('is offered on the limbs only', () => {
    expect(PART_IDS.filter(supportsHand)).toEqual(['arm', 'leg']);
  });
});

describe.each(HAND_PARTS)('Hand tool on the studio mesh: %s', (part) => {
  it('draws the body unchanged until something touches it', () => {
    const { buffers, hand } = setup(part);
    run(hand, 40);
    expect(hand.solver.stats.contacts).toBe(0);
    expect(farthestMM(buffers)).toBeLessThan(0.05);
  });

  it.each(HAND_POSES)('never draws the hand inside the skin (%s)', (pose) => {
    const { buffers, hand } = setup(part);
    let touched = 0;
    // Press and squeeze hard, at three times the normal strength.
    hand.set({ pose, grip: 0.95, depthMM: 26, hold: true });
    run(hand, 75, { force: 2 }, (f) => {
      if (f === 45) hand.set({ twistDeg: 30 });
      touched = Math.max(touched, hand.solver.stats.contacts);
      if (f % 5 !== 4) return;
      const p = drawn(hand, buffers);
      expect(p.pierced).toBe(0);
      expect(p.worstMM).toBeLessThan(0.05);
    });
    expect(touched).toBeGreaterThan(3);
  });

  it('stays outside on thin, muscular and heavy limbs', () => {
    for (const anatomy of [{ fat: 0, muscle: 0, girth: 0.8 }, { muscle: 1, gender: 1 }, { fat: 1, girth: 1.3, age: 75 }]) {
      const { buffers, hand } = setup(part, anatomy);
      hand.set({ grip: 0.9, hold: true });
      run(hand, 60, { stiffness: 8 }, (f) => {
        if (f % 10 !== 9) return;
        const p = drawn(hand, buffers);
        expect(p.pierced).toBe(0);
        expect(p.worstMM).toBeLessThan(0.05);
      });
    }
  });

  // Found by a user: jerking a closed hand around used to leave fingers up to 22 mm inside the limb.
  it.each([['full', 28, 101], ['tripod', 5, 202], ['pinch', 5, 303], ['palm', 5, 404]] as const)(
    'stays outside while a closed %s grip is jerked around (%d kPa)', (pose, stiffness, seed) => {
      const { buffers, hand } = setup(part, {}, true);
      let s = seed;
      const random = (span: number): number => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * span;
      hand.set({ pose, grip: 1, depthMM: 40 });
      expect(hand.begin(rayAt(0, 0.2))).toBe(true);
      run(hand, 150, { stiffness, force: 1.2 }, (f) => {
        if (f > 30 && f % 12 === 0) hand.drag(rayAt(random(1.2), random(1.4)), camera);
        if (f % 40 === 39) hand.set({ twistDeg: random(90) });
        if (f % 5 !== 4) return;
        const p = drawn(hand, buffers);
        expect(p.pierced).toBe(0);
        expect(p.worstMM).toBeLessThan(0.1);
      });
      expect(hand.solver.params.substeps).toBe(6);
      expect(buffers.positions.every(Number.isFinite)).toBe(true);
    });

  it('lets go completely and gives the shape back', () => {
    const { buffers, hand } = setup(part);
    hand.set({ hold: true });
    run(hand, 60);
    expect(farthestMM(buffers)).toBeGreaterThan(2);
    hand.release();
    run(hand, 240);
    expect(hand.solver.stats.contacts).toBe(0);
    expect(farthestMM(buffers)).toBeLessThan(1);
  });
});

describe('Hand tool behaviour', () => {
  it('keeps both copies of the seam column together', () => {
    const { buffers, hand } = setup('arm');
    hand.set({ hold: true });
    run(hand, 40);
    for (let j = 0; j <= SEG_U; j++) for (let k = 0; k < 3; k++) {
      const row = j * (SEG_V + 1) * 3;
      expect(buffers.positions[row + k]).toBeCloseTo(buffers.positions[row + SEG_V * 3 + k]!, 6);
    }
  });

  it('starts from the shape another tool left and fades it out without a jump', () => {
    const { buffers, hand } = setup('arm');
    const p = (50 * (SEG_V + 1) + 10) * 3;
    buffers.positions[p] = buffers.positions[p]! + 0.05;
    hand.activate('arm', 1);
    hand.step(1 / 60, defaults.physics);
    const first = buffers.positions[p]! - buffers.restPos[p]!;
    expect(first).toBeGreaterThan(0.03);
    expect(first).toBeLessThan(0.05);
    run(hand, 60);
    expect(Math.abs(buffers.positions[p]! - buffers.restPos[p]!)).toBeLessThan(0.0005);
  });

  it('settles at the same gravity sag as the other tools', () => {
    const { buffers, hand } = setup('leg');
    run(hand, 5, { gravity: 2 });
    const p = (60 * (SEG_V + 1) + 20) * 3;
    expect(buffers.positions[p + 1]! - buffers.restPos[p + 1]!).toBeCloseTo(-0.022 * buffers.compliance[p / 3]!, 5);
  });

  it('flattens the skin next to the hand by an amount nobody can see', () => {
    for (const part of HAND_PARTS) {
      expect(worstDetailMM(setup(part).buffers)).toBeLessThan(0.6);
    }
  });

  it('survives body changes while gripping', () => {
    const { buffers, hand } = setup('arm');
    hand.set({ hold: true });
    for (let k = 0; k < 20; k++) {
      rebuildMorphology(buffers, 'arm', { ...defaults.anatomy, girth: 0.8 + k * 0.025, fat: k / 20 }, '#e8b28e', 'anatomical', false);
      hand.morphologyChanged('arm', 1);
      run(hand, 4);
      expect(drawn(hand, buffers).worstMM).toBeLessThan(0.05);
    }
    rebuildMorphology(buffers, 'leg', defaults.anatomy, '#e8b28e', 'anatomical', false);
    hand.morphologyChanged('leg', 1);
    run(hand, 60);
    expect(hand.solver.stats.contacts).toBeGreaterThan(3);
    expect(drawn(hand, buffers)).toMatchObject({ pierced: 0 });
  });

  it('grabs by ray, pulls past the outline, squeezes, twists and releases', () => {
    const { hand } = setup('arm');
    const ray = (x: number): THREE.Raycaster => rayAt(x, 0.2);
    expect(hand.begin(ray(2))).toBe(false);
    expect(hand.begin(ray(0))).toBe(true);
    run(hand, 40);
    expect(hand.solver.stats.contacts).toBeGreaterThan(3);
    hand.drag(ray(1.5), camera);
    run(hand, 30);
    expect(hand.solver.q[0]).toBeGreaterThan(0.02);
    const { grip } = hand.settings;
    hand.beginPair();
    hand.pair(-44, -0.2);
    expect(hand.settings.grip).toBeCloseTo(grip + 0.2, 6);
    expect(hand.settings.twistDeg).toBeCloseTo(11.46, 1);
    hand.end();
    run(hand, 240);
    expect(hand.solver.stats.contacts).toBe(0);
  });

  it('sends a pulse through the tissue', () => {
    const { buffers, hand } = setup('arm');
    hand.pulse(0.65);
    run(hand, 1);
    expect(farthestMM(buffers)).toBeGreaterThan(0.2);
    run(hand, 120);
    expect(farthestMM(buffers)).toBeLessThan(0.15);
  });
});
