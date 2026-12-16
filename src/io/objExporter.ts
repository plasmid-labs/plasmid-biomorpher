// Wavefront OBJ + MTL exporter ported from index.html (§12, L3620–L3786).
// Pure: operates on MeshBuffers, precomputed body normals, optional fluid instances, and optional garment cloth.
import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import { lerp } from '../core/math';
import {
  STUDIO_VERSION,
  type FabricPreset,
  type FluidType,
  type GarmentId,
  type PartId,
} from '../state/studioState';

export const OBJ_AREOLA_FACE_THRESHOLD = 0.5;

export type FluidMaterialName = 'BioMorph_Fluid' | 'BioMorph_FluidTrail';
export type FabricMaterialName = 'BioMorph_Fabric';

export interface BuildMTLOptions {
  baseHex: string;
  roughness: number;
  fluidType: FluidType;
  fabricPreset?: FabricPreset;
}

export interface FluidInstanceGeometry {
  position: ArrayLike<number>;
  normal?: ArrayLike<number> | null;
  uv?: ArrayLike<number> | null;
  index?: ArrayLike<number> | null;
}

export interface FluidInstanceSource {
  material: FluidMaterialName;
  geometry: FluidInstanceGeometry;
  matrix: ArrayLike<number>;
}

export interface ClothExportSource {
  positions: ArrayLike<number>;
  restPos?: ArrayLike<number> | null;
  normals?: ArrayLike<number> | null;
  uvs?: ArrayLike<number> | null;
  indices: ArrayLike<number>;
  garment?: GarmentId;
  fabric?: FabricPreset;
  includeGarment?: boolean;
}

export interface BuildOBJOptions {
  buffers: Pick<MeshBuffers, 'positions' | 'restPos' | 'normals' | 'uvs' | 'areolaMask' | 'indices'>;
  bodyNormals?: ArrayLike<number>;
  metaJson: string;
  part: PartId;
  deformed: boolean;
  normals: boolean;
  baseName: string;
  fluid?: readonly FluidInstanceSource[];
  cloth?: ClothExportSource;
}

interface FabricMtlParams {
  kd: string;
  ks: string;
  ns: number;
}

const FABRIC_MTL_PARAMS: Readonly<Record<FabricPreset, FabricMtlParams>> = {
  silk: {
    kd: '0.62000 0.56000 0.52000',
    ks: '0.18000 0.17500 0.16500',
    ns: 140,
  },
  'cotton-jersey': {
    kd: '0.04200 0.22500 0.27500',
    ks: '0.02400 0.02400 0.02400',
    ns: 28,
  },
  'compression-lycra': {
    kd: '0.08500 0.09500 0.12500',
    ks: '0.08000 0.08200 0.09000',
    ns: 84,
  },
  'heavy-linen': {
    kd: '0.68000 0.45000 0.19000',
    ks: '0.01800 0.01800 0.01800',
    ns: 18,
  },
};

function formatKd(color: Color): string {
  return `${color.r.toFixed(5)} ${color.g.toFixed(5)} ${color.b.toFixed(5)}`;
}

function safeCoord(val: number | undefined): number {
  return val !== undefined && Number.isFinite(val) ? val : 0;
}

export function buildMTL(options: BuildMTLOptions): string {
  // Kd is written in linear space, matching the renderer's linear working pipeline.
  const baseColor = new Color(options.baseHex).convertSRGBToLinear();
  const areolaColor = baseColor.clone().multiply(new Color(0.56, 0.34, 0.30));
  const fluidKd =
    options.fluidType === 'oil'
      ? '1.00000 0.91000 0.76000'
      : options.fluidType === 'serum'
        ? '1.00000 0.79000 0.55000'
        : '0.87000 0.94000 1.00000';
  const ns = Math.round(lerp(220, 18, options.roughness));

  const lines = [
    `# BioMorph 3D ${STUDIO_VERSION} materials`,
    'newmtl BioMorph_Dermis',
    `Kd ${formatKd(baseColor)}`,
    'Ks 0.02800 0.02800 0.02800',
    `Ns ${ns}`,
    'Ni 1.4000',
    'd 1.0',
    'illum 2',
    '',
    'newmtl BioMorph_Areola',
    `Kd ${formatKd(areolaColor)}`,
    'Ks 0.02800 0.02800 0.02800',
    `Ns ${ns}`,
    'Ni 1.4000',
    'd 1.0',
    'illum 2',
    '',
    'newmtl BioMorph_Fluid',
    `Kd ${fluidKd}`,
    'Ks 0.90000 0.90000 0.90000',
    'Ns 400',
    'Ni 1.3330',
    'd 0.80',
    'illum 4',
    '',
    'newmtl BioMorph_FluidTrail',
    `Kd ${fluidKd}`,
    'Ks 0.90000 0.90000 0.90000',
    'Ns 400',
    'Ni 1.3330',
    'd 0.60',
    'illum 4',
    '',
  ];

  if (
    options.fabricPreset &&
    Object.prototype.hasOwnProperty.call(FABRIC_MTL_PARAMS, options.fabricPreset)
  ) {
    const fabric = FABRIC_MTL_PARAMS[options.fabricPreset];
    lines.push(
      'newmtl BioMorph_Fabric',
      `Kd ${fabric.kd}`,
      `Ks ${fabric.ks}`,
      `Ns ${fabric.ns}`,
      'Ni 1.4500',
      'd 1.00000',
      'illum 2',
      '',
    );
  }

  return lines.join('\n');
}

export function buildOBJ(options: BuildOBJOptions): string {
  const { buffers, metaJson, part, deformed, normals: includeNormals, baseName, fluid, cloth } =
    options;
  const src = deformed ? buffers.positions : buffers.restPos;
  const bodyNormals = options.bodyNormals ?? buffers.normals;

  const lines: string[] = [
    `# BioMorph 3D ${STUDIO_VERSION} parametric anatomy export`,
    `# BIOMORPH_META:${metaJson}`,
    `# part=${part} pose=${deformed ? 'deformed' : 'rest'}`,
    `mtllib ${baseName}.mtl`,
    'o BioMorph_Body',
  ];

  for (let i = 0; i < VERT_COUNT; i++) {
    const p3 = i * 3;
    lines.push(
      `v ${(src[p3] ?? 0).toFixed(6)} ${(src[p3 + 1] ?? 0).toFixed(6)} ${(src[p3 + 2] ?? 0).toFixed(6)}`,
    );
  }

  if (includeNormals) {
    for (let i = 0; i < VERT_COUNT; i++) {
      const p3 = i * 3;
      lines.push(
        `vn ${(bodyNormals[p3] ?? 0).toFixed(5)} ${(bodyNormals[p3 + 1] ?? 0).toFixed(5)} ${(bodyNormals[p3 + 2] ?? 0).toFixed(5)}`,
      );
    }
  }

  for (let i = 0; i < VERT_COUNT; i++) {
    const p2 = i * 2;
    lines.push(`vt ${(buffers.uvs[p2] ?? 0).toFixed(5)} ${(buffers.uvs[p2 + 1] ?? 0).toFixed(5)}`);
  }

  const formatFace = (a: number, b: number, c: number): string =>
    includeNormals ? `f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}` : `f ${a}/${a} ${b}/${b} ${c}/${c}`;

  const indexArr = buffers.indices;
  const dermisFaces: string[] = [];
  const areolaFaces: string[] = [];
  for (let t = 0; t < indexArr.length; t += 3) {
    const ia = indexArr[t] ?? 0;
    const ib = indexArr[t + 1] ?? 0;
    const ic = indexArr[t + 2] ?? 0;
    const mask =
      ((buffers.areolaMask[ia] ?? 0) +
        (buffers.areolaMask[ib] ?? 0) +
        (buffers.areolaMask[ic] ?? 0)) /
      3;
    (mask > OBJ_AREOLA_FACE_THRESHOLD ? areolaFaces : dermisFaces).push(
      formatFace(ia + 1, ib + 1, ic + 1),
    );
  }

  lines.push('g BioMorph_Dermis', 'usemtl BioMorph_Dermis', 's 1');
  for (const f of dermisFaces) lines.push(f);
  if (areolaFaces.length > 0) {
    lines.push('g BioMorph_Areola', 'usemtl BioMorph_Areola', 's 1');
    for (const f of areolaFaces) lines.push(f);
  }

  let vCursor = VERT_COUNT;
  let vtCursor = VERT_COUNT;
  let vnCursor = includeNormals ? VERT_COUNT : 0;

  if (fluid && fluid.length > 0) {
    let fluidHeaderWritten = false;
    const scratchMat = new Matrix4();
    const scratchPos = new Vector3();
    const scratchQuat = new Quaternion();
    const scratchScale = new Vector3();
    const fluidGroups: Record<FluidMaterialName, string[]> = {
      BioMorph_Fluid: [],
      BioMorph_FluidTrail: [],
    };

    for (const inst of fluid) {
      scratchMat.fromArray(inst.matrix);
      scratchMat.decompose(scratchPos, scratchQuat, scratchScale);
      if (scratchScale.x < 0.012 || scratchPos.y < -20) continue;

      const geo = inst.geometry;
      const posAttr = geo.position;
      const nAttr = geo.normal ?? null;
      const uvAttr = geo.uv ?? null;
      const geoIndex = geo.index ?? null;
      const vCount = Math.floor(posAttr.length / 3);
      const triCount = geoIndex ? Math.floor(geoIndex.length / 3) : Math.floor(vCount / 3);
      if (vCount === 0 || triCount === 0) continue;

      if (!fluidHeaderWritten) {
        lines.push('o BioMorph_BioFluid');
        fluidHeaderWritten = true;
      }

      const m = scratchMat.elements;
      const vBase = vCursor;
      const vtBase = vtCursor;
      const vnBase = vnCursor;

      for (let i = 0; i < vCount; i++) {
        const x = posAttr[i * 3] ?? 0;
        const y = posAttr[i * 3 + 1] ?? 0;
        const z = posAttr[i * 3 + 2] ?? 0;
        lines.push(
          `v ${((m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0)).toFixed(6)} ${((m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0)).toFixed(6)} ${((m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0)).toFixed(6)}`,
        );
      }

      const withNormals = includeNormals && nAttr !== null;
      if (withNormals && nAttr) {
        for (let i = 0; i < vCount; i++) {
          const x = nAttr[i * 3] ?? 0;
          const y = nAttr[i * 3 + 1] ?? 0;
          const z = nAttr[i * 3 + 2] ?? 0;
          const nx = (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z;
          const ny = (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z;
          const nz = (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z;
          const len = Math.hypot(nx, ny, nz) || 1;
          lines.push(`vn ${(nx / len).toFixed(5)} ${(ny / len).toFixed(5)} ${(nz / len).toFixed(5)}`);
        }
      }

      if (uvAttr) {
        for (let i = 0; i < vCount; i++) {
          lines.push(`vt ${(uvAttr[i * 2] ?? 0).toFixed(5)} ${(uvAttr[i * 2 + 1] ?? 0).toFixed(5)}`);
        }
      }

      const out = fluidGroups[inst.material];
      for (let tri = 0; tri < triCount; tri++) {
        const i0 = geoIndex ? (geoIndex[tri * 3] ?? 0) : tri * 3;
        const i1 = geoIndex ? (geoIndex[tri * 3 + 1] ?? 0) : tri * 3 + 1;
        const i2 = geoIndex ? (geoIndex[tri * 3 + 2] ?? 0) : tri * 3 + 2;
        const va = i0 + vBase + 1;
        const vb = i1 + vBase + 1;
        const vc = i2 + vBase + 1;
        if (withNormals && uvAttr) {
          const ta = i0 + vtBase + 1;
          const tb = i1 + vtBase + 1;
          const tc = i2 + vtBase + 1;
          const na = i0 + vnBase + 1;
          const nb = i1 + vnBase + 1;
          const nc = i2 + vnBase + 1;
          out.push(`f ${va}/${ta}/${na} ${vb}/${tb}/${nb} ${vc}/${tc}/${nc}`);
        } else if (uvAttr) {
          const ta = i0 + vtBase + 1;
          const tb = i1 + vtBase + 1;
          const tc = i2 + vtBase + 1;
          out.push(`f ${va}/${ta} ${vb}/${tb} ${vc}/${tc}`);
        } else if (withNormals) {
          const na = i0 + vnBase + 1;
          const nb = i1 + vnBase + 1;
          const nc = i2 + vnBase + 1;
          out.push(`f ${va}//${na} ${vb}//${nb} ${vc}//${nc}`);
        } else {
          out.push(`f ${va} ${vb} ${vc}`);
        }
      }

      vCursor += vCount;
      if (withNormals && nAttr) vnCursor += vCount;
      if (uvAttr) vtCursor += vCount;
    }

    if (fluidGroups.BioMorph_Fluid.length > 0) {
      lines.push('g BioMorph_Droplets', 'usemtl BioMorph_Fluid', 's 1');
      for (const f of fluidGroups.BioMorph_Fluid) lines.push(f);
    }
    if (fluidGroups.BioMorph_FluidTrail.length > 0) {
      lines.push('g BioMorph_Rivulets', 'usemtl BioMorph_FluidTrail', 's 1');
      for (const f of fluidGroups.BioMorph_FluidTrail) lines.push(f);
    }
  }

  if (cloth && cloth.includeGarment !== false && cloth.garment !== 'none') {
    const posVertCount = Math.floor(cloth.positions.length / 3);
    const restVertCount = cloth.restPos != null ? Math.floor(cloth.restPos.length / 3) : 0;
    const clothSrc =
      deformed || cloth.restPos == null || restVertCount !== posVertCount
        ? cloth.positions
        : cloth.restPos;
    const vertCount = Math.floor(clothSrc.length / 3);
    const triCount = Math.floor(cloth.indices.length / 3);

    if (vertCount >= 3 && triCount >= 1) {
      const hasNormals =
        includeNormals &&
        cloth.normals !== null &&
        cloth.normals !== undefined &&
        cloth.normals.length >= vertCount * 3;
      const hasUvs =
        cloth.uvs !== null &&
        cloth.uvs !== undefined &&
        cloth.uvs.length >= vertCount * 2;

      const vBase = vCursor;
      const vtBase = vtCursor;
      const vnBase = vnCursor;

      const clothFaces: string[] = [];
      for (let t = 0; t < triCount; t++) {
        const t3 = t * 3;
        const i0 = cloth.indices[t3] ?? -1;
        const i1 = cloth.indices[t3 + 1] ?? -1;
        const i2 = cloth.indices[t3 + 2] ?? -1;
        if (
          !Number.isInteger(i0) ||
          !Number.isInteger(i1) ||
          !Number.isInteger(i2) ||
          i0 < 0 ||
          i1 < 0 ||
          i2 < 0 ||
          i0 >= vertCount ||
          i1 >= vertCount ||
          i2 >= vertCount
        ) {
          continue;
        }
        const va = vBase + i0 + 1;
        const vb = vBase + i1 + 1;
        const vc = vBase + i2 + 1;
        if (hasUvs && hasNormals) {
          const ta = vtBase + i0 + 1;
          const tb = vtBase + i1 + 1;
          const tc = vtBase + i2 + 1;
          const na = vnBase + i0 + 1;
          const nb = vnBase + i1 + 1;
          const nc = vnBase + i2 + 1;
          clothFaces.push(`f ${va}/${ta}/${na} ${vb}/${tb}/${nb} ${vc}/${tc}/${nc}`);
        } else if (hasUvs) {
          const ta = vtBase + i0 + 1;
          const tb = vtBase + i1 + 1;
          const tc = vtBase + i2 + 1;
          clothFaces.push(`f ${va}/${ta} ${vb}/${tb} ${vc}/${tc}`);
        } else if (hasNormals) {
          const na = vnBase + i0 + 1;
          const nb = vnBase + i1 + 1;
          const nc = vnBase + i2 + 1;
          clothFaces.push(`f ${va}//${na} ${vb}//${nb} ${vc}//${nc}`);
        } else {
          clothFaces.push(`f ${va} ${vb} ${vc}`);
        }
      }

      if (clothFaces.length > 0) {
        lines.push('o BioMorph_Garment');
        for (let i = 0; i < vertCount; i++) {
          const p3 = i * 3;
          lines.push(
            `v ${safeCoord(clothSrc[p3]).toFixed(6)} ${safeCoord(clothSrc[p3 + 1]).toFixed(6)} ${safeCoord(clothSrc[p3 + 2]).toFixed(6)}`,
          );
        }
        if (hasNormals && cloth.normals) {
          for (let i = 0; i < vertCount; i++) {
            const p3 = i * 3;
            lines.push(
              `vn ${safeCoord(cloth.normals[p3]).toFixed(5)} ${safeCoord(cloth.normals[p3 + 1]).toFixed(5)} ${safeCoord(cloth.normals[p3 + 2]).toFixed(5)}`,
            );
          }
        }
        if (hasUvs && cloth.uvs) {
          for (let i = 0; i < vertCount; i++) {
            const p2 = i * 2;
            lines.push(
              `vt ${safeCoord(cloth.uvs[p2]).toFixed(5)} ${safeCoord(cloth.uvs[p2 + 1]).toFixed(5)}`,
            );
          }
        }
        lines.push('g BioMorph_Fabric', 'usemtl BioMorph_Fabric', 's 1');
        for (const f of clothFaces) {
          lines.push(f);
        }
        vCursor += vertCount;
        if (hasNormals) vnCursor += vertCount;
        if (hasUvs) vtCursor += vertCount;
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
