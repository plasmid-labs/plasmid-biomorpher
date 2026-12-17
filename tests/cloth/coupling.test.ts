import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { updateVertexColors } from '../../src/anatomy/vertexColors';
import { ClothEngine } from '../../src/cloth/clothEngine';
import { accumulateBodyReactionForces } from '../../src/cloth/coupling';
import { stepSoftBodyPhysics } from '../../src/physics/softBodySolver';
import { createDefaultState } from '../../src/state/studioState';

function measureBodyMirrorError(body: ReturnType<typeof createMeshBuffers>, centerLineX: number): number {
  const stride = SEG_V + 1;
  let maxErr = 0;
  for (let j = 0; j <= SEG_U; j++) {
    for (let i = 0; i <= SEG_V; i++) {
      const iMir = SEG_V - i;
      const a = (j * stride + i) * 3;
      const b = (j * stride + iMir) * 3;
      maxErr = Math.max(
        maxErr,
        Math.abs(body.positions[a]! + body.positions[b]! - 2 * centerLineX),
        Math.abs(body.positions[a + 1]! - body.positions[b + 1]!),
        Math.abs(body.positions[a + 2]! - body.positions[b + 2]!),
      );
    }
  }
  return maxErr;
}

describe('Phase 3 S5 Two-way cloth-tissue coupling & Stress Map', () => {
  it('conserves Newton 3rd law linear momentum (sum F_cloth + sum F_body < 1e-4)', () => {
    const state = createDefaultState();
    state.anatomy.chestVolume = 1.35;
    state.anatomy.gender = 0.0;
    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);

    const engine = new ClothEngine();
    state.cloth.garment = 'bralette';
    state.cloth.fabric = 'compression-lycra';
    state.cloth.fitScale = 0.89;
    engine.syncGarment(state.cloth, 'torso', body, state.anatomy);

    const reactionForces = new Float32Array(body.positions.length);
    for (let s = 0; s < 25; s++) {
      const res = engine.step(body, 1 / 60, state.cloth, state.physics.gravity, {
        symmetricBody: true,
      });
      if (s === 24 && res.coupling) {
        const cloth = engine.getCloth()!;
        const direct = accumulateBodyReactionForces(cloth, body, reactionForces, {
          symmetricBody: true,
        });
        const residualX = direct.totalClothForce[0] + direct.totalBodyReaction[0];
        const residualY = direct.totalClothForce[1] + direct.totalBodyReaction[1];
        const residualZ = direct.totalClothForce[2] + direct.totalBodyReaction[2];
        const residualMag = Math.hypot(residualX, residualY, residualZ);
        expect(residualMag).toBeLessThan(1e-4);
        expect(direct.peakBodyPressure).toBeGreaterThan(0);
      }
    }
  });

  it('compresses/supports compliant bust tissue under a tight bralette, lights Stress Map heatmap, rebounds on removal, and preserves mirror symmetry', () => {
    const state = createDefaultState();
    state.anatomy.gender = 0.0;
    state.anatomy.chestVolume = 1.35;
    state.anatomy.breastAsymmetry = 0.0;
    state.anatomy.chestOffsetX = 0.0;

    // Reference ungarmented equilibrium
    const freeBody = createMeshBuffers();
    rebuildMorphology(freeBody, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);
    for (let s = 0; s < 90; s++) {
      stepSoftBodyPhysics(freeBody, 1 / 60, {
        physics: state.physics,
        anatomy: state.anatomy,
        viewMode: 'anatomical',
        baseHex: state.texture.baseHex,
      });
    }

    // Garmented coupled body
    const clothedBody = createMeshBuffers();
    rebuildMorphology(clothedBody, 'torso', state.anatomy, state.texture.baseHex, 'anatomical', false);
    const engine = new ClothEngine();
    state.cloth.garment = 'bralette';
    state.cloth.fabric = 'compression-lycra';
    state.cloth.fitScale = 0.89;
    state.cloth.stiffnessScale = 1.4;
    engine.syncGarment(state.cloth, 'torso', clothedBody, state.anatomy);

    for (let s = 0; s < 90; s++) {
      engine.step(clothedBody, 1 / 60, state.cloth, state.physics.gravity, {
        symmetricBody: true,
      });
      stepSoftBodyPhysics(clothedBody, 1 / 60, {
        physics: state.physics,
        anatomy: state.anatomy,
        viewMode: 'anatomical',
        baseHex: state.texture.baseHex,
        clothReactionForces: engine.getReactionForces(),
      });
    }

    // Measure peak tissue displacement vs ungarmented baseline across high-compliance bust region
    let maxCompressionM = 0;
    let maxPressure = 0;
    let peakBustIdx = -1;
    for (let idx = 0; idx < freeBody.compliance.length; idx++) {
      if ((clothedBody.clothPressure[idx] ?? 0) > maxPressure) {
        maxPressure = clothedBody.clothPressure[idx]!;
      }
      if ((freeBody.compliance[idx] ?? 0) > 0.3) {
        const p3 = idx * 3;
        const dist = Math.hypot(
          clothedBody.positions[p3]! - freeBody.positions[p3]!,
          clothedBody.positions[p3 + 1]! - freeBody.positions[p3 + 1]!,
          clothedBody.positions[p3 + 2]! - freeBody.positions[p3 + 2]!,
        );
        if (dist > maxCompressionM) {
          maxCompressionM = dist;
          peakBustIdx = idx;
        }
      }
    }

    expect(maxCompressionM).toBeGreaterThan(0.0005); // > 0.5 mm visible soft-tissue compression/support
    expect(maxPressure).toBeGreaterThan(0.05);
    expect(measureBodyMirrorError(clothedBody, 0)).toBeLessThan(1e-5);

    // Heatmap Stress Map lights up higher red-channel energy than unpressured mesh
    const noPressColors = new Float32Array(clothedBody.colors.length);
    const savedPressure = new Float32Array(clothedBody.clothPressure);
    clothedBody.clothPressure.fill(0);
    updateVertexColors(clothedBody, state.texture.baseHex, 'heatmap');
    noPressColors.set(clothedBody.colors);
    clothedBody.clothPressure.set(savedPressure);
    updateVertexColors(clothedBody, state.texture.baseHex, 'heatmap');

    let colorDiff = 0;
    for (let k = 0; k < clothedBody.colors.length; k++) {
      colorDiff += Math.abs(clothedBody.colors[k]! - noPressColors[k]!);
    }
    expect(colorDiff).toBeGreaterThan(0.1);

    // Switching garment back to 'none' removes reaction forces and lets tissue rebound toward baseline
    state.cloth.garment = 'none';
    engine.syncGarment(state.cloth, 'torso', clothedBody, state.anatomy);
    expect(engine.getReactionForces()).toBeUndefined();

    for (let s = 0; s < 120; s++) {
      stepSoftBodyPhysics(clothedBody, 1 / 60, {
        physics: state.physics,
        anatomy: state.anatomy,
        viewMode: 'anatomical',
        baseHex: state.texture.baseHex,
        clothReactionForces: engine.getReactionForces(),
      });
    }
    if (peakBustIdx >= 0) {
      const p3 = peakBustIdx * 3;
      const residualAfterRelease = Math.hypot(
        clothedBody.positions[p3]! - freeBody.positions[p3]!,
        clothedBody.positions[p3 + 1]! - freeBody.positions[p3 + 1]!,
        clothedBody.positions[p3 + 2]! - freeBody.positions[p3 + 2]!,
      );
      expect(residualAfterRelease).toBeLessThan(maxCompressionM * 0.45);
    }
  }, 25_000);
});
