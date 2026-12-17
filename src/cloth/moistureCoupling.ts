// Bio-Fluid v3.7 Moisture Wicking, Capillary Diffusion, Evaporation, and Linear Color Pipeline
// for Cloth Buffers (Phase 3 Slice S6). Pure compute helper: zero DOM or Three.js dependencies.
import { clamp, lerp } from '../core/math';
import {
  FABRIC_PHYSICAL_PARAMS,
  hexToLinearRgb,
  type ClothBuffers,
} from './clothBuffers';

export interface MoistureStepParams {
  readonly wetAbsorption: number;
  readonly ambientFluidWetness: number;
  readonly fluidActive: boolean;
  readonly trailRedChannel: Uint8Array | null;
  readonly trailSize?: number;
}

export interface MoistureStepResult {
  readonly meanWetness: number;
  readonly maxWetness: number;
}

let capillaryScratch = new Float32Array(0);

function srgbScalarToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Transfers surface wetness from `wetTrailCanvas` (`trailRedChannel` at Y-flipped `(bodyVFrac, bodyU)`),
 * diffuses dampness along the cloth 1-ring graph, and evaporates cleanly to `0.0`.
 */
export function stepClothMoisture(
  cloth: ClothBuffers,
  dt: number,
  params: MoistureStepParams,
): MoistureStepResult {
  const V = cloth.vertexCount;
  const wetness = cloth.wetness;
  const fabric = FABRIC_PHYSICAL_PARAMS[cloth.fabric];
  const clampedDt = clamp(dt, 0.001, 0.05);
  const absRate = clamp(params.wetAbsorption, 0, 1);
  const evapSpeed = (0.28 + 0.55 * fabric.evapRate) * clampedDt;
  const trailSize = params.trailSize ?? 256;

  if (!params.fluidActive || absRate <= 0.001) {
    let sum = 0;
    let maxW = 0;
    for (let v = 0; v < V; v++) {
      let w = wetness[v]! - evapSpeed * (1.2 + 0.4 * fabric.evapRate);
      if (w < 0.0005) w = 0;
      wetness[v] = w;
      sum += w;
      if (w > maxW) maxW = w;
    }
    return {
      meanWetness: V > 0 ? sum / V : 0,
      maxWetness: maxW,
    };
  }

  // 1. Sample Bio-Fluid red channel using wetTrailCanvas Y-flip: py = floor((1 - u) * size)
  const wickGain = fabric.absorbency * absRate * 3.2 * clampedDt;
  for (let v = 0; v < V; v++) {
    let w = wetness[v]!;
    const tri = cloth.contactBodyTri[v]!;
    const gap = cloth.contactGap[v]!;

    if (tri >= 0 && gap < 0.0068) {
      const vFrac = cloth.contactBodyUV[v * 2]!;
      const bodyU = cloth.contactBodyUV[v * 2 + 1]!;
      let trailVal = 0;
      if (params.trailRedChannel && params.trailRedChannel.length >= trailSize * trailSize) {
        const py = clamp(Math.floor((1 - bodyU) * trailSize), 0, trailSize - 1);
        const px = ((Math.floor(vFrac * trailSize) % trailSize) + trailSize) % trailSize;
        trailVal = (params.trailRedChannel[py * trailSize + px] ?? 0) / 255;
      }
      const contactFactor = clamp(1 - Math.max(0, gap - 0.0014) / 0.0054, 0.15, 1);
      const localSupply = clamp(
        (trailVal * 0.92 + params.ambientFluidWetness * 0.35) * contactFactor,
        0,
        1,
      );
      if (localSupply > w) {
        w += (localSupply - w) * Math.min(1, wickGain);
      } else {
        w = Math.max(localSupply, w - evapSpeed * 0.65);
      }
    } else {
      w = Math.max(0, w - evapSpeed);
    }
    wetness[v] = w < 0.0005 ? 0 : clamp(w, 0, 1);
  }

  // 2. Conservative 1-ring capillary diffusion along CSR graph
  if (capillaryScratch.length < V) {
    capillaryScratch = new Float32Array(V);
  }
  const diffAlpha = Math.min(0.25, fabric.absorbency * absRate * 0.55 * clampedDt);
  if (diffAlpha > 0) {
    for (let v = 0; v < V; v++) {
      const start = cloth.graphRowPtr[v]!;
      const end = cloth.graphRowPtr[v + 1]!;
      let sumNbr = 0;
      let countNbr = 0;
      for (let p = start; p < end; p++) {
        const nb = cloth.graphNeighbors[p]!;
        if (nb === v) continue;
        sumNbr += wetness[nb]!;
        countNbr++;
      }
      const selfW = wetness[v]!;
      const meanNbr = countNbr > 0 ? sumNbr / countNbr : selfW;
      const nextW = selfW + (meanNbr - selfW) * diffAlpha;
      capillaryScratch[v] = nextW < 0.0005 ? 0 : clamp(nextW, 0, 1);
    }
    wetness.set(capillaryScratch.subarray(0, V));
  }

  let sum = 0;
  let maxW = 0;
  for (let v = 0; v < V; v++) {
    const w = wetness[v]!;
    sum += w;
    if (w > maxW) maxW = w;
  }

  return {
    meanWetness: V > 0 ? sum / V : 0,
    maxWetness: maxW,
  };
}

/**
 * Writes linear-space RGB cloth vertex colors combining wet darkening + underlying linear dermis
 * translucency bleed-through, or scientific sRGB->linear strain heatmap when `showHeatmap` is true.
 */
export function updateClothVertexColors(
  cloth: ClothBuffers,
  bodyColors: Float32Array,
  bodyIndices: Uint16Array,
  showHeatmap: boolean,
): void {
  const V = cloth.vertexCount;
  const colors = cloth.colors;
  const fabric = FABRIC_PHYSICAL_PARAMS[cloth.fabric];
  const [baseR, baseG, baseB] = hexToLinearRgb(fabric.defaultHex);
  const bodyTriCount = Math.floor(bodyIndices.length / 3);

  for (let v = 0; v < V; v++) {
    const v3 = v * 3;
    if (showHeatmap) {
      const contactBoost = clamp((0.0045 - cloth.contactGap[v]!) / 0.0045, 0, 0.35);
      const heat = clamp(cloth.strain[v]! * 3.5 + contactBoost, 0, 1);
      let sr: number;
      let sg: number;
      let sb: number;
      if (heat < 0.35) {
        const t = heat / 0.35;
        sr = lerp(0.14, 0.16, t);
        sg = lerp(0.30, 0.74, t);
        sb = lerp(0.82, 0.90, t);
      } else if (heat < 0.7) {
        const t = (heat - 0.35) / 0.35;
        sr = lerp(0.16, 0.96, t);
        sg = lerp(0.74, 0.72, t);
        sb = lerp(0.90, 0.18, t);
      } else {
        const t = (heat - 0.7) / 0.3;
        sr = lerp(0.96, 0.92, t);
        sg = lerp(0.72, 0.16, t);
        sb = lerp(0.18, 0.14, t);
      }
      colors[v3] = srgbScalarToLinear(sr);
      colors[v3 + 1] = srgbScalarToLinear(sg);
      colors[v3 + 2] = srgbScalarToLinear(sb);
    } else {
      const w = cloth.wetness[v]!;
      const dark = 1 - 0.36 * w;
      let r = baseR * dark;
      let g = baseG * dark;
      let b = baseB * dark;

      const cTri = cloth.contactBodyTri[v]!;
      if (w > 0.001 && cTri >= 0 && cTri < bodyTriCount) {
        const t3 = cTri * 3;
        const ia = bodyIndices[t3]! * 3;
        const ib = bodyIndices[t3 + 1]! * 3;
        const ic = bodyIndices[t3 + 2]! * 3;
        const b0 = cloth.contactBary[v3]!;
        const b1 = cloth.contactBary[v3 + 1]!;
        const b2 = cloth.contactBary[v3 + 2]!;
        const skinR = (bodyColors[ia]! * b0 + bodyColors[ib]! * b1 + bodyColors[ic]! * b2) * 0.92;
        const skinG =
          (bodyColors[ia + 1]! * b0 + bodyColors[ib + 1]! * b1 + bodyColors[ic + 1]! * b2) * 0.92;
        const skinB =
          (bodyColors[ia + 2]! * b0 + bodyColors[ib + 2]! * b1 + bodyColors[ic + 2]! * b2) * 0.92;
        const bleed = clamp(w * fabric.translucency * 0.58, 0, 0.68);
        r = lerp(r, skinR, bleed);
        g = lerp(g, skinG, bleed);
        b = lerp(b, skinB, bleed);
      }

      colors[v3] = clamp(r, 0, 1);
      colors[v3 + 1] = clamp(g, 0, 1);
      colors[v3 + 2] = clamp(b, 0, 1);
    }
  }
}
