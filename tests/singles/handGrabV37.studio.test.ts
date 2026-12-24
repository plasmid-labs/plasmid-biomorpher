import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ANCHORS, bootStudio, html, penetration, type Studio } from './handGrabV37.harness';

vi.setConfig({ testTimeout: 30_000 }); // real physics; CI machines are slower than a desktop

describe('v3.7-grab studio', () => {
  let studio: Studio;
  const pointer = (type: string, id: number, x: number, y: number, extra: Record<string, unknown> = {}): void =>
    studio.renderer.domElement.fire(type, { pointerId: id, clientX: x, clientY: y, button: 0, buttons: 1, pointerType: 'touch', ...extra });
  beforeAll(() => { studio = bootStudio(); });
  const reset = (): void => {
    studio.key('Escape');
    Object.assign(studio.state, { part: 'arm', gripClosure: 0.6, wristTwistDeg: 0, depthMM: 22, mode: 'hand' });
    studio.rebuildRestShape(true);
  };

  it('keeps every body part watertight, outward-facing and seam-welded', () => {
    for (const part of Object.keys(ANCHORS)) {
      studio.state.part = part;
      studio.rebuildRestShape(true);
      const { restPos, normals, colors } = studio.softBody;
      expect(studio.signedVolume(restPos)).toBeGreaterThan(0);
      for (let v = 0; v <= studio.SEG_V; v++) {
        const a = v * (studio.SEG_U + 1) * 3, b = a + studio.SEG_U * 3;
        for (let k = 0; k < 3; k++) {
          expect(restPos[a + k]).toBe(restPos[b + k]);
          expect(normals[a + k]).toBe(normals[b + k]);
        }
      }
      expect(colors.every(Number.isFinite)).toBe(true);
    }
    reset();
  });

  it('draws the fingers exactly where the solver collides them', () => {
    studio.key('KeyH');
    studio.frames(60);
    studio.handRig.root.updateMatrixWorld(true);
    const p = new THREE.Vector3();
    studio.handRig.joints.forEach((j, k) => {
      j.group.getWorldPosition(p);
      const o = (6 + k) * 3; // six palm capsules come first
      expect(Math.hypot(p.x - studio.solver.capA[o]!, p.y - studio.solver.capA[o + 1]!, p.z - studio.solver.capA[o + 2]!)).toBeLessThan(1e-4); // 0.03 mm: float32 matrices
    });
    reset();
  });

  it('grabs while the pointer is down and lets go when it is lifted', () => {
    const { x, y } = studio.anchorOnScreen();
    pointer('pointerdown', 1, x, y);
    expect(studio.ctrl.phase).toBe('grabbing');
    studio.frames(50);
    expect(studio.solver.stats.contacts).toBeGreaterThan(0);
    pointer('pointerup', 1, x, y);
    expect(studio.ctrl.phase).toBe('free');
    studio.frames(90);
    expect(studio.solver.stats.contacts).toBe(0);
  });

  it('does not creep into the tissue while the pointer stands still', () => {
    const { x, y } = studio.anchorOnScreen();
    pointer('pointerdown', 1, x, y);
    const target = studio.ctrl.wantPoint.clone();
    for (let f = 0; f < 40; f++) { pointer('pointermove', 1, x, y); studio.frames(1); }
    expect(studio.ctrl.wantPoint.distanceTo(target)).toBeLessThan(1e-9);
    pointer('pointerup', 1, x, y);
    reset();
  });

  it('uses the second finger to squeeze and twist, not to move the camera', () => {
    const { x, y } = studio.anchorOnScreen(), orbit = { ...studio.orbit };
    pointer('pointerdown', 1, x, y);
    pointer('pointerdown', 2, x + 160, y);
    const grip = studio.state.gripClosure;
    pointer('pointermove', 2, x + 100, y);
    expect(studio.state.gripClosure).toBeGreaterThan(grip + 0.15);
    pointer('pointermove', 2, x + 100 * Math.cos(0.4), y + 100 * Math.sin(0.4));
    expect(Math.abs(studio.state.wristTwistDeg)).toBeCloseTo((0.4 * 180) / Math.PI, 0);
    expect(studio.orbit).toEqual(orbit);
    pointer('pointerup', 2, x, y);
    expect(studio.ctrl.phase).toBe('grabbing');
    pointer('pointercancel', 1, x, y);
    expect(studio.ctrl.phase).toBe('free');
    reset();
  });

  it('does not jump the camera when a two-finger orbit goes back to one finger', () => {
    pointer('pointerdown', 1, 20, 40);
    pointer('pointerdown', 2, 320, 40);
    pointer('pointermove', 2, 330, 40);
    pointer('pointerup', 1, 20, 40);
    const theta = studio.orbit.targetTheta;
    pointer('pointermove', 2, 331, 40);
    expect(Math.abs(studio.orbit.targetTheta - theta)).toBeLessThan(0.02);
    pointer('pointerup', 2, 331, 40);
  });

  it('squeezes with the wheel while grabbing and zooms otherwise', () => {
    const { x, y } = studio.anchorOnScreen(), canvas = studio.renderer.domElement;
    const radius = studio.orbit.targetRadius;
    pointer('pointerdown', 1, x, y, { pointerType: 'mouse' });
    canvas.fire('wheel', { deltaY: -100, deltaMode: 0 });
    expect(studio.state.gripClosure).toBeGreaterThan(0.65);
    expect(studio.orbit.targetRadius).toBe(radius);
    pointer('pointerup', 1, x, y, { pointerType: 'mouse' });
    canvas.fire('wheel', { deltaY: -100, deltaMode: 0 });
    expect(studio.orbit.targetRadius).toBeLessThan(radius);
    reset();
  });

  it('keeps gripping with Hold and always frees the hand with Escape, even behind the rib cage', () => {
    studio.state.part = 'torso';
    studio.rebuildRestShape(true);
    const { N, NU, NV, rest, restN } = studio.solver;
    const i = Math.round(0.44 * NV) * NU + Math.round(0.655 * NU); // waist: concave, fingers reach under the chest
    expect(i).toBeLessThan(N);
    studio.ctrl.wantPoint.set(rest[i * 3]!, rest[i * 3 + 1]!, rest[i * 3 + 2]!);
    (studio.ctrl as unknown as { wantNormal: THREE.Vector3 }).wantNormal.set(restN[i * 3]!, restN[i * 3 + 1]!, restN[i * 3 + 2]!);
    studio.state.gripClosure = 1;
    studio.key('KeyH');
    studio.frames(80);
    expect(studio.ctrl.phase).toBe('latched');
    expect(studio.solver.stats.contacts).toBeGreaterThan(0);
    studio.key('Escape');
    studio.frames(240);
    expect(studio.solver.stats.contacts).toBe(0);
    expect(studio.solver.stats.rmsMM).toBeLessThan(0.2);
    reset();
  });

  it('passes its own stability test, and reports real numbers', async () => {
    studio.startStabilityTest();
    for (let f = 0; f < 460 && studio.test.active; f++) {
      studio.frames(1);
      if (f % 40 !== 0) continue;
      expect(penetration(studio.solver).worstMM).toBeLessThan(0.05);
      await new Promise<void>((resolve) => { setImmediate(resolve); }); // see tests/setup.ts
    }
    expect(studio.test.label).toMatch(/^PASS: penetration 0\.00 mm/);
    reset();
  }, 90_000);

  it('stamps exports with the version and complete geometry', () => {
    const lines = studio.buildOBJ(true).split('\n');
    const verts = (studio.SEG_U + 1) * (studio.SEG_V + 1);
    expect(lines[0]).toContain('v3.7-grab');
    expect(lines.filter((l) => l.startsWith('v '))).toHaveLength(verts);
    expect(lines.filter((l) => l.startsWith('f '))).toHaveLength(studio.softBody.indices.length / 3);
    const snap = JSON.parse(studio.buildSnapshotJSON()) as { version: string; telemetry: Record<string, number> };
    expect(snap.version).toBe('v3.7-grab');
    expect(Object.values(snap.telemetry).every(Number.isFinite)).toBe(true);
  });

  it('follows the rendering and page guardrails', () => {
    expect(studio.version).toBe('v3.7-grab');
    expect(studio.skinMaterial.clearcoat).toBe(0);
    expect(html).toContain('THREE.sRGBEncoding');
    expect(html).toContain('.convertSRGBToLinear()');
    expect(html).toMatch(/id="app-version-badge"[^>]*>v3\.7-grab</);
    expect(html).not.toContain('user-scalable=no');
    expect(html).not.toMatch(/\bfor(?:ce|que)[^\n]*\?\s*0\.0\s*:/i); // no hard-coded zero telemetry
    const glsl = [...html.matchAll(/^\s*'([^'\n]*)',?$/gm)].map((m) => m[1]).join('\n');
    expect(glsl).toContain('hgMultipole');
    expect(glsl).not.toMatch(/\d(?:\.\d+)?e-\d/);
  });
});
