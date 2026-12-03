import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, VERT_COUNT, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { computeRestNormals } from '../../src/anatomy/normals';
import { updateVertexColors } from '../../src/anatomy/vertexColors';
import { PART_IDS, createDefaultState, type PartId } from '../../src/state/studioState';

interface GoldenConfig {
  part: PartId;
  gender: number;
  age: number;
  samples: number[];
  sha256: string;
}

interface GoldenFullEntry {
  part: PartId;
  gender: number;
  age: number;
  restPosF32LE: string;
  sha256: string;
}

interface GoldenAnatomyFixture {
  format: string;
  vertexCount: number;
  stride: number;
  configs: GoldenConfig[];
  full: GoldenFullEntry[];
}

const root = join(__dirname, '..', '..');
const fixture = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/golden/anatomy.json'), 'utf8'),
) as GoldenAnatomyFixture;

function sha256Float32(arr: Float32Array): string {
  return createHash('sha256')
    .update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength))
    .digest('hex');
}

function stride7(arr: Float32Array): number[] {
  const out: number[] = [];
  const n = arr.length / 3;
  for (let v = 0; v < n; v += 7) {
    out.push(
      Number((arr[v * 3] ?? 0).toPrecision(7)),
      Number((arr[v * 3 + 1] ?? 0).toPrecision(7)),
      Number((arr[v * 3 + 2] ?? 0).toPrecision(7)),
    );
  }
  return out;
}

function mirrorErr(arr: Float32Array): number {
  let max = 0;
  for (let j = 0; j <= SEG_U; j++) {
    for (let i = 0; i <= SEG_V; i++) {
      const a = (j * (SEG_V + 1) + i) * 3;
      const b = (j * (SEG_V + 1) + (SEG_V - i)) * 3;
      max = Math.max(
        max,
        Math.abs((arr[a] ?? 0) + (arr[b] ?? 0)),
        Math.abs((arr[a + 1] ?? 0) - (arr[b + 1] ?? 0)),
        Math.abs((arr[a + 2] ?? 0) - (arr[b + 2] ?? 0)),
      );
    }
  }
  return max;
}

function signedVolume(positions: Float32Array, indices: Uint16Array): number {
  let vol = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = (indices[t] ?? 0) * 3;
    const b = (indices[t + 1] ?? 0) * 3;
    const c = (indices[t + 2] ?? 0) * 3;
    const ax = positions[a] ?? 0;
    const ay = positions[a + 1] ?? 0;
    const az = positions[a + 2] ?? 0;
    const bx = positions[b] ?? 0;
    const by = positions[b + 1] ?? 0;
    const bz = positions[b + 2] ?? 0;
    const cx = positions[c] ?? 0;
    const cy = positions[c + 1] ?? 0;
    const cz = positions[c + 2] ?? 0;
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return vol / 6;
}

function allFinite(arr: Float32Array): boolean {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) return false;
  }
  return true;
}

describe('golden rest-pose parity & mesh topology invariants', () => {
  it('matches all 30 golden configs (SHA-256 and every-7th-vertex samples), mirror error, finiteness, and seam normals', () => {
    expect(fixture.vertexCount).toBe(VERT_COUNT);
    expect(fixture.configs).toHaveLength(30);

    const defaults = createDefaultState();
    const buffers = createMeshBuffers();

    for (const cfg of fixture.configs) {
      const anatomy = {
        ...defaults.anatomy,
        gender: cfg.gender,
        age: cfg.age,
      };
      rebuildMorphology(
        buffers,
        cfg.part,
        anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );

      expect(sha256Float32(buffers.restPos)).toBe(cfg.sha256);
      expect(stride7(buffers.restPos)).toEqual(cfg.samples);
      expect(mirrorErr(buffers.restPos)).toBeLessThan(1e-5);
      expect(allFinite(buffers.positions)).toBe(true);
      expect(allFinite(buffers.normals)).toBe(true);
      expect(allFinite(buffers.colors)).toBe(true);

      // Seam normal columns i = 0 and i = SEG_V must be identical
      for (let j = 0; j <= SEG_U; j++) {
        const i0 = (j * (SEG_V + 1)) * 3;
        const iEnd = (j * (SEG_V + 1) + SEG_V) * 3;
        expect(buffers.normals[i0]).toBe(buffers.normals[iEnd]);
        expect(buffers.normals[i0 + 1]).toBe(buffers.normals[iEnd + 1]);
        expect(buffers.normals[i0 + 2]).toBe(buffers.normals[iEnd + 2]);
      }
    }
  });

  it('matches all 3 full Float32LE base64 buffers byte-for-byte', () => {
    expect(fixture.full).toHaveLength(3);

    const defaults = createDefaultState();
    const buffers = createMeshBuffers();

    for (const entry of fixture.full) {
      const anatomy = {
        ...defaults.anatomy,
        gender: entry.gender,
        age: entry.age,
      };
      rebuildMorphology(
        buffers,
        entry.part,
        anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );

      const expected = Buffer.from(entry.restPosF32LE, 'base64');
      const actual = Buffer.from(
        buffers.restPos.buffer,
        buffers.restPos.byteOffset,
        buffers.restPos.byteLength,
      );
      expect(actual.length).toBe(expected.length);
      expect(actual.equals(expected)).toBe(true);
      expect(sha256Float32(buffers.restPos)).toBe(entry.sha256);
    }
  });

  it('has outward CCW winding (positive signed volume) for all 5 parts', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();

    for (const part of PART_IDS) {
      rebuildMorphology(
        buffers,
        part,
        defaults.anatomy,
        defaults.texture.baseHex,
        defaults.viewMode,
        false,
      );
      expect(signedVolume(buffers.restPos, buffers.indices)).toBeGreaterThan(0);
    }
  });

  it('computeRestNormals matches rest normals even after live deformation and computeSmoothNormals resets stale out buffers', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(
      buffers,
      'torso',
      defaults.anatomy,
      defaults.texture.baseHex,
      defaults.viewMode,
      false,
    );

    // Check UVs at corners and anterior midline
    expect(buffers.uvs[0]).toBe(0);
    expect(buffers.uvs[1]).toBe(0);
    const midIdx = ((SEG_U >> 1) * (SEG_V + 1) + (SEG_V >> 1));
    expect(buffers.uvs[midIdx * 2]).toBeCloseTo(0.5, 6);
    expect(buffers.uvs[midIdx * 2 + 1]).toBeCloseTo(0.5, 6);
    const lastIdx = VERT_COUNT - 1;
    expect(buffers.uvs[lastIdx * 2]).toBe(1);
    expect(buffers.uvs[lastIdx * 2 + 1]).toBe(1);

    const restNormalsBefore = new Float32Array(buffers.normals);

    // Perturb live positions
    for (let k = 0; k < buffers.positions.length; k += 3) {
      buffers.positions[k + 2] = (buffers.positions[k + 2] ?? 0) + 0.03 * Math.sin((buffers.positions[k + 1] ?? 0) * 40);
    }

    const recomputedRestNormals = computeRestNormals(buffers);
    expect(Buffer.from(recomputedRestNormals.buffer).equals(Buffer.from(restNormalsBefore.buffer))).toBe(true);

    // Ensure rebuildMorphology overwrites pre-populated normals buffer cleanly
    buffers.normals.fill(99);
    rebuildMorphology(buffers, 'torso', defaults.anatomy, defaults.texture.baseHex, defaults.viewMode, false);
    expect(Buffer.from(buffers.normals.buffer).equals(Buffer.from(restNormalsBefore.buffer))).toBe(true);
  });

  it('supports preserveMotion displacement retention and zeroing velocities when false', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(buffers, 'torso', defaults.anatomy, defaults.texture.baseHex, 'anatomical', false);

    // Inject known live displacement & velocity
    buffers.positions[100 * 3] = (buffers.restPos[100 * 3] ?? 0) + 0.1;
    buffers.velocities[100 * 3] = 2.5;

    const updatedAnatomy = { ...defaults.anatomy, girth: 1.08 };
    rebuildMorphology(buffers, 'torso', updatedAnatomy, defaults.texture.baseHex, 'anatomical', true);
    expect((buffers.positions[100 * 3] ?? 0) - (buffers.restPos[100 * 3] ?? 0)).toBeCloseTo(0.065, 5);
    expect(buffers.velocities[100 * 3]).toBe(2.5);

    rebuildMorphology(buffers, 'torso', updatedAnatomy, defaults.texture.baseHex, 'anatomical', false);
    expect(buffers.positions[100 * 3]).toBe(buffers.restPos[100 * 3]);
    expect(buffers.velocities[100 * 3]).toBe(0);
  });

  it('computes linear anatomical and heatmap vertex colors accurately', () => {
    const defaults = createDefaultState();
    const buffers = createMeshBuffers();
    const femAnatomy = { ...defaults.anatomy, gender: 0 };
    rebuildMorphology(buffers, 'torso', femAnatomy, defaults.texture.baseHex, 'anatomical', false);

    // Find a neutral dermis vertex (areolaMask === 0, shadeMod === 0) and verify linear conversion
    const expectedLinearBase = new Color(defaults.texture.baseHex).convertSRGBToLinear();
    let neutralIdx = -1;
    let areolaIdx = -1;
    for (let idx = 0; idx < VERT_COUNT; idx++) {
      if (neutralIdx === -1 && buffers.areolaMask[idx] === 0 && buffers.shadeMod[idx] === 0) {
        neutralIdx = idx;
      }
      if (areolaIdx === -1 && (buffers.areolaMask[idx] ?? 0) > 0.5) {
        areolaIdx = idx;
      }
    }
    expect(neutralIdx).toBeGreaterThanOrEqual(0);
    expect(areolaIdx).toBeGreaterThanOrEqual(0);

    expect(buffers.colors[neutralIdx * 3]).toBeCloseTo(expectedLinearBase.r, 5);
    expect(buffers.colors[neutralIdx * 3 + 1]).toBeCloseTo(expectedLinearBase.g, 5);
    expect(buffers.colors[neutralIdx * 3 + 2]).toBeCloseTo(expectedLinearBase.b, 5);
    // Areola vertex must be darker/shifted toward linear melanin tint
    expect(buffers.colors[areolaIdx * 3] ?? 1).toBeLessThan(expectedLinearBase.r);

    // Wireframe mode preserves anatomical linear colors
    const anatomicalSnapshot = new Float32Array(buffers.colors);
    updateVertexColors(buffers, defaults.texture.baseHex, 'wireframe');
    expect(Buffer.from(buffers.colors.buffer).equals(Buffer.from(anatomicalSnapshot.buffer))).toBe(true);

    // Heatmap at rest (strain = 0): blue/cyan band from compliance alone
    updateVertexColors(buffers, defaults.texture.baseHex, 'heatmap');
    const restHeatR = buffers.colors[neutralIdx * 3] ?? 0;
    const restHeatB = buffers.colors[neutralIdx * 3 + 2] ?? 0;
    expect(restHeatB).toBeGreaterThan(restHeatR);
    expect(allFinite(buffers.colors)).toBe(true);

    // Moderate strain puts neutralIdx in the middle emerald->amber heatmap band (0.35 <= heat < 0.70)
    buffers.compliance[neutralIdx] = 0;
    buffers.positions[neutralIdx * 3 + 2] = (buffers.restPos[neutralIdx * 3 + 2] ?? 0) + 0.032;
    updateVertexColors(buffers, defaults.texture.baseHex, 'heatmap');
    const midHeatG = buffers.colors[neutralIdx * 3 + 1] ?? 0;
    expect(midHeatG).toBeGreaterThan(0.45);

    // High strain on neutralIdx pushes heatmap into crimson band (heat >= 0.70 -> clamped 1.0)
    buffers.positions[neutralIdx * 3 + 2] = (buffers.restPos[neutralIdx * 3 + 2] ?? 0) + 0.1;
    updateVertexColors(buffers, defaults.texture.baseHex, 'heatmap');
    const expectedCrimson = new Color().setRGB(0.92, 0.16, 0.14).convertSRGBToLinear();
    expect(buffers.colors[neutralIdx * 3]).toBeCloseTo(expectedCrimson.r, 5);
    expect(buffers.colors[neutralIdx * 3 + 1]).toBeCloseTo(expectedCrimson.g, 5);
    expect(buffers.colors[neutralIdx * 3 + 2]).toBeCloseTo(expectedCrimson.b, 5);
  });
});
