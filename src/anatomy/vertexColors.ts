// Linear-space vertex color computation for anatomical skin and mechanical stress heatmap (index.html §7, L2043–2099).
import { Color } from 'three';
import { clamp, lerp } from '../core/math';
import type { ViewMode } from '../state/studioState';
import { VERT_COUNT, type MeshBuffers } from './meshBuffers';

const baseColorObj = new Color();
const areolaColorObj = new Color();
const areolaTint = new Color(0.56, 0.34, 0.30);
const heatColorTmp = new Color();

export function updateVertexColors(
  buffers: Pick<MeshBuffers, 'positions' | 'restPos' | 'compliance' | 'shadeMod' | 'areolaMask' | 'colors'> & {
    readonly clothPressure?: Float32Array;
  },
  baseHex: string,
  viewMode: ViewMode,
): void {
  const {
    positions,
    restPos,
    compliance: complianceArr,
    shadeMod: shadeModArr,
    areolaMask: areolaMaskArr,
    colors,
    clothPressure,
  } = buffers;

  // Convert sRGB dermis tone to true linear working space (prevents double-gamma washed-out skin tones)
  baseColorObj.set(baseHex).convertSRGBToLinear();
  // Physically grounded linear melanin & capillary shift for the nipple-areola complex
  areolaColorObj.copy(baseColorObj).multiply(areolaTint);

  const isHeatmap = viewMode === 'heatmap';

  for (let idx = 0; idx < VERT_COUNT; idx++) {
    const p3 = idx * 3;
    if (isHeatmap) {
      const dx = (positions[p3] ?? 0) - (restPos[p3] ?? 0);
      const dy = (positions[p3 + 1] ?? 0) - (restPos[p3 + 1] ?? 0);
      const dz = (positions[p3 + 2] ?? 0) - (restPos[p3 + 2] ?? 0);
      const dispStrain = clamp(Math.hypot(dx, dy, dz) * 14.0, 0, 1);
      const pRaw = clothPressure ? (clothPressure[idx] ?? 0) : 0;
      const strain = pRaw > 0 ? clamp(dispStrain + clamp(pRaw * 0.14, 0, 0.78), 0, 1) : dispStrain;
      const comp = clamp((complianceArr[idx] ?? 0) * 0.45, 0, 0.55);
      const heat = clamp(comp * 0.45 + strain * 1.15, 0, 1);

      // Scientific blue -> cyan -> emerald -> amber -> crimson stress map (converted to linear)
      let r: number;
      let g: number;
      let b: number;
      if (heat < 0.35) {
        const t = heat / 0.35;
        r = lerp(0.14, 0.16, t);
        g = lerp(0.28, 0.72, t);
        b = lerp(0.78, 0.94, t);
      } else if (heat < 0.70) {
        const t = (heat - 0.35) / 0.35;
        r = lerp(0.16, 0.96, t);
        g = lerp(0.72, 0.76, t);
        b = lerp(0.94, 0.18, t);
      } else {
        const t = (heat - 0.70) / 0.30;
        r = lerp(0.96, 0.92, t);
        g = lerp(0.76, 0.16, t);
        b = lerp(0.18, 0.14, t);
      }
      heatColorTmp.setRGB(r, g, b).convertSRGBToLinear();
      colors[p3] = heatColorTmp.r;
      colors[p3 + 1] = heatColorTmp.g;
      colors[p3 + 2] = heatColorTmp.b;
    } else {
      const ao = Math.pow(clamp(1.0 + (shadeModArr[idx] ?? 0) * 1.15, 0.55, 1.08), 1.45);
      const am = areolaMaskArr[idx] ?? 0;
      const r = lerp(baseColorObj.r, areolaColorObj.r, am) * ao;
      const g = lerp(baseColorObj.g, areolaColorObj.g, am) * ao;
      const b = lerp(baseColorObj.b, areolaColorObj.b, am) * ao;
      colors[p3] = clamp(r, 0, 1);
      colors[p3 + 1] = clamp(g, 0, 1);
      colors[p3 + 2] = clamp(b, 0, 1);
    }
  }
}
