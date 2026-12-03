import { describe, expect, it } from 'vitest';
import {
  computeFluidAppearance,
  fluidTypeToIndex,
  hasNoActiveDroplets,
} from '../../src/fluids/fluidAppearance';
import { FLUID_LABELS, PART_LABELS } from '../../src/state/labels';
import { FLUID_TYPES, PART_IDS } from '../../src/state/studioState';

describe('fluidAppearance', () => {
  it('maps fluid types to shader indices identically to skinShader', () => {
    expect(fluidTypeToIndex('none')).toBe(0);
    expect(fluidTypeToIndex('sweat')).toBe(1);
    expect(fluidTypeToIndex('oil')).toBe(2);
    expect(fluidTypeToIndex('serum')).toBe(3);
  });

  it('computes exact colors, opacities, roughness, clearcoat, clearTrails, and subtitle across all fluid types', () => {
    const baseRoughness = 0.46;

    const none = computeFluidAppearance('torso', { type: 'none', wetness: 0.0 }, baseRoughness);
    expect(none).toEqual({
      fluidType: 'none',
      fluidIndex: 0,
      wetness: 0.0,
      baseRoughness,
      skinRoughness: 0.46,
      clearcoat: 0.0,
      clearcoatRoughness: 0.36,
      dropletColorHex: '#eef8ff',
      dropletOpacity: 0.0,
      trailColorHex: '#eef8ff',
      trailOpacity: 0.0,
      clearTrails: true,
      hudSubtitle: `${PART_LABELS.torso} • ${FLUID_LABELS.none}`,
    });

    const sweat = computeFluidAppearance('arm', { type: 'sweat', wetness: 0.5 }, baseRoughness);
    expect(sweat.fluidIndex).toBe(1);
    expect(sweat.dropletColorHex).toBe('#f0f8ff');
    expect(sweat.dropletOpacity).toBe(0.76);
    expect(sweat.trailColorHex).toBe('#f0f8ff');
    expect(sweat.trailOpacity).toBe(0.52);
    expect(sweat.clearTrails).toBe(false);
    expect(sweat.skinRoughness).toBeCloseTo(0.285, 12);
    expect(sweat.clearcoat).toBeCloseTo(0.45, 12);
    expect(sweat.clearcoatRoughness).toBeCloseTo(0.205, 12);
    expect(sweat.hudSubtitle).toBe(`${PART_LABELS.arm} • ${FLUID_LABELS.sweat}`);

    const oil = computeFluidAppearance('leg', { type: 'oil', wetness: 0.75 }, baseRoughness);
    expect(oil.fluidIndex).toBe(2);
    expect(oil.dropletColorHex).toBe('#fff5e0');
    expect(oil.dropletOpacity).toBe(0.82);
    expect(oil.trailColorHex).toBe('#fff5e0');
    expect(oil.trailOpacity).toBe(0.60);
    expect(oil.clearTrails).toBe(false);
    expect(oil.skinRoughness).toBeCloseTo(baseRoughness + (0.11 - baseRoughness) * 0.75, 12);
    expect(oil.clearcoat).toBeCloseTo(0.75 * 0.90, 12);
    expect(oil.clearcoatRoughness).toBeCloseTo(0.36 + (0.05 - 0.36) * 0.75, 12);
    expect(oil.hudSubtitle).toBe(`${PART_LABELS.leg} • ${FLUID_LABELS.oil}`);

    const serum = computeFluidAppearance('glutes', { type: 'serum', wetness: 1.0 }, baseRoughness);
    expect(serum.fluidIndex).toBe(3);
    expect(serum.dropletColorHex).toBe('#ffe7c4');
    expect(serum.dropletOpacity).toBe(0.88);
    expect(serum.trailColorHex).toBe('#ffe7c4');
    expect(serum.trailOpacity).toBe(0.68);
    expect(serum.clearTrails).toBe(false);
    expect(serum.skinRoughness).toBeCloseTo(0.11, 12);
    expect(serum.clearcoat).toBeCloseTo(0.90, 12);
    expect(serum.clearcoatRoughness).toBeCloseTo(0.05, 12);
    expect(serum.hudSubtitle).toBe(`${PART_LABELS.glutes} • ${FLUID_LABELS.serum}`);

    for (const part of PART_IDS) {
      for (const fType of FLUID_TYPES) {
        const desc = computeFluidAppearance(part, { type: fType, wetness: 0.3 }, 0.4);
        expect(desc.hudSubtitle).toBe(`${PART_LABELS[part]} • ${FLUID_LABELS[fType]}`);
      }
    }
  });

  it('detects active droplet absence at type === none or floor(secretionRate * maxDroplets) === 0', () => {
    expect(hasNoActiveDroplets({ type: 'none', secretionRate: 1.0 })).toBe(true);
    expect(hasNoActiveDroplets({ type: 'sweat', secretionRate: 0.0 })).toBe(true);
    expect(hasNoActiveDroplets({ type: 'sweat', secretionRate: 0.99 / 220 })).toBe(true);
    expect(hasNoActiveDroplets({ type: 'sweat', secretionRate: 1.0 / 220 })).toBe(false);
    expect(hasNoActiveDroplets({ type: 'oil', secretionRate: 0.6 })).toBe(false);
    expect(hasNoActiveDroplets({ type: 'serum', secretionRate: 0.05 }, 10)).toBe(true);
    expect(hasNoActiveDroplets({ type: 'serum', secretionRate: 0.1 }, 10)).toBe(false);
  });
});
