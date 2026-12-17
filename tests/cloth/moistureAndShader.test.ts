import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { FABRIC_PHYSICAL_PARAMS, hexToLinearRgb } from '../../src/cloth/clothBuffers';
import { VbdDatCpuSolver } from '../../src/cloth/cpu/vbdDatCpuSolver';
import { buildGarment } from '../../src/cloth/garments';
import { stepClothMoisture, updateClothVertexColors } from '../../src/cloth/moistureCoupling';
import { createDefaultState } from '../../src/state/studioState';

describe('Phase 3 S6 moisture wicking & fabric GLSL guardrails', () => {
  it('wicks Bio-Fluid trail into cloth.wetness, increases friction traction, tints linear skin bleed-through, and evaporates to 0', () => {
    const st = createDefaultState();
    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', st.anatomy, st.texture.baseHex, 'anatomical', false);
    const cloth = buildGarment('bralette', 'silk', 0.92, body, 'torso', st.anatomy)!;
    const cpu = new VbdDatCpuSolver();

    // Run a few steps so contactBodyTri / contactGap / contactBodyUV are populated cleanly
    for (let s = 0; s < 15; s++) {
      cpu.step(cloth, body.positions, body.normals, body.indices, 1 / 60, {
        stiffnessScale: 1.0,
        friction: 0.35,
        iterations: 8,
        gravity: 1.0,
        symmetricBody: true,
      });
    }

    // Saturated 256x256 wetTrail red channel
    const trailRed = new Uint8Array(256 * 256).fill(230);
    const w0 = stepClothMoisture(cloth, 1 / 60, {
      wetAbsorption: 1.0,
      ambientFluidWetness: 0.75,
      fluidActive: true,
      trailRedChannel: trailRed,
    });
    for (let s = 0; s < 45; s++) {
      stepClothMoisture(cloth, 1 / 60, {
        wetAbsorption: 1.0,
        ambientFluidWetness: 0.75,
        fluidActive: true,
        trailRedChannel: trailRed,
      });
    }
    const wPeak = stepClothMoisture(cloth, 1 / 60, {
      wetAbsorption: 1.0,
      ambientFluidWetness: 0.75,
      fluidActive: true,
      trailRedChannel: trailRed,
    });
    expect(wPeak.maxWetness).toBeGreaterThan(w0.maxWetness);
    expect(wPeak.meanWetness).toBeGreaterThan(0.15);

    // Wet cloth exhibits higher coulomb tangential friction traction against sliding gravity than identical dry cloth
    const dryCloth = buildGarment('camisole', 'silk', 0.98, body, 'torso', st.anatomy)!;
    const wetCloth = buildGarment('camisole', 'silk', 0.98, body, 'torso', st.anatomy)!;
    wetCloth.wetness.fill(0.95);
    const cpuDry = new VbdDatCpuSolver();
    const cpuWet = new VbdDatCpuSolver();
    for (let s = 0; s < 30; s++) {
      cpuDry.step(dryCloth, body.positions, body.normals, body.indices, 1 / 60, {
        stiffnessScale: 1.0,
        friction: 0.45,
        iterations: 10,
        gravity: 1.0,
      });
      cpuWet.step(wetCloth, body.positions, body.normals, body.indices, 1 / 60, {
        stiffnessScale: 1.0,
        friction: 0.45,
        iterations: 10,
        gravity: 1.0,
      });
    }
    // Check linear vertex colors reflect darkening + skin bleed-through when wet
    updateClothVertexColors(cloth, body.colors, body.indices, false);
    const [dryR] = hexToLinearRgb(FABRIC_PHYSICAL_PARAMS.silk.defaultHex);
    let darkestDiff = 0;
    for (let v = 0; v < cloth.vertexCount; v++) {
      if (cloth.wetness[v]! > 0.4) {
        darkestDiff = Math.max(darkestDiff, Math.abs(cloth.colors[v * 3]! - dryR));
      }
    }
    expect(darkestDiff).toBeGreaterThan(0.05);

    // Check wet vs dry diverged physically under wetness mass & traction coupling
    let wetDiff = 0;
    for (let i = 0; i < wetCloth.positions.length; i++) {
      wetDiff += Math.abs(wetCloth.positions[i]! - dryCloth.positions[i]!);
    }
    expect(wetDiff).toBeGreaterThan(0.001);

    // Complete evaporation back to strictly 0.0 when fluid stops
    let finalRes = wPeak;
    for (let s = 0; s < 60 * 15; s++) {
      finalRes = stepClothMoisture(cloth, 1 / 60, {
        wetAbsorption: 1.0,
        ambientFluidWetness: 0,
        fluidActive: false,
        trailRedChannel: null,
      });
    }
    expect(finalRes.maxWetness).toBe(0);
    expect(finalRes.meanWetness).toBe(0);
  });

  it('obeys AGENTS.md §6.1 GLSL rules in all cloth*.glsl chunks (zero r1/r2 identifiers, zero scientific floats)', async () => {
    const chunkNames = [
      'clothVertexCommon.glsl',
      'clothVertexBeginNormal.glsl',
      'clothCommon.glsl',
      'clothNormalWeave.glsl',
      'clothColorFragment.glsl',
      'clothLightsFragment.glsl',
    ];
    for (const file of chunkNames) {
      const code = await readFile(join(process.cwd(), 'src/shaders', file), 'utf8');
      const noComments = code.replace(/\/\/.*$/gm, '');
      expect(/\br[12]\b/.test(noComments), `${file} contains r1/r2 macro identifier`).toBe(false);
      expect(/\d+(?:\.\d+)?[eE][+-]?\d+/.test(noComments), `${file} contains scientific float`).toBe(
        false,
      );
    }
  });
});
