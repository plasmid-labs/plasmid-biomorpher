import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VERT_COUNT, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { createBioFluidSimulation } from '../../src/fluids/hydrodynamics';
import {
  buildMTL,
  buildOBJ,
  type ClothExportSource,
  type FluidInstanceSource,
} from '../../src/io/objExporter';
import { captureSettings } from '../../src/io/stateSerializer';
import {
  FABRIC_PRESETS,
  STUDIO_VERSION,
  createDefaultState,
  createStudioStore,
  type CameraSettings,
  type FabricPreset,
} from '../../src/state/studioState';
import { createSnapshotsShelf, readExportOptions } from '../../src/ui/snapshotsShelf';

const root = join(__dirname, '..', '..');

const TEST_CAMERA: CameraSettings = {
  theta: 0.2,
  phi: 1.4,
  radius: 3.2,
  target: [0, 0.04, 0],
};

function makeQuadCloth(options?: {
  withNormals?: boolean;
  withUvs?: boolean;
  includeGarment?: boolean;
  garment?: ClothExportSource['garment'];
}): ClothExportSource {
  return {
    positions: new Float32Array([
      -0.2, 0.1, 0.3,
      0.2, 0.1, 0.3,
      0.2, 0.5, 0.25,
      -0.2, 0.5, 0.25,
    ]),
    restPos: new Float32Array([
      -0.18, 0.12, 0.28,
      0.18, 0.12, 0.28,
      0.18, 0.48, 0.24,
      -0.18, 0.48, 0.24,
    ]),
    normals:
      options?.withNormals === false
        ? null
        : new Float32Array([
            0, 0, 1,
            0, 0, 1,
            0, 0.1, 0.995,
            0, 0.1, 0.995,
          ]),
    uvs:
      options?.withUvs === false
        ? null
        : new Float32Array([
            0, 0,
            1, 0,
            1, 1,
            0, 1,
          ]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    garment: options?.garment ?? 'bralette',
    fabric: 'cotton-jersey',
    includeGarment: options?.includeGarment,
  };
}

function parseObjVertexTables(objText: string): {
  vertices: string[];
  texCoords: string[];
  normals: string[];
  garmentLines: string[];
} {
  const lines = objText.trimEnd().split('\n');
  const vertices: string[] = [];
  const texCoords: string[] = [];
  const normals: string[] = [];
  const garmentStart = lines.indexOf('o BioMorph_Garment');
  const garmentLines = garmentStart >= 0 ? lines.slice(garmentStart) : [];

  for (const line of lines) {
    if (line.startsWith('v ')) vertices.push(line);
    else if (line.startsWith('vt ')) texCoords.push(line);
    else if (line.startsWith('vn ')) normals.push(line);
  }
  return { vertices, texCoords, normals, garmentLines };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Phase 3 cloth OBJ / MTL export', () => {
  it('buildMTL() matches golden/io/default.mtl when fabricPreset omitted and emits distinct BioMorph_Fabric per preset', () => {
    const defaultMtl = readFileSync(join(root, 'tests/fixtures/golden/io/default.mtl'), 'utf8').replace(
      '# BioMorph 3D v3.7 materials',
      `# BioMorph 3D ${STUDIO_VERSION} materials`,
    );
    expect(
      buildMTL({
        baseHex: '#e8b28e',
        roughness: 0.46,
        fluidType: 'none',
      }),
    ).toBe(defaultMtl);

    const emittedBlocks = new Set<string>();
    for (const preset of FABRIC_PRESETS) {
      const mtl = buildMTL({
        baseHex: '#e8b28e',
        roughness: 0.46,
        fluidType: 'none',
        fabricPreset: preset,
      });
      expect(mtl.startsWith(defaultMtl)).toBe(true);
      expect(mtl).toContain('\nnewmtl BioMorph_Fabric\n');
      expect(mtl).toContain('\nd 1.00000\nillum 2\n');
      const fabricBlock = mtl.slice(mtl.indexOf('newmtl BioMorph_Fabric'));
      emittedBlocks.add(fabricBlock);
    }
    expect(emittedBlocks.size).toBe(FABRIC_PRESETS.length);
  });

  it('buildOBJ() emits zero extra lines when garment is omitted, disabled, none, or empty', () => {
    const buffers = createMeshBuffers();
    const baseOpts = {
      buffers,
      bodyNormals: buffers.normals,
      metaJson: '{}',
      part: 'torso' as const,
      deformed: true,
      normals: true,
      baseName: 'parity_check',
    };
    const baseline = buildOBJ(baseOpts);

    expect(
      buildOBJ({
        ...baseOpts,
        cloth: { ...makeQuadCloth(), includeGarment: false },
      }),
    ).toBe(baseline);

    expect(
      buildOBJ({
        ...baseOpts,
        cloth: { ...makeQuadCloth(), garment: 'none' },
      }),
    ).toBe(baseline);

    expect(
      buildOBJ({
        ...baseOpts,
        cloth: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0]),
          indices: new Uint16Array([0, 1, 2]),
          garment: 'camisole',
        },
      }),
    ).toBe(baseline);

    expect(
      buildOBJ({
        ...baseOpts,
        cloth: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          indices: new Uint16Array([0, 1]),
          garment: 'camisole',
        },
      }),
    ).toBe(baseline);

    expect(
      buildOBJ({
        ...baseOpts,
        cloth: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          indices: new Uint16Array([0, 1, 99]),
          garment: 'camisole',
        },
      }),
    ).toBe(baseline);
  });

  it('buildOBJ() selects deformed positions vs restPos properly', () => {
    const buffers = createMeshBuffers();
    const cloth = makeQuadCloth();

    const deformedObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'pose_cloth',
      cloth,
    });
    const restObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'pose_cloth',
      cloth,
    });

    expect(deformedObj).toContain('o BioMorph_Garment\n');
    expect(deformedObj).toContain('v -0.200000 0.100000 0.300000\n');
    expect(deformedObj).not.toContain('v -0.180000 0.120000 0.280000\n');

    expect(restObj).toContain('o BioMorph_Garment\n');
    expect(restObj).toContain('v -0.180000 0.120000 0.280000\n');
    expect(restObj).not.toContain('v -0.200000 0.100000 0.300000\n');
  });

  it('buildOBJ() formats garment face records accurately across all UV/normal combinations and mixed fluid cursors', () => {
    const buffers = createMeshBuffers();
    const triNoUvNoNorm = {
      position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normal: null,
      uv: null,
      index: new Uint16Array([0, 1, 2]),
    };
    const triWithUvNoNorm = {
      position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normal: null,
      uv: new Float32Array([0, 0, 1, 0, 0, 1]),
      index: new Uint16Array([0, 1, 2]),
    };
    const mat = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0.5, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(0.5, 0.5, 0.5),
    );
    const fluid: FluidInstanceSource[] = [
      { material: 'BioMorph_Fluid', geometry: triNoUvNoNorm, matrix: mat.elements },
      { material: 'BioMorph_FluidTrail', geometry: triWithUvNoNorm, matrix: mat.elements },
    ];

    // 1) Body + mixed fluid (6 v, 3 vt, 0 vn) + Cloth with UVs & Normals
    const objFull = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'mixed_full',
      fluid,
      cloth: makeQuadCloth({ withNormals: true, withUvs: true }),
    });
    const fullParsed = parseObjVertexTables(objFull);
    expect(fullParsed.vertices).toHaveLength(VERT_COUNT + 6 + 4);
    expect(fullParsed.texCoords).toHaveLength(VERT_COUNT + 3 + 4);
    expect(fullParsed.normals).toHaveLength(VERT_COUNT + 0 + 4);

    const vBase = VERT_COUNT + 6 + 1; // 7912
    const vtBase = VERT_COUNT + 3 + 1; // 7909
    const vnBase = VERT_COUNT + 0 + 1; // 7906
    expect(fullParsed.garmentLines).toContain('g BioMorph_Fabric');
    expect(fullParsed.garmentLines).toContain('usemtl BioMorph_Fabric');
    expect(fullParsed.garmentLines).toContain(
      `f ${vBase}/${vtBase}/${vnBase} ${vBase + 1}/${vtBase + 1}/${vnBase + 1} ${vBase + 2}/${vtBase + 2}/${vnBase + 2}`,
    );
    expect(fullParsed.garmentLines).toContain(
      `f ${vBase}/${vtBase}/${vnBase} ${vBase + 2}/${vtBase + 2}/${vnBase + 2} ${vBase + 3}/${vtBase + 3}/${vnBase + 3}`,
    );

    // Verify resolved 1-based indices point to the cloth vertex/uv/normal values
    expect(fullParsed.vertices[vBase - 1]).toBe('v -0.200000 0.100000 0.300000');
    expect(fullParsed.texCoords[vtBase - 1]).toBe('vt 0.00000 0.00000');
    expect(fullParsed.normals[vnBase - 1]).toBe('vn 0.00000 0.00000 1.00000');

    // 2) Cloth with UVs and no Normals
    const objUvOnly = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: false,
      baseName: 'uv_only',
      cloth: makeQuadCloth({ withNormals: false, withUvs: true }),
    });
    const uvOnly = parseObjVertexTables(objUvOnly);
    expect(uvOnly.garmentLines).toContain(
      `f ${VERT_COUNT + 1}/${VERT_COUNT + 1} ${VERT_COUNT + 2}/${VERT_COUNT + 2} ${VERT_COUNT + 3}/${VERT_COUNT + 3}`,
    );

    // 3) Cloth with Normals and no UVs
    const objNormOnly = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'norm_only',
      cloth: makeQuadCloth({ withNormals: true, withUvs: false }),
    });
    const normOnly = parseObjVertexTables(objNormOnly);
    expect(normOnly.garmentLines).toContain(
      `f ${VERT_COUNT + 1}//${VERT_COUNT + 1} ${VERT_COUNT + 2}//${VERT_COUNT + 2} ${VERT_COUNT + 3}//${VERT_COUNT + 3}`,
    );

    // 4) Cloth with neither UVs nor Normals
    const objPosOnly = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: false,
      baseName: 'pos_only',
      cloth: makeQuadCloth({ withNormals: false, withUvs: false }),
    });
    const posOnly = parseObjVertexTables(objPosOnly);
    expect(posOnly.garmentLines).toContain(
      `f ${VERT_COUNT + 1} ${VERT_COUNT + 2} ${VERT_COUNT + 3}`,
    );
  });

  it('snapshotsShelf integrates getClothExportSource, garment toggle, and absent DOM checkbox fallback', () => {
    const store = createStudioStore();
    store.patch('cloth', { garment: 'camisole', fabric: 'silk' });

    const buffers = createMeshBuffers();
    const fluidSim = createBioFluidSimulation();
    const dropletGeo = new THREE.SphereGeometry(0.0058, 6, 4);
    const trailGeo = new THREE.SphereGeometry(0.0046, 6, 4);
    const clothSource = makeQuadCloth({ garment: undefined });

    const shelf = createSnapshotsShelf({
      store,
      buffers,
      fluidSim,
      dropletGeo,
      trailGeo,
      captureCurrentSettings: () => captureSettings(store.get(), TEST_CAMERA),
      applySettings: () => true,
      showToast: () => {},
      storage: null,
      getClothExportSource: () => clothSource,
    });

    const objWithGarment = shelf.buildCurrentOBJ({
      deformed: true,
      normals: true,
      droplets: false,
      garment: true,
      baseName: 'shelf_cloth',
    });
    expect(objWithGarment).toContain('o BioMorph_Garment\n');
    expect(objWithGarment).toContain('usemtl BioMorph_Fabric\n');

    const objWithoutGarment = shelf.buildCurrentOBJ({
      deformed: true,
      normals: true,
      droplets: false,
      garment: false,
      baseName: 'shelf_cloth',
    });
    expect(objWithoutGarment).not.toContain('o BioMorph_Garment');

    const mtlDefault = shelf.buildCurrentMTL();
    expect(mtlDefault).toContain('newmtl BioMorph_Fabric\nKd 0.62000 0.56000 0.52000\n');
    const mtlWithoutGarment = shelf.buildCurrentMTL({ garment: false });
    expect(mtlWithoutGarment).not.toContain('newmtl BioMorph_Fabric');

    // When garment is 'none', neither OBJ nor MTL includes BioMorph_Garment/BioMorph_Fabric
    store.patch('cloth', { garment: 'none' });
    expect(
      shelf.buildCurrentOBJ({
        deformed: true,
        normals: true,
        droplets: false,
        garment: true,
        baseName: 'shelf_none',
      }),
    ).not.toContain('o BioMorph_Garment');
    expect(shelf.buildCurrentMTL()).not.toContain('newmtl BioMorph_Fabric');

    // readExportOptions() safely defaults garment to true when #chk-export-garment is absent
    class FakeInputElement {
      checked: boolean;
      constructor(checked: boolean) {
        this.checked = checked;
      }
    }
    vi.stubGlobal('HTMLInputElement', FakeInputElement);
    vi.stubGlobal('document', {
      getElementById: (id: string) => {
        if (id === 'chk-export-deformed') return new FakeInputElement(true);
        if (id === 'chk-export-normals') return new FakeInputElement(false);
        if (id === 'chk-export-droplets') return new FakeInputElement(true);
        return null;
      },
    });
    expect(readExportOptions()).toEqual({
      deformed: true,
      normals: false,
      droplets: true,
      garment: true,
    });

    vi.stubGlobal('document', {
      getElementById: (id: string) => {
        if (id === 'chk-export-garment') return new FakeInputElement(false);
        return new FakeInputElement(true);
      },
    });
    expect(readExportOptions()).toEqual({
      deformed: true,
      normals: true,
      droplets: true,
      garment: false,
    });
  });

  it('buildOBJ() falls back to cloth.positions when restPos is empty or length-mismatched in rest pose (BUG-1)', () => {
    const buffers = createMeshBuffers();
    const baseCloth = makeQuadCloth();

    const emptyRestObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'empty_rest',
      cloth: { ...baseCloth, restPos: new Float32Array(0) },
    });
    const emptyParsed = parseObjVertexTables(emptyRestObj);
    expect(emptyRestObj).toContain('o BioMorph_Garment\n');
    expect(emptyParsed.vertices).toHaveLength(VERT_COUNT + 4);
    expect(emptyParsed.texCoords).toHaveLength(VERT_COUNT + 4);
    expect(emptyParsed.normals).toHaveLength(VERT_COUNT + 4);
    expect(emptyParsed.vertices[VERT_COUNT]).toBe('v -0.200000 0.100000 0.300000');
    expect(emptyParsed.garmentLines.filter((l) => l.startsWith('f '))).toEqual([
      `f ${VERT_COUNT + 1}/${VERT_COUNT + 1}/${VERT_COUNT + 1} ${VERT_COUNT + 2}/${VERT_COUNT + 2}/${VERT_COUNT + 2} ${VERT_COUNT + 3}/${VERT_COUNT + 3}/${VERT_COUNT + 3}`,
      `f ${VERT_COUNT + 1}/${VERT_COUNT + 1}/${VERT_COUNT + 1} ${VERT_COUNT + 3}/${VERT_COUNT + 3}/${VERT_COUNT + 3} ${VERT_COUNT + 4}/${VERT_COUNT + 4}/${VERT_COUNT + 4}`,
    ]);

    const shortRestObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'short_rest',
      cloth: { ...baseCloth, restPos: new Float32Array(9) },
    });
    const shortParsed = parseObjVertexTables(shortRestObj);
    expect(shortParsed.vertices).toHaveLength(VERT_COUNT + 4);
    expect(shortParsed.garmentLines.filter((l) => l.startsWith('f '))).toHaveLength(2);

    const longRestObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'long_rest',
      cloth: { ...baseCloth, restPos: new Float32Array(15) },
    });
    const longParsed = parseObjVertexTables(longRestObj);
    expect(longParsed.vertices).toHaveLength(VERT_COUNT + 4);
    expect(longParsed.texCoords).toHaveLength(VERT_COUNT + 4);
    expect(longParsed.normals).toHaveLength(VERT_COUNT + 4);
    expect(longParsed.garmentLines).toContain(
      `f ${VERT_COUNT + 1}/${VERT_COUNT + 1}/${VERT_COUNT + 1} ${VERT_COUNT + 2}/${VERT_COUNT + 2}/${VERT_COUNT + 2} ${VERT_COUNT + 3}/${VERT_COUNT + 3}/${VERT_COUNT + 3}`,
    );

    const matchingRestObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'matching_rest',
      cloth: baseCloth,
    });
    const matchingParsed = parseObjVertexTables(matchingRestObj);
    expect(matchingParsed.vertices[VERT_COUNT]).toBe('v -0.180000 0.120000 0.280000');
  });

  it('buildOBJ() formats normal-only fluid faces (f v//vn) and omits empty visible fluid geometry (BUG-2)', () => {
    const buffers = createMeshBuffers();
    const mat = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0.5, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(0.5, 0.5, 0.5),
    );
    const fluidNormOnly: FluidInstanceSource[] = [
      {
        material: 'BioMorph_Fluid',
        geometry: {
          position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          uv: null,
          index: new Uint16Array([0, 1, 2]),
        },
        matrix: mat.elements,
      },
    ];

    const objNormFluid = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'fluid_norm_only',
      fluid: fluidNormOnly,
      cloth: makeQuadCloth({ withNormals: true, withUvs: true }),
    });
    const parsedNorm = parseObjVertexTables(objNormFluid);
    expect(objNormFluid).toContain('o BioMorph_BioFluid\n');
    expect(parsedNorm.vertices).toHaveLength(VERT_COUNT + 3 + 4);
    expect(parsedNorm.texCoords).toHaveLength(VERT_COUNT + 0 + 4);
    expect(parsedNorm.normals).toHaveLength(VERT_COUNT + 3 + 4);
    expect(objNormFluid).toContain(
      `f ${VERT_COUNT + 1}//${VERT_COUNT + 1} ${VERT_COUNT + 2}//${VERT_COUNT + 2} ${VERT_COUNT + 3}//${VERT_COUNT + 3}\n`,
    );

    const clothVBase = VERT_COUNT + 3 + 1;
    const clothVtBase = VERT_COUNT + 0 + 1;
    const clothVnBase = VERT_COUNT + 3 + 1;
    expect(parsedNorm.garmentLines).toContain(
      `f ${clothVBase}/${clothVtBase}/${clothVnBase} ${clothVBase + 1}/${clothVtBase + 1}/${clothVnBase + 1} ${clothVBase + 2}/${clothVtBase + 2}/${clothVnBase + 2}`,
    );

    const baseline = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'empty_fluid_check',
    });
    const emptyFluidObj = buildOBJ({
      buffers,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: true,
      baseName: 'empty_fluid_check',
      fluid: [
        {
          material: 'BioMorph_Fluid',
          geometry: {
            position: new Float32Array(0),
            normal: new Float32Array(0),
            uv: new Float32Array(0),
            index: new Uint16Array(0),
          },
          matrix: mat.elements,
        },
        {
          material: 'BioMorph_FluidTrail',
          geometry: {
            position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            uv: new Float32Array([0, 0, 1, 0, 0, 1]),
            index: new Uint16Array(0),
          },
          matrix: mat.elements,
        },
      ],
    });
    expect(emptyFluidObj).toBe(baseline);
    expect(emptyFluidObj).not.toContain('o BioMorph_BioFluid');
    expect(emptyFluidObj).not.toContain('g BioMorph_Droplets');
    expect(emptyFluidObj).not.toContain('g BioMorph_Rivulets');
  });

  it('buildMTL() ignores invalid or Object.prototype fabricPreset keys safely', () => {
    const defaultMtl = readFileSync(join(root, 'tests/fixtures/golden/io/default.mtl'), 'utf8').replace(
      '# BioMorph 3D v3.7 materials',
      `# BioMorph 3D ${STUDIO_VERSION} materials`,
    );
    for (const badPreset of ['kevlar', 'toString', 'constructor', '__proto__']) {
      const mtl = buildMTL({
        baseHex: '#e8b28e',
        roughness: 0.46,
        fluidType: 'none',
        fabricPreset: badPreset as FabricPreset,
      });
      expect(mtl).toBe(defaultMtl);
      expect(mtl).not.toContain('newmtl BioMorph_Fabric');
      expect(mtl).not.toContain('undefined');
    }
  });

  it('readExportOptions() works safely when HTMLInputElement is undefined and ignores non-input elements (BUG-3)', () => {
    vi.stubGlobal('HTMLInputElement', undefined);
    vi.stubGlobal('document', {
      getElementById: () => null,
    });
    expect(readExportOptions()).toEqual({
      deformed: true,
      normals: true,
      droplets: true,
      garment: true,
    });

    vi.stubGlobal('document', {
      getElementById: (id: string) =>
        id === 'chk-export-garment' ? { checked: false } : { checked: true },
    });
    expect(readExportOptions()).toEqual({
      deformed: true,
      normals: true,
      droplets: true,
      garment: false,
    });

    class FakeInputElement {
      checked: boolean;
      constructor(checked: boolean) {
        this.checked = checked;
      }
    }
    vi.stubGlobal('HTMLInputElement', FakeInputElement);
    vi.stubGlobal('document', {
      getElementById: (id: string) =>
        id === 'chk-export-garment' ? { checked: false } : new FakeInputElement(true),
    });
    expect(readExportOptions()).toEqual({
      deformed: true,
      normals: true,
      droplets: true,
      garment: true,
    });
  });

  it('snapshotsShelf.buildCurrentOBJ() honors explicit clothSrc.includeGarment === false', () => {
    const store = createStudioStore();
    store.patch('cloth', { garment: 'camisole', fabric: 'silk' });

    const buffers = createMeshBuffers();
    const fluidSim = createBioFluidSimulation();
    const dropletGeo = new THREE.SphereGeometry(0.0058, 6, 4);
    const trailGeo = new THREE.SphereGeometry(0.0046, 6, 4);

    const shelf = createSnapshotsShelf({
      store,
      buffers,
      fluidSim,
      dropletGeo,
      trailGeo,
      captureCurrentSettings: () => captureSettings(store.get(), TEST_CAMERA),
      applySettings: () => true,
      showToast: () => {},
      storage: null,
      getClothExportSource: () => makeQuadCloth({ includeGarment: false }),
    });

    const objText = shelf.buildCurrentOBJ({
      deformed: true,
      normals: true,
      droplets: false,
      garment: true,
      baseName: 'cloth_opt_out',
    });
    expect(objText).not.toContain('o BioMorph_Garment');
    expect(objText).not.toContain('usemtl BioMorph_Fabric');
  });
});
