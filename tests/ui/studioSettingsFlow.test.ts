import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers, VERT_COUNT } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { computeRestNormals, computeSmoothNormals } from '../../src/anatomy/normals';
import {
  createBioFluidSimulation,
  createMulberry32,
  MAX_DROPLETS,
  TRAIL_SEGMENTS,
  updateBioFluids,
} from '../../src/fluids/hydrodynamics';
import {
  buildMTL,
  buildOBJ,
  type FluidInstanceGeometry,
  type FluidInstanceSource,
} from '../../src/io/objExporter';
import { captureSettings, parseSettings, serializeSettings } from '../../src/io/stateSerializer';
import {
  createDefaultState,
  createStudioStore,
  type CameraSettings,
} from '../../src/state/studioState';

function geometryToInstanceView(geo: THREE.BufferGeometry): FluidInstanceGeometry {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const index = geo.getIndex();
  return {
    position: pos && 'array' in pos ? pos.array : [],
    normal: norm && 'array' in norm ? norm.array : null,
    uv: uv && 'array' in uv ? uv.array : null,
    index: index ? index.array : null,
  };
}

describe('studio settings and OBJ + bio-fluid export flow', () => {
  it('rebuilds anatomy, steps sweat droplets/rivulets for 10 frames, builds multi-mesh OBJ, and round-trips # BIOMORPH_META with camera', () => {
    const store = createStudioStore();
    store.set('part', 'torso');
    store.set('viewMode', 'anatomical');
    store.patch('anatomy', { gender: 0, chestVolume: 1.25 });
    store.patch('fluid', {
      type: 'sweat',
      wetness: 0.48,
      secretionRate: 0.65,
      viscosity: 0.18,
      adhesion: 0.28,
      beadScale: 1.0,
    });
    store.patch('skinOptics', { sssStrength: 0.92, roughness: 0.38 });

    const camera: CameraSettings = {
      theta: 0.73,
      phi: 1.21,
      radius: 3.1,
      target: [0.05, 0.1, -0.02],
    };

    const state = store.get();
    const buffers = createMeshBuffers();
    rebuildMorphology(
      buffers,
      state.part,
      state.anatomy,
      state.texture.baseHex,
      state.viewMode,
      false,
    );

    const rng = createMulberry32(1337);
    const fluidSim = createBioFluidSimulation({ rng });
    for (let step = 0; step < 10; step++) {
      updateBioFluids(fluidSim, buffers, 1 / 60, state.fluid, state.physics.gravity, rng);
    }

    const dropletGeo = geometryToInstanceView(new THREE.SphereGeometry(0.0058, 14, 10));
    const trailGeo = geometryToInstanceView(new THREE.SphereGeometry(0.0046, 10, 8));

    const activeCount = Math.floor(state.fluid.secretionRate * MAX_DROPLETS);
    const fluidSources: FluidInstanceSource[] = [];
    for (let k = 0; k < activeCount; k++) {
      fluidSources.push({
        material: 'BioMorph_Fluid',
        geometry: dropletGeo,
        matrix: fluidSim.dropletMatrices.subarray(k * 16, (k + 1) * 16),
      });
      const tBase = k * TRAIL_SEGMENTS;
      for (let seg = 0; seg < TRAIL_SEGMENTS; seg++) {
        fluidSources.push({
          material: 'BioMorph_FluidTrail',
          geometry: trailGeo,
          matrix: fluidSim.trailMatrices.subarray((tBase + seg) * 16, (tBase + seg + 1) * 16),
        });
      }
    }

    const captured = captureSettings(state, camera);
    const objText = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: JSON.stringify(captured),
      part: state.part,
      deformed: true,
      normals: true,
      baseName: 'studio_flow',
      fluid: fluidSources,
    });

    expect(objText).toContain('mtllib studio_flow.mtl\n');
    expect(objText).toContain('o BioMorph_Body\n');
    expect(objText).toContain('g BioMorph_Dermis\n');
    expect(objText).toContain('g BioMorph_Areola\n');
    expect(objText).toContain('o BioMorph_BioFluid\n');
    expect(objText).toContain('g BioMorph_Droplets\n');
    expect(objText).toContain('g BioMorph_Rivulets\n');

    const mtlText = buildMTL({
      baseHex: state.texture.baseHex,
      roughness: state.skinOptics.roughness,
      fluidType: state.fluid.type,
    });
    expect(mtlText).toContain('newmtl BioMorph_Dermis');
    expect(mtlText).toContain('newmtl BioMorph_Areola');
    expect(mtlText).toContain('newmtl BioMorph_Fluid');
    expect(mtlText).toContain('newmtl BioMorph_FluidTrail');

    const metaMatch = objText.match(/^# BIOMORPH_META:(\{.*\})$/m);
    expect(metaMatch?.[1]).toBeDefined();
    const rawMeta: unknown = JSON.parse(metaMatch?.[1] ?? '{}');

    const parsed = parseSettings(rawMeta, createDefaultState());
    expect(parsed).not.toBeNull();
    expect(parsed?.camera).toEqual(camera);

    const reCaptured = captureSettings(parsed!.state, parsed!.camera!);
    expect(serializeSettings(reCaptured)).toBe(serializeSettings(captured));
  });

  it('keeps rest-pose OBJ normals independent from live deformed positions and normals', () => {
    const state = createDefaultState();
    const buffers = createMeshBuffers();
    rebuildMorphology(
      buffers,
      state.part,
      state.anatomy,
      state.texture.baseHex,
      state.viewMode,
      false,
    );

    const baseRestObj = buildOBJ({
      buffers,
      bodyNormals: computeRestNormals(buffers),
      metaJson: '{}',
      part: state.part,
      deformed: false,
      normals: true,
      baseName: 'pose_check',
    });

    for (let i = 0; i < VERT_COUNT; i++) {
      const p3 = i * 3;
      const y = buffers.positions[p3 + 1] ?? 0;
      buffers.positions[p3 + 2] = (buffers.positions[p3 + 2] ?? 0) + 0.03 * Math.sin(y * 40);
    }
    computeSmoothNormals(buffers.positions, buffers.indices, buffers.normals);

    const deformedRestObj = buildOBJ({
      buffers,
      bodyNormals: computeRestNormals(buffers),
      metaJson: '{}',
      part: state.part,
      deformed: false,
      normals: true,
      baseName: 'pose_check',
    });
    const deformedLiveObj = buildOBJ({
      buffers,
      bodyNormals: buffers.normals,
      metaJson: '{}',
      part: state.part,
      deformed: true,
      normals: true,
      baseName: 'pose_check',
    });

    const extractVn = (obj: string): string[] => obj.match(/^vn .*/gm) ?? [];
    expect(extractVn(deformedRestObj)).toEqual(extractVn(baseRestObj));
    expect(extractVn(deformedLiveObj)).not.toEqual(extractVn(baseRestObj));
  });
});
