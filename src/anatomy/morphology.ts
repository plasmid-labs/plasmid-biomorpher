// Parametric mesh buffer rebuild orchestrator (index.html §7, L2101–2149).
import type { AnatomyState, PartId, ViewMode } from '../state/studioState';
import { evaluateAnatomy } from './evaluator';
import { SEG_U, SEG_V, type MeshBuffers } from './meshBuffers';
import { computeSmoothNormals } from './normals';
import { updateVertexColors } from './vertexColors';

export function rebuildMorphology(
  buffers: MeshBuffers,
  part: PartId,
  anatomy: Readonly<AnatomyState>,
  baseHex: string,
  viewMode: ViewMode,
  preserveMotion: boolean,
): void {
  const {
    positions,
    restPos,
    velocities,
    uvs,
    compliance,
    shadeMod,
    areolaMask,
    chestSide,
    indices,
    normals,
  } = buffers;

  let idx = 0;
  for (let j = 0; j <= SEG_U; j++) {
    const u = j / SEG_U;
    for (let i = 0; i <= SEG_V; i++) {
      const vFrac = i / SEG_V;
      // Align UV seam i = 0 / SEG_V along posterior spine (theta = PI) so anterior chest is seamless
      const theta = Math.PI + vFrac * Math.PI * 2;
      const res = evaluateAnatomy(u, theta, part, anatomy);
      const p3 = idx * 3;
      const p2 = idx * 2;

      if (preserveMotion) {
        const dispX = (positions[p3] ?? 0) - (restPos[p3] ?? 0);
        const dispY = (positions[p3 + 1] ?? 0) - (restPos[p3 + 1] ?? 0);
        const dispZ = (positions[p3 + 2] ?? 0) - (restPos[p3 + 2] ?? 0);
        positions[p3] = res.x + dispX * 0.65;
        positions[p3 + 1] = res.y + dispY * 0.65;
        positions[p3 + 2] = res.z + dispZ * 0.65;
      } else {
        positions[p3] = res.x;
        positions[p3 + 1] = res.y;
        positions[p3 + 2] = res.z;
        velocities[p3] = 0;
        velocities[p3 + 1] = 0;
        velocities[p3 + 2] = 0;
      }

      restPos[p3] = res.x;
      restPos[p3 + 1] = res.y;
      restPos[p3 + 2] = res.z;

      uvs[p2] = vFrac;
      uvs[p2 + 1] = u;

      compliance[idx] = res.compliance;
      shadeMod[idx] = res.shadeMod;
      areolaMask[idx] = res.areolaMask;
      chestSide[idx] = res.chestSide;
      idx++;
    }
  }

  computeSmoothNormals(positions, indices, normals);
  updateVertexColors(buffers, baseHex, viewMode);
}
