// Studio UI labels and tool hints ported verbatim from index.html (§1, L813–L843).
import type {
  BreastShape,
  FabricPreset,
  FluidType,
  GarmentId,
  PartId,
  PecShape,
  PhysicsSolverMode,
  ToolId,
} from './studioState';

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
  pressure: 'Press and hold to indent • Pinch or right-drag to orbit',
  orbit: 'Drag to orbit the studio • Scroll or pinch to zoom',
};

export const GARMENT_LABELS: Readonly<Record<GarmentId, string>> = {
  none: 'None (Bare Skin)',
  bralette: 'Compression Bralette',
  camisole: 'Silk Camisole',
  'drape-sheet': 'Studio Drape Sheet',
  waistband: 'Contour Waistband',
  'compression-sleeve': 'Compression Sleeve',
  'wrap-skirt': 'Wrap Skirt',
  'veil-drape': 'Veil Drape',
};

export const FABRIC_LABELS: Readonly<Record<FabricPreset, string>> = {
  silk: 'Silk Charmeuse',
  'cotton-jersey': 'Cotton Jersey',
  'compression-lycra': 'Compression Lycra',
  'heavy-linen': 'Heavy Linen',
};

export const SOLVER_MODE_LABELS: Readonly<Record<PhysicsSolverMode, string>> = {
  'spring-heuristic': 'Spring-Mass (v3.7)',
  'nedo-volumetric': 'Volumetric NeDO Tet',
};
