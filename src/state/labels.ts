// Studio UI labels and tool hints ported verbatim from index.html (§1, L813–L843).
import type { BreastShape, FluidType, PartId, PecShape, ToolId } from './studioState';

export const PART_LABELS: Readonly<Record<PartId, string>> = {
  torso: 'Torso & Pelvis',
  arm: 'Upper Limb',
  leg: 'Lower Limb',
  head: 'Cranium & Neck',
  glutes: 'Gluteal Region',
};

export const FLUID_LABELS: Readonly<Record<FluidType, string>> = {
  none: 'Clean Skin',
  sweat: 'Eccrine Sweat',
  oil: 'Sebum / Lipid',
  serum: 'Warm Oil Film',
};

export const BREAST_SHAPE_LABELS: Readonly<Record<BreastShape, string>> = {
  teardrop: 'Teardrop',
  round: 'Full Round',
  bell: 'Bell / Drop',
  eastwest: 'East-West',
};

export const PEC_SHAPE_LABELS: Readonly<Record<PecShape, string>> = {
  athletic: 'Athletic Fan',
  broad: 'Broad Plate',
  sculpted: 'Thick Sculpted',
  lean: 'Lean Taper',
};

export const TOOL_HINTS: Readonly<Record<ToolId, string>> = {
  poke: 'Tap/drag tissue to poke • Pinch or right-drag to zoom & rotate',
  grab: 'Drag to pull soft tissue • Pinch or right-drag to orbit',
  hand: 'Drag on the limb to grab • Wheel or pinch to squeeze • Q/E or two fingers to twist',
  pressure: 'Press and hold to indent • Pinch or right-drag to orbit',
  orbit: 'Drag to orbit the studio • Scroll or pinch to zoom',
};
