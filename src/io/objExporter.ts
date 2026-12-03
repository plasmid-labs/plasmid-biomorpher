// Wavefront OBJ + MTL exporter ported from index.html (§12, L3620–L3786).
// Pure: operates on MeshBuffers, precomputed body normals, and optional fluid instance sources.
import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import { lerp } from '../core/math';
import { STUDIO_VERSION, type FluidType, type PartId } from '../state/studioState';

export const OBJ_AREOLA_FACE_THRESHOLD = 0.5;

export type FluidMaterialName = 'BioMorph_Fluid' | 'BioMorph_FluidTrail';

export interface BuildMTLOptions {
  baseHex: string;
  roughness: number;
  fluidType: FluidType;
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

export interface BuildOBJOptions {
  buffers: Pick<MeshBuffers, 'positions' | 'restPos' | 'normals' | 'uvs' | 'areolaMask' | 'indices'>;
  bodyNormals?: ArrayLike<number>;
  metaJson: string;
  part: PartId;
  deformed: boolean;
  normals: boolean;
  baseName: string;
  fluid?: readonly FluidInstanceSource[];
}

function formatKd(color: Color): string {
  return `${color.r.toFixed(5)} ${color.g.toFixed(5)} ${color.b.toFixed(5)}`;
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

  return [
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
  ].join('\n');
}

export function buildOBJ(options: BuildOBJOptions): string {
  const { buffers, metaJson, part, deformed, normals: includeNormals, baseName, fluid } = options;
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

  if (fluid && fluid.length > 0) {
    let cursor = VERT_COUNT;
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

      if (!fluidHeaderWritten) {
        lines.push('o BioMorph_BioFluid');
        fluidHeaderWritten = true;
      }

      const geo = inst.geometry;
      const posAttr = geo.position;
      const nAttr = geo.normal ?? null;
      const uvAttr = geo.uv ?? null;
      const geoIndex = geo.index ?? null;
      const vCount = posAttr.length / 3;
      const m = scratchMat.elements;
      const base = cursor;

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

      const triCount = geoIndex ? geoIndex.length / 3 : Math.floor(vCount / 3);
      const out = fluidGroups[inst.material];
      for (let tri = 0; tri < triCount; tri++) {
        const ia = (geoIndex ? (geoIndex[tri * 3] ?? 0) : tri * 3) + base + 1;
        const ib = (geoIndex ? (geoIndex[tri * 3 + 1] ?? 0) : tri * 3 + 1) + base + 1;
        const ic = (geoIndex ? (geoIndex[tri * 3 + 2] ?? 0) : tri * 3 + 2) + base + 1;
        if (withNormals && uvAttr) out.push(`f ${ia}/${ia}/${ia} ${ib}/${ib}/${ib} ${ic}/${ic}/${ic}`);
        else if (uvAttr) out.push(`f ${ia}/${ia} ${ib}/${ib} ${ic}/${ic}`);
        else out.push(`f ${ia} ${ib} ${ic}`);
      }

      cursor += vCount;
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

  return `${lines.join('\n')}\n`;
}
