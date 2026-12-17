import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { VERT_COUNT, createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { buildMTL, buildOBJ, type FluidInstanceSource } from '../../src/io/objExporter';
import type { StudioSettings } from '../../src/io/stateSerializer';
import { STUDIO_VERSION } from '../../src/state/studioState';

const root = join(__dirname, '..', '..');

interface GoldenObjSummary {
  sha256: string;
  byteLength: number;
  lineCount: number;
  counts: {
    v: number;
    vn: number;
    vt: number;
    f: number;
    o: number;
    g: number;
    usemtl: number;
  };
  head: string[];
}

interface GoldenAnatomyFixture {
  full: Array<{
    part: string;
    gender: number;
    age: number;
    restPosF32LE: string;
    sha256: string;
  }>;
}

function decodeF32LE(base64: string): Float32Array {
  const bytes = Buffer.from(base64, 'base64');
  const out = new Float32Array(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

describe('objExporter', () => {
  it('produces byte-identical MTL for golden io/default.mtl and io/profile.mtl', () => {
    const defaultSettings = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/io/default.json'), 'utf8'),
    ) as StudioSettings;
    const profileSettings = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/io/profile.json'), 'utf8'),
    ) as StudioSettings;

    const defaultMtl = readFileSync(join(root, 'tests/fixtures/golden/io/default.mtl'), 'utf8').replace(
      '# BioMorph 3D v3.7 materials',
      `# BioMorph 3D ${STUDIO_VERSION} materials`,
    );
    const profileMtl = readFileSync(join(root, 'tests/fixtures/golden/io/profile.mtl'), 'utf8').replace(
      '# BioMorph 3D v3.7 materials',
      `# BioMorph 3D ${STUDIO_VERSION} materials`,
    );

    expect(
      buildMTL({
        baseHex: defaultSettings.texture.baseHex,
        roughness: defaultSettings.skinOptics.roughness,
        fluidType: defaultSettings.fluid.type,
      }),
    ).toBe(defaultMtl);

    expect(
      buildMTL({
        baseHex: profileSettings.texture.baseHex,
        roughness: profileSettings.skinOptics.roughness,
        fluidType: profileSettings.fluid.type,
      }),
    ).toBe(profileMtl);

    const serumMtl = buildMTL({
      baseHex: '#e8b28e',
      roughness: 0.46,
      fluidType: 'serum',
    });
    expect(serumMtl).toContain('Kd 1.00000 0.79000 0.55000');
  });

  it('matches golden io/default.obj.json head (60 lines) and record counts from anatomy restPos', () => {
    const defaultSettings = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/io/default.json'), 'utf8'),
    ) as StudioSettings;
    const goldenObj = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/io/default.obj.json'), 'utf8'),
    ) as GoldenObjSummary;
    const anatomy = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/golden/anatomy.json'), 'utf8'),
    ) as GoldenAnatomyFixture;

    const torsoFull = anatomy.full.find(
      (entry) => entry.part === 'torso' && entry.gender === 0.5 && entry.age === 26,
    );
    expect(torsoFull).toBeDefined();

    const buffers = createMeshBuffers();
    buffers.restPos.set(decodeF32LE(torsoFull!.restPosF32LE));

    const objText = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: JSON.stringify(defaultSettings),
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'golden',
    });

    expect(objText.endsWith('\n')).toBe(true);
    const lines = objText.split('\n');
    expect(lines.pop()).toBe('');

    const expectedHead = [...goldenObj.head];
    expectedHead[0] = expectedHead[0]!.replace(
      '# BioMorph 3D v3.7 parametric anatomy export',
      `# BioMorph 3D ${STUDIO_VERSION} parametric anatomy export`,
    );
    expect(lines.slice(0, 60)).toEqual(expectedHead);
    expect(lines).toHaveLength(goldenObj.lineCount);

    const countPrefix = (prefix: string): number => lines.filter((l) => l.startsWith(prefix)).length;
    expect(countPrefix('v ')).toBe(goldenObj.counts.v);
    expect(countPrefix('vn ')).toBe(goldenObj.counts.vn);
    expect(countPrefix('vt ')).toBe(goldenObj.counts.vt);
    expect(countPrefix('f ')).toBe(goldenObj.counts.f);
    expect(countPrefix('o ')).toBe(goldenObj.counts.o);
    expect(countPrefix('g ')).toBe(goldenObj.counts.g);
    expect(countPrefix('usemtl ')).toBe(goldenObj.counts.usemtl);
  });

  it('splits Dermis and Areola face groups at mask average > 0.5 and supports pose/no-normals', () => {
    const buffers = createMeshBuffers();
    buffers.positions.fill(1);
    buffers.restPos.fill(0);
    // Quad 0: vertices 0, 1, 85, 86.
    // Tri 0 = [0, 1, 85]: set 0 and 1 to 1.0 -> avg = 2/3 > 0.5 (Areola).
    // Tri 1 = [1, 86, 85]: avg = 1/3 <= 0.5 (Dermis).
    buffers.areolaMask[0] = 1.0;
    buffers.areolaMask[1] = 1.0;

    const objNoNormals = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: '{}',
      part: 'torso',
      deformed: true,
      normals: false,
      baseName: 'test_mesh',
    });

    expect(objNoNormals).toContain('# part=torso pose=deformed\n');
    expect(objNoNormals).toContain('\nv 1.000000 1.000000 1.000000\n');
    expect(objNoNormals).not.toContain('\nvn ');
    expect(objNoNormals).toContain('\ng BioMorph_Dermis\nusemtl BioMorph_Dermis\ns 1\n');
    expect(objNoNormals).toContain('\ng BioMorph_Areola\nusemtl BioMorph_Areola\ns 1\nf 1/1 2/2 86/86\n');
    expect(objNoNormals).toContain('\nf 2/2 87/87 86/86\n');
  });

  it('transforms visible fluid instances, skips hidden/small ones, and offsets indices', () => {
    const buffers = createMeshBuffers();

    const triGeo = {
      position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uv: new Float32Array([0, 0, 1, 0, 0, 1]),
      index: new Uint16Array([0, 1, 2]),
    };

    const visibleMat = new Matrix4().compose(
      new Vector3(0.1, 0.2, 0.3),
      new Quaternion(),
      new Vector3(0.5, 0.5, 0.5),
    );
    const tinyScaleMat = new Matrix4().compose(
      new Vector3(0, 0, 0),
      new Quaternion(),
      new Vector3(0.011, 0.011, 0.011),
    );
    const belowFloorMat = new Matrix4().compose(
      new Vector3(0, -21, 0),
      new Quaternion(),
      new Vector3(1, 1, 1),
    );
    const trailMat = new Matrix4().compose(
      new Vector3(-0.2, 0.4, 0.1),
      new Quaternion(),
      new Vector3(0.2, 0.2, 0.2),
    );

    const fluid: FluidInstanceSource[] = [
      { material: 'BioMorph_Fluid', geometry: triGeo, matrix: visibleMat.elements },
      { material: 'BioMorph_Fluid', geometry: triGeo, matrix: tinyScaleMat.elements },
      { material: 'BioMorph_FluidTrail', geometry: triGeo, matrix: belowFloorMat.elements },
      { material: 'BioMorph_FluidTrail', geometry: triGeo, matrix: trailMat.elements },
    ];

    const objText = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: true,
      baseName: 'fluid_test',
      fluid,
    });

    const lines = objText.trimEnd().split('\n');
    expect(lines.filter((l) => l === 'o BioMorph_BioFluid')).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith('v '))).toHaveLength(VERT_COUNT + 6);
    expect(lines.filter((l) => l.startsWith('vn '))).toHaveLength(VERT_COUNT + 6);
    expect(lines.filter((l) => l.startsWith('vt '))).toHaveLength(VERT_COUNT + 6);

    const b1 = VERT_COUNT + 1;
    const b2 = VERT_COUNT + 4;
    expect(objText).toContain('v 0.100000 0.200000 0.300000\n');
    expect(objText).toContain('v 0.600000 0.200000 0.300000\n');
    expect(objText).toContain('v 0.100000 0.700000 0.300000\n');
    expect(objText).toContain(
      `g BioMorph_Droplets\nusemtl BioMorph_Fluid\ns 1\nf ${b1}/${b1}/${b1} ${b1 + 1}/${b1 + 1}/${b1 + 1} ${b1 + 2}/${b1 + 2}/${b1 + 2}\n`,
    );
    expect(objText).toContain(
      `g BioMorph_Rivulets\nusemtl BioMorph_FluidTrail\ns 1\nf ${b2}/${b2}/${b2} ${b2 + 1}/${b2 + 1}/${b2 + 1} ${b2 + 2}/${b2 + 2}/${b2 + 2}\n`,
    );
  });

  it('omits BioMorph_BioFluid object when all fluid instances are skipped', () => {
    const buffers = createMeshBuffers();
    const skippedMat = new Matrix4().compose(
      new Vector3(0, -25, 0),
      new Quaternion(),
      new Vector3(1, 1, 1),
    );
    const objText = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: '{}',
      part: 'torso',
      deformed: false,
      normals: false,
      baseName: 'empty_fluid',
      fluid: [
        {
          material: 'BioMorph_Fluid',
          geometry: { position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) },
          matrix: skippedMat.elements,
        },
      ],
    });

    expect(objText).not.toContain('o BioMorph_BioFluid');
    expect(objText).not.toContain('g BioMorph_Droplets');
    expect(objText).not.toContain('g BioMorph_Rivulets');
  });
});
