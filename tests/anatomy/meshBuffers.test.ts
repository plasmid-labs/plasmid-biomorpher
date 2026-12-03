import { describe, expect, it } from 'vitest';
import { SEG_U, SEG_V, VERT_COUNT, buildIndices, createMeshBuffers } from '../../src/anatomy/meshBuffers';

describe('meshBuffers contract', () => {
  it('matches the v3.7 grid (93 x 85 vertices, golden vertexCount 7905)', () => {
    expect(VERT_COUNT).toBe(7905);
    expect(SEG_U).toBe(92);
    expect(SEG_V).toBe(84);
  });

  it('builds 2 triangles per quad with in-range Uint16 indices', () => {
    const idx = buildIndices();
    expect(idx).toBeInstanceOf(Uint16Array);
    expect(idx.length).toBe(SEG_U * SEG_V * 6);
    expect(Math.max(...idx)).toBe(VERT_COUNT - 1);
  });

  it('mirrors quad diagonals across i = SEG_V / 2', () => {
    const idx = buildIndices();
    // First quad (i = 0, left half): a,b,c / b,d,c
    expect(Array.from(idx.slice(0, 6))).toEqual([0, 1, 85, 1, 86, 85]);
    // Quad i = SEG_V / 2 (right half): a,b,d / a,d,c
    const q = (SEG_V >> 1) * 6;
    const a = SEG_V >> 1;
    expect(Array.from(idx.slice(q, q + 6))).toEqual([a, a + 1, a + 86, a, a + 86, a + 85]);
  });

  it('allocates independent zeroed buffers of the right sizes', () => {
    const m = createMeshBuffers();
    expect(m.positions.length).toBe(VERT_COUNT * 3);
    expect(m.uvs.length).toBe(VERT_COUNT * 2);
    expect(m.areolaMask.length).toBe(VERT_COUNT);
    expect(m.chestSide).toBeInstanceOf(Int8Array);
    expect(createMeshBuffers().positions).not.toBe(m.positions);
  });
});
