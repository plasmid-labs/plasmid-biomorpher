import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, VERT_COUNT, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import {
  applyBiomechPulse,
  settleSoftTissue,
  stepSoftBodyPhysics,
  type SoftBodyInteractionInput,
} from '../../src/physics/softBodySolver';
import { createDefaultState } from '../../src/state/studioState';

function computeMirrorErr(positions: Float32Array): number {
  let max = 0;
  for (let j = 0; j <= SEG_U; j++) {
    for (let i = 0; i <= SEG_V; i++) {
      const p = (j * (SEG_V + 1) + i) * 3;
      const q = (j * (SEG_V + 1) + (SEG_V - i)) * 3;
      max = Math.max(
        max,
        Math.abs((positions[p] ?? 0) + (positions[q] ?? 0)),
        Math.abs((positions[p + 1] ?? 0) - (positions[q + 1] ?? 0)),
        Math.abs((positions[p + 2] ?? 0) - (positions[q + 2] ?? 0)),
      );
    }
  }
  return max;
}

function findAnteriorProbeVertex(restPos: Float32Array): { idx: number; nx: number; ny: number; nz: number } {
  let bestIdx = 0;
  for (let v = 1; v < VERT_COUNT; v++) {
    if ((restPos[v * 3 + 2] ?? 0) > (restPos[bestIdx * 3 + 2] ?? 0)) {
      bestIdx = v;
    }
  }
  return {
    idx: bestIdx,
    nx: 0,
    ny: 0,
    nz: 1,
  };
}

describe('softBodySolver regression checks', () => {
  it('bounds extreme grab edge stretch <= 3.0x rest length and preserves L/R mirror symmetry (#15)', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    const physics = {
      ...defaults.physics,
      stiffness: 6,
      force: 2,
      radius: 0.55,
    };

    rebuildMorphology(
      buffers,
      'torso',
      defaults.anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );

    const pos = buffers.positions;
    const rest = buffers.restPos;

    const imposeGrabPatch = (): void => {
      const jc = Math.round(SEG_U * 0.5);
      const ic = Math.round(SEG_V * 0.25);
      const R = 2;
      for (let j = Math.max(1, jc - R); j <= Math.min(SEG_U - 1, jc + R); j++) {
        for (let di = -R; di <= R; di++) {
          const w = Math.exp(-(di * di + (j - jc) * (j - jc)) / 0.5);
          const i = ic + di;
          const p = (j * (SEG_V + 1) + i) * 3;
          pos[p + 2] = (rest[p + 2] ?? 0) + 0.45 * w;
        }
      }
      for (let j = 0; j <= SEG_U; j++) {
        for (let i = 0; i <= SEG_V; i++) {
          const p = (j * (SEG_V + 1) + i) * 3;
          const q = (j * (SEG_V + 1) + (SEG_V - i)) * 3;
          if (i < SEG_V - i) {
            pos[q] = -(pos[p] ?? 0);
            pos[q + 1] = pos[p + 1] ?? 0;
            pos[q + 2] = pos[p + 2] ?? 0;
          } else if (i === SEG_V - i) {
            pos[p] = 0;
          }
        }
        const a = j * (SEG_V + 1) * 3;
        const e = (j * (SEG_V + 1) + SEG_V) * 3;
        pos[e] = pos[a] ?? 0;
        pos[e + 1] = pos[a + 1] ?? 0;
        pos[e + 2] = pos[a + 2] ?? 0;
      }
    };

    for (let s = 0; s < 30; s++) {
      imposeGrabPatch();
      stepSoftBodyPhysics(buffers, 1 / 60, {
        physics,
        anatomy: defaults.anatomy,
        viewMode: defaults.viewMode,
        baseHex: defaults.texture.baseHex,
      });
    }

    const MAX_RATIO = 3.0;
    const MIN_REST_M = 0.01;
    let maxRatio = 0;
    let bad = 0;

    const checkEdge = (p: number, q: number): void => {
      const r = Math.hypot(
        (rest[q] ?? 0) - (rest[p] ?? 0),
        (rest[q + 1] ?? 0) - (rest[p + 1] ?? 0),
        (rest[q + 2] ?? 0) - (rest[p + 2] ?? 0),
      );
      if (r < MIN_REST_M) return;
      const ratio =
        Math.hypot(
          (pos[q] ?? 0) - (pos[p] ?? 0),
          (pos[q + 1] ?? 0) - (pos[p + 1] ?? 0),
          (pos[q + 2] ?? 0) - (pos[p + 2] ?? 0),
        ) / r;
      if (!Number.isFinite(ratio)) {
        bad++;
        maxRatio = Infinity;
        return;
      }
      if (ratio > maxRatio) maxRatio = ratio;
      if (ratio > MAX_RATIO) bad++;
    };

    for (let j = 0; j <= SEG_U; j++) {
      for (let i = 0; i < SEG_V; i++) {
        const p = (j * (SEG_V + 1) + i) * 3;
        checkEdge(p, (j * (SEG_V + 1) + i + 1) * 3);
        if (j < SEG_U) checkEdge(p, ((j + 1) * (SEG_V + 1) + i) * 3);
      }
    }

    expect(bad).toBe(0);
    expect(maxRatio).toBeLessThanOrEqual(MAX_RATIO);
    expect(computeMirrorErr(pos)).toBeLessThan(1e-5);
  });

  it('keeps biomechanical pulse mirror-symmetric at steps 1 and 60 with non-vacuous motion (#20)', () => {
    const defaults = createDefaultState();
    const anatomy = {
      ...defaults.anatomy,
      breastAsymmetry: 0,
      chestOffsetX: 0,
    };
    const buffers = createMeshBuffers();

    rebuildMorphology(
      buffers,
      defaults.part,
      anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );
    settleSoftTissue(buffers, defaults.physics.gravity, defaults.texture.baseHex, defaults.viewMode);
    applyBiomechPulse(buffers, defaults.physics, anatomy);

    for (let s = 0; s < 60; s++) {
      stepSoftBodyPhysics(buffers, 1 / 60, {
        physics: defaults.physics,
        anatomy,
        viewMode: defaults.viewMode,
        baseHex: defaults.texture.baseHex,
      });
      if (s === 0 || s === 59) {
        expect(computeMirrorErr(buffers.positions)).toBeLessThan(1e-5);
      }
    }

    let maxMoved = 0;
    for (let k = 0; k < buffers.positions.length; k++) {
      maxMoved = Math.max(maxMoved, Math.abs((buffers.positions[k] ?? 0) - (buffers.restPos[k] ?? 0)));
    }
    expect(maxMoved).toBeGreaterThan(0.0005);
  });

  it('settles tissue onto the gravity-shifted anchor so idle steps move < 0.01 mm (#21)', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();

    for (const gravity of [0, 1, 2.5]) {
      const physics = { ...defaults.physics, gravity };
      rebuildMorphology(
        buffers,
        defaults.part,
        defaults.anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );
      settleSoftTissue(buffers, gravity, defaults.texture.baseHex, defaults.viewMode);

      const start = Float32Array.from(buffers.positions);
      for (let s = 0; s < 30; s++) {
        stepSoftBodyPhysics(buffers, 1 / 60, {
          physics,
          anatomy: defaults.anatomy,
          viewMode: defaults.viewMode,
          baseHex: defaults.texture.baseHex,
        });
      }

      let maxMove = 0;
      for (let k = 0; k < start.length; k++) {
        maxMove = Math.max(maxMove, Math.abs((buffers.positions[k] ?? 0) - (start[k] ?? 0)));
      }
      expect(maxMove).toBeLessThan(0.00001);
    }
  });

  it('substeps real-time simulation consistently between 60 fps and 25 fps (#22)', () => {
    const defaults = createDefaultState();
    const anatomy = {
      ...defaults.anatomy,
      breastAsymmetry: 0,
      chestOffsetX: 0,
    };
    const buffers = createMeshBuffers();

    rebuildMorphology(
      buffers,
      defaults.part,
      anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );
    settleSoftTissue(buffers, defaults.physics.gravity, defaults.texture.baseHex, defaults.viewMode);

    const pos = buffers.positions;
    const vel = buffers.velocities;
    const jc = Math.round(SEG_U * 0.5);
    const ic = Math.round(SEG_V * 0.25);
    for (let j = jc - 3; j <= jc + 3; j++) {
      for (let di = -3; di <= 3; di++) {
        const w = Math.exp(-(di * di + (j - jc) * (j - jc)) / 4);
        const p = (j * (SEG_V + 1) + (ic + di)) * 3;
        const q = (j * (SEG_V + 1) + (SEG_V - (ic + di))) * 3;
        pos[p + 2] = (pos[p + 2] ?? 0) + 0.025 * w;
        pos[q + 2] = pos[p + 2] ?? 0;
      }
    }
    const start = Float32Array.from(pos);

    const run = (steps: number, dt: number, snapAt: number[]) => {
      pos.set(start);
      vel.fill(0);
      const snaps: Float32Array[] = [];
      for (let s = 1; s <= steps; s++) {
        stepSoftBodyPhysics(buffers, dt, {
          physics: defaults.physics,
          anatomy,
          viewMode: defaults.viewMode,
          baseHex: defaults.texture.baseHex,
        });
        if (snapAt.includes(s)) snaps.push(Float32Array.from(pos));
      }
      return { snaps, mirror: computeMirrorErr(pos) };
    };

    const run60 = run(60, 1 / 60, [24, 60]);
    const run25 = run(25, 1 / 25, [10, 25]);

    for (let k = 0; k < 2; k++) {
      const a = run60.snaps[k];
      const b = run25.snaps[k];
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      if (!a || !b) continue;
      let maxDiff = 0;
      for (let n = 0; n < start.length; n++) {
        maxDiff = Math.max(maxDiff, Math.abs((a[n] ?? 0) - (b[n] ?? 0)));
      }
      expect(maxDiff).toBeLessThan(0.002);
    }

    expect(run60.mirror).toBeLessThan(1e-5);
    expect(run25.mirror).toBeLessThan(1e-5);
  });

  it('applies interactive poke, pressure, and grab forces, returns smoothed HUD peaks, and updates heatmap colors', () => {
    const defaults = createDefaultState();

    for (const tool of ['poke', 'pressure', 'grab'] as const) {
      const buffers = createMeshBuffers();
      rebuildMorphology(
        buffers,
        defaults.part,
        defaults.anatomy,
        defaults.texture.baseHex,
        'heatmap',
        false,
      );
      settleSoftTissue(buffers, defaults.physics.gravity, defaults.texture.baseHex, 'heatmap');

      const restColors = Float32Array.from(buffers.colors);
      const probe = findAnteriorProbeVertex(buffers.restPos);
      const hitPoint = {
        x: buffers.restPos[probe.idx * 3] ?? 0,
        y: buffers.restPos[probe.idx * 3 + 1] ?? 0,
        z: buffers.restPos[probe.idx * 3 + 2] ?? 0,
      };
      const hitNormal = { x: probe.nx, y: probe.ny, z: probe.nz };

      let prevPeakPressureKPa = 0;
      let lastPeaks = { peakDispMm: 0, peakPressureKPa: 0 };

      for (let step = 0; step < 5; step++) {
        const interaction: SoftBodyInteractionInput = {
          active: true,
          tool,
          hitPoint,
          hitNormal,
          grabStartPoint: hitPoint,
          grabTargetPoint: { x: hitPoint.x + 0.04, y: hitPoint.y - 0.02, z: hitPoint.z + 0.06 },
          prevPeakPressureKPa,
        };
        lastPeaks = stepSoftBodyPhysics(
          buffers,
          1 / 60,
          {
            physics: defaults.physics,
            anatomy: defaults.anatomy,
            viewMode: 'heatmap',
            baseHex: defaults.texture.baseHex,
          },
          interaction,
        );
        if (step === 0) {
          expect(lastPeaks.peakPressureKPa).toBeGreaterThan(0);
        }
        prevPeakPressureKPa = lastPeaks.peakPressureKPa;
      }

      expect(lastPeaks.peakDispMm).toBeGreaterThan(0.1);
      expect(lastPeaks.peakPressureKPa).toBeGreaterThan(0);

      // Verify exponential smoothing of prevPeakPressureKPa when contact releases
      const releasedPeaks = stepSoftBodyPhysics(
        buffers,
        1 / 60,
        {
          physics: defaults.physics,
          anatomy: defaults.anatomy,
          viewMode: 'heatmap',
          baseHex: defaults.texture.baseHex,
        },
        {
          active: false,
          tool,
          hitPoint,
          hitNormal,
          grabStartPoint: hitPoint,
          grabTargetPoint: hitPoint,
          prevPeakPressureKPa,
        },
      );
      expect(releasedPeaks.peakPressureKPa).toBeCloseTo(prevPeakPressureKPa * 0.75, 10);

      // Verify deformation occurred and heatmap colors were updated
      let maxDisp = 0;
      for (let k = 0; k < buffers.positions.length; k++) {
        maxDisp = Math.max(maxDisp, Math.abs((buffers.positions[k] ?? 0) - (buffers.restPos[k] ?? 0)));
      }
      expect(maxDisp).toBeGreaterThan(0.0001);

      let maxColorDelta = 0;
      for (let k = 0; k < buffers.colors.length; k++) {
        maxColorDelta = Math.max(maxColorDelta, Math.abs((buffers.colors[k] ?? 0) - (restColors[k] ?? 0)));
      }
      expect(maxColorDelta).toBeGreaterThan(0.001);
    }

    // Verify orbit tool never applies touch deformation even if active is true
    const orbitBuffers = createMeshBuffers();
    rebuildMorphology(
      orbitBuffers,
      defaults.part,
      defaults.anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );
    settleSoftTissue(orbitBuffers, defaults.physics.gravity, defaults.texture.baseHex, defaults.viewMode);
    const orbitPeaks = stepSoftBodyPhysics(
      orbitBuffers,
      1 / 60,
      {
        physics: defaults.physics,
        anatomy: defaults.anatomy,
        viewMode: defaults.viewMode,
        baseHex: defaults.texture.baseHex,
      },
      {
        active: true,
        tool: 'orbit',
        hitPoint: { x: 0, y: 0, z: 0.3 },
        hitNormal: { x: 0, y: 0, z: 1 },
        grabStartPoint: { x: 0, y: 0, z: 0.3 },
        grabTargetPoint: { x: 0.2, y: 0.2, z: 0.5 },
        prevPeakPressureKPa: 0,
      },
    );
    expect(orbitPeaks.peakDispMm).toBe(0);
    expect(orbitPeaks.peakPressureKPa).toBe(0);
  });
});
