// Decoupled fluid appearance descriptor and droplet activity predicate (index.html §8, L2335–2388).
import { lerp } from '../core/math';
import { FLUID_LABELS, PART_LABELS } from '../state/labels';
import type { FluidState, FluidType, PartId } from '../state/studioState';

export interface FluidAppearanceDescriptor {
  fluidType: FluidType;
  fluidIndex: number;
  wetness: number;
  baseRoughness: number;
  skinRoughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  dropletColorHex: string;
  dropletOpacity: number;
  trailColorHex: string;
  trailOpacity: number;
  clearTrails: boolean;
  hudSubtitle: string;
}

export function fluidTypeToIndex(fluidType: FluidType): number {
  if (fluidType === 'sweat') return 1;
  if (fluidType === 'oil') return 2;
  if (fluidType === 'serum') return 3;
  return 0;
}

export function computeFluidAppearance(
  part: PartId,
  fluid: Pick<Readonly<FluidState>, 'type' | 'wetness'>,
  baseRoughness: number,
): FluidAppearanceDescriptor {
  const fType = fluid.type;
  const fluidIndex = fluidTypeToIndex(fType);

  let dropletColorHex = '#eef8ff';
  let dropletOpacity = 0.0;
  let trailColorHex = '#eef8ff';
  let trailOpacity = 0.0;
  let clearTrails = false;

  if (fType === 'sweat') {
    dropletColorHex = '#f0f8ff';
    dropletOpacity = 0.76;
    trailColorHex = '#f0f8ff';
    trailOpacity = 0.52;
  } else if (fType === 'oil') {
    dropletColorHex = '#fff5e0';
    dropletOpacity = 0.82;
    trailColorHex = '#fff5e0';
    trailOpacity = 0.60;
  } else if (fType === 'serum') {
    dropletColorHex = '#ffe7c4';
    dropletOpacity = 0.88;
    trailColorHex = '#ffe7c4';
    trailOpacity = 0.68;
  } else {
    clearTrails = true;
  }

  return {
    fluidType: fType,
    fluidIndex,
    wetness: fluid.wetness,
    baseRoughness,
    skinRoughness: lerp(baseRoughness, 0.11, fluid.wetness),
    clearcoat: fluid.wetness * 0.90,
    clearcoatRoughness: lerp(0.36, 0.05, fluid.wetness),
    dropletColorHex,
    dropletOpacity,
    trailColorHex,
    trailOpacity,
    clearTrails,
    hudSubtitle: `${PART_LABELS[part] || 'Anatomy'} • ${FLUID_LABELS[fType] || 'Clean Skin'}`,
  };
}

export function hasNoActiveDroplets(
  fluid: Pick<Readonly<FluidState>, 'type' | 'secretionRate'>,
  maxDroplets = 220,
): boolean {
  return fluid.type === 'none' || Math.floor(fluid.secretionRate * maxDroplets) === 0;
}
