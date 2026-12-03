import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ORBIT_PHI_MAX,
  ORBIT_PHI_MIN,
  ORBIT_RADIUS_MAX,
  ORBIT_RADIUS_MIN,
  createCameraOrbit,
} from '../../src/rendering/cameraOrbit';
import {
  computeAnatomyFraming,
  computeFramingBand,
} from '../../src/rendering/framing';

describe('createCameraOrbit', () => {
  it('starts at the v3.7 default orbit pose and places camera via spherical coordinates', () => {
    const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);
    const orbit = createCameraOrbit(camera);

    expect(orbit.state.theta).toBe(0);
    expect(orbit.state.phi).toBe(1.50);
    expect(orbit.state.radius).toBe(2.35);
    expect(orbit.state.target.toArray()).toEqual([0, 0.02, 0]);
    expect(orbit.state.defaultTheta).toBe(0);
    expect(orbit.state.defaultPhi).toBe(1.50);
    expect(orbit.state.defaultRadius).toBe(2.35);
    expect(orbit.state.defaultTargetY).toBe(0.02);

    orbit.state.theta = 0.65;
    orbit.state.phi = 1.15;
    orbit.state.radius = 3.1;
    orbit.state.target.set(0.1, -0.05, 0.2);
    orbit.update();

    const sinP = Math.sin(1.15);
    expect(camera.position.x).toBeCloseTo(0.1 + 3.1 * sinP * Math.sin(0.65), 10);
    expect(camera.position.y).toBeCloseTo(-0.05 + 3.1 * Math.cos(1.15), 10);
    expect(camera.position.z).toBeCloseTo(0.2 + 3.1 * sinP * Math.cos(0.65), 10);
  });

  it('clamps phi to [0.18, PI - 0.18] and radius to [0.85, 5.2]', () => {
    const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);
    const orbit = createCameraOrbit(camera);

    orbit.state.phi = -2.0;
    orbit.state.radius = 0.1;
    orbit.update();
    expect(orbit.state.phi).toBe(ORBIT_PHI_MIN);
    expect(orbit.state.radius).toBe(ORBIT_RADIUS_MIN);

    orbit.state.phi = 9.0;
    orbit.state.radius = 12.0;
    orbit.update();
    expect(orbit.state.phi).toBe(ORBIT_PHI_MAX);
    expect(orbit.state.radius).toBe(ORBIT_RADIUS_MAX);
  });

  it('reset() restores default framing and updates camera', () => {
    const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);
    const orbit = createCameraOrbit(camera);

    orbit.setDefaultFraming(2.9, 0.08);
    orbit.state.theta = 1.25;
    orbit.state.phi = 0.7;
    orbit.state.radius = 4.5;
    orbit.state.target.set(0.3, -0.4, 0.2);
    orbit.reset();

    expect(orbit.state.theta).toBe(0);
    expect(orbit.state.phi).toBe(1.50);
    expect(orbit.state.radius).toBe(2.9);
    expect(orbit.state.target.toArray()).toEqual([0, 0.08, 0]);
    expect(camera.position.z).toBeCloseTo(2.9 * Math.sin(1.50), 10);
  });

  it('toSettings() / applySettings() round-trips and rejects non-finite or malformed inputs', () => {
    const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);
    const orbit = createCameraOrbit(camera);

    orbit.state.theta = 0.73;
    orbit.state.phi = 1.21;
    orbit.state.radius = 3.1;
    orbit.state.target.set(0.05, 0.1, -0.02);
    const saved = orbit.toSettings();
    expect(saved).toEqual({
      theta: 0.73,
      phi: 1.21,
      radius: 3.1,
      target: [0.05, 0.1, -0.02],
    });

    orbit.reset();
    orbit.applySettings(saved);
    expect(orbit.toSettings()).toEqual(saved);

    // Non-finite and invalid values must be ignored per field (matching applyCameraSettings).
    orbit.applySettings(null);
    orbit.applySettings('bad');
    orbit.applySettings({
      theta: Number.NaN,
      phi: Number.POSITIVE_INFINITY,
      radius: '3.0',
      target: [1, Number.NaN, 3],
    });
    expect(orbit.toSettings()).toEqual(saved);

    orbit.applySettings({
      theta: -0.4,
      phi: 2.0,
      target: [1, 2], // wrong length -> target preserved
    });
    expect(orbit.state.theta).toBe(-0.4);
    expect(orbit.state.phi).toBe(2.0);
    expect(orbit.state.radius).toBe(3.1);
    expect(orbit.state.target.toArray()).toEqual([0.05, 0.1, -0.02]);
  });
});

describe('computeFramingBand', () => {
  it('computes usable vertical band between top overlays and bottom bar with 8px gap', () => {
    const band = computeFramingBand(900, 0, [74, 56], 828);
    expect(band).toEqual({ top: 82, bottom: 820 });
  });

  it('respects non-zero viewportTop offsets', () => {
    const band = computeFramingBand(800, 100, [160, 140], 840);
    expect(band).toEqual({ top: 68, bottom: 732 });
  });

  it('falls back to full viewport { top: 0, bottom: h } when overlays leave <= 38% height', () => {
    const narrow = computeFramingBand(500, 0, [220], 380);
    expect(narrow).toEqual({ top: 0, bottom: 500 });

    const overlapping = computeFramingBand(500, 0, [300], 200);
    expect(overlapping).toEqual({ top: 0, bottom: 500 });
  });

  it('uses full viewport when overlays are absent', () => {
    expect(computeFramingBand(900, 0, [], null)).toEqual({ top: 0, bottom: 900 });
  });
});

describe('computeAnatomyFraming', () => {
  function originalFrameAnatomy(w: number, h: number, fovDeg: number, band: { top: number; bottom: number }) {
    const clampedW = Math.max(1, w);
    const clampedH = Math.max(1, h);
    const aspect = clampedW / clampedH;
    const vFov = (fovDeg * Math.PI) / 180;
    const tanHalfV = Math.tan(vFov * 0.5);
    const bandH = band.bottom - band.top;
    const distH = ((1.82 * 0.5) / tanHalfV) * (clampedH / bandH);
    const hFov = 2 * Math.atan(tanHalfV * Math.max(0.4, aspect));
    const distW = (1.25 * 0.5) / Math.tan(hFov * 0.5);
    const dist = Math.max(2.2, Math.min(5.2, Math.max(distH, distW)));
    const worldPerPx = (2 * dist * tanHalfV) / clampedH;
    const bandOffsetPx = (band.top + band.bottom) * 0.5 - clampedH * 0.5;
    return { dist, targetY: 0.02 + bandOffsetPx * worldPerPx };
  }

  it('matches original index.html formulas across desktop, mobile portrait, and narrow cases', () => {
    const cases = [
      { w: 1000, h: 900, fov: 36, band: { top: 82, bottom: 816 } },
      { w: 390, h: 490, fov: 36, band: { top: 76, bottom: 420 } },
      { w: 220, h: 900, fov: 36, band: { top: 0, bottom: 900 } },
      { w: 1400, h: 400, fov: 36, band: { top: 0, bottom: 400 } },
    ];

    for (const c of cases) {
      const actual = computeAnatomyFraming(c.w, c.h, c.fov, c.band);
      const expected = originalFrameAnatomy(c.w, c.h, c.fov, c.band);
      expect(actual.dist).toBeCloseTo(expected.dist, 12);
      expect(actual.targetY).toBeCloseTo(expected.targetY, 12);
    }
  });
});
