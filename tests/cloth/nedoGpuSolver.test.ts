import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { buildGarment } from '../../src/cloth/garments';
import {
  NEDO_PARAM_OFFSETS,
  NEDW_PARAM_COUNT,
  parseNedoWeights,
  toRowMajorFloat32,
} from '../../src/cloth/nedoWeights';
import {
  createNedoGpuSolver,
  evalNedoGnnReference,
  validateWgslStorageBindings,
} from '../../src/cloth/webgpu/nedoGpuSolver';
import { DAT_CLEAR_TOI_WGSL, DAT_TRUNCATE_WGSL } from '../../src/cloth/webgpu/shaders/datWgsl';
import {
  GATHER_AND_CONTACT_WGSL,
  HINGE_BENDING_WGSL,
  MORTON_BVH_REFIT_WGSL,
  PREDICT_POS_WGSL,
  SHELL_ELASTICITY_WGSL,
  STITCH_ENERGY_WGSL,
  WGSL_MAX_STORAGE_BUFFERS_PER_STAGE,
} from '../../src/cloth/webgpu/shaders/energyAndBvhWgsl';
import { buildNedoGnnWgsl } from '../../src/cloth/webgpu/shaders/nedoGnnWgsl';
import type {
  WebGpuBuffer,
  WebGpuDevice,
  WebGpuDeviceLostInfo,
  WebGpuNavigatorGpu,
} from '../../src/cloth/webgpu/webgpuTypes';
import { createDefaultState } from '../../src/state/studioState';

function hasBalancedBraces(src: string): boolean {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function createMockWebGpu(opts: { enableF16: boolean }): {
  gpu: WebGpuNavigatorGpu;
  submittedBatches: number[];
  mappedCount: number[];
  triggerLost: () => void;
} {
  const submittedBatches = [0];
  const mappedCount = [0];
  let resolveLost: (info: WebGpuDeviceLostInfo) => void = () => {};
  const lostPromise = new Promise<WebGpuDeviceLostInfo>((res) => {
    resolveLost = res;
  });

  const makeBuf = (size: number): WebGpuBuffer => {
    let raw = new ArrayBuffer(size);
    let mapped = false;
    return {
      size,
      get mapState() {
        return mapped ? 'mapped' : 'unmapped';
      },
      async mapAsync() {
        mapped = true;
        mappedCount[0]!++;
      },
      getMappedRange(offset = 0, byteLen = size - offset) {
        // Populate plausible non-NaN positions in staging slot on readback
        const f = new Float32Array(raw);
        for (let i = 0; i < f.length; i += 40) {
          f[i] = 0.01;
          f[i + 1] = 1.05;
          f[i + 2] = 0.14;
        }
        return raw.slice(offset, offset + byteLen);
      },
      unmap() {
        mapped = false;
      },
      destroy() {
        raw = new ArrayBuffer(0);
      },
    };
  };

  const features = new Set<string>(opts.enableF16 ? ['shader-f16'] : []);
  const device: WebGpuDevice = {
    features,
    limits: {
      maxStorageBuffersPerShaderStage: 8,
      maxComputeWorkgroupSizeX: 256,
    },
    queue: {
      submit() {
        submittedBatches[0]!++;
      },
      writeBuffer() {},
    },
    lost: lostPromise,
    createBuffer(desc) {
      return makeBuf(desc.size);
    },
    createShaderModule() {
      return {};
    },
    createComputePipeline() {
      return {
        getBindGroupLayout() {
          return {};
        },
      };
    },
    createBindGroup() {
      return {};
    },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          };
        },
        copyBufferToBuffer() {},
        finish() {
          return {};
        },
      };
    },
    destroy() {},
  };

  const gpu: WebGpuNavigatorGpu = {
    async requestAdapter() {
      return {
        features,
        async requestDevice() {
          return device;
        },
      };
    },
  };

  return {
    gpu,
    submittedBatches,
    mappedCount,
    triggerLost: () => resolveLost({ reason: 'destroyed', message: 'simulated gpu reset' }),
  };
}

describe('Phase 3 S4 NedoGpuSolver & WGSL kernels', () => {
  it('enforces <= 8 storage buffers and valid syntax across all 11 WGSL compute stages (f32 and f16)', () => {
    const f32Gnn = buildNedoGnnWgsl({ enableF16: false });
    const f16Gnn = buildNedoGnnWgsl({ enableF16: true });

    const allStages: Array<[string, string]> = [
      ['predict', PREDICT_POS_WGSL],
      ['shellElasticity', SHELL_ELASTICITY_WGSL],
      ['hingeBending', HINGE_BENDING_WGSL],
      ['stitchEnergy', STITCH_ENERGY_WGSL],
      ['gatherAndContact', GATHER_AND_CONTACT_WGSL],
      ['mortonBvhRefit', MORTON_BVH_REFIT_WGSL],
      ['gnnEmbedF32', f32Gnn.precondAndEmbedWgsl],
      ['gnnBlockF32', f32Gnn.graphBlockWgsl],
      ['gnnReadoutF32', f32Gnn.readoutWgsl],
      ['gnnEmbedF16', f16Gnn.precondAndEmbedWgsl],
      ['gnnBlockF16', f16Gnn.graphBlockWgsl],
      ['gnnReadoutF16', f16Gnn.readoutWgsl],
      ['datClearToi', DAT_CLEAR_TOI_WGSL],
      ['datTruncate', DAT_TRUNCATE_WGSL],
    ];

    for (const [label, wgsl] of allStages) {
      const check = validateWgslStorageBindings(wgsl);
      expect(check.valid, `${label} storage buffers=${check.storageCount}`).toBe(true);
      expect(check.storageCount).toBeLessThanOrEqual(WGSL_MAX_STORAGE_BUFFERS_PER_STAGE);
      expect(hasBalancedBraces(wgsl), `${label} balanced braces`).toBe(true);
      expect(wgsl).toContain('@compute @workgroup_size(64)');
    }
    expect(f16Gnn.precondAndEmbedWgsl).toContain('enable f16;');
    expect(f32Gnn.precondAndEmbedWgsl).not.toContain('enable f16;');
    expect(NEDO_PARAM_OFFSETS.totalParams).toBe(NEDW_PARAM_COUNT);
  });

  it('evaluates the real 113,574-parameter asset with finite output and permutation equivariance', async () => {
    const gz = await readFile(join(process.cwd(), 'public/assets/nedo_weights_9d_f16.nedw.gz'));
    const parsed = await parseNedoWeights(
      gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength),
    );
    const rowMajor = toRowMajorFloat32(parsed);

    // 4-vertex symmetric graph: edge (0-1) + self loops, (2-3) mirrored copy with mirrored X features
    const rowPtr = new Uint32Array([0, 2, 4, 6, 8]);
    const neighbors = new Uint32Array([0, 1, 0, 1, 2, 3, 2, 3]);
    const features = new Float32Array([
      0.12, -0.45, 0.08, 0.4, -1.1, 0.25, 0.01, -0.02, 0.005, // v0 (left)
      -0.05, -0.22, 0.14, -0.2, -0.7, 0.35, -0.01, -0.01, 0.002, // v1
      0.12, -0.45, 0.08, 0.4, -1.1, 0.25, 0.01, -0.02, 0.005, // v2 (identical copy of v0)
      -0.05, -0.22, 0.14, -0.2, -0.7, 0.35, -0.01, -0.01, 0.002, // v3 (identical copy of v1)
    ]);

    const delta = evalNedoGnnReference(rowMajor, features, rowPtr, neighbors, {
      blockIterations: 5,
      initialScale: parsed.initialScale,
    });
    expect(delta.length).toBe(12);
    let normSq = 0;
    for (let i = 0; i < delta.length; i++) {
      expect(Number.isFinite(delta[i])).toBe(true);
      normSq += delta[i]! * delta[i]!;
    }
    expect(normSq).toBeGreaterThan(0);

    // Graph isomorphism equivariance: {v0, v1} and {v2, v3} must yield identical descent vectors
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(delta[k]! - delta[6 + k]!)).toBeLessThan(1e-6);
      expect(Math.abs(delta[3 + k]! - delta[9 + k]!)).toBeLessThan(1e-6);
    }
  });

  it('falls back cleanly when navigator.gpu is absent and handles mock double-buffered readbacks and device.lost', async () => {
    const absent = await createNedoGpuSolver({ gpu: null });
    expect(absent).toBeNull();

    const gz = await readFile(join(process.cwd(), 'public/assets/nedo_weights_9d_f16.nedw.gz'));
    const weightsRaw = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength);
    const mock = createMockWebGpu({ enableF16: false });

    const solver = await createNedoGpuSolver({
      gpu: mock.gpu,
      weightsRaw,
    });
    expect(solver).not.toBeNull();
    if (!solver) return;
    expect(solver.isF16).toBe(false);
    expect(solver.isLost).toBe(false);

    const st = createDefaultState();
    const body = createMeshBuffers();
    rebuildMorphology(body, 'torso', st.anatomy, st.texture.baseHex, 'anatomical', false);
    const cloth = buildGarment('bralette', 'silk', 0.96, body, 'torso', st.anatomy)!;

    const params = {
      stiffnessScale: 1.0,
      friction: 0.4,
      iterations: 10,
      gravity: 1.0,
      symmetricBody: true,
    };

    const d0 = solver.step(cloth, body.positions, body.normals, body.indices, 1 / 60, params);
    expect(d0.backend).toBe('webgpu');
    expect(solver.dispatchedSteps).toBe(1);

    // Flush microtask queue so double-buffered mapAsync completes asynchronously
    await Promise.resolve();
    await Promise.resolve();
    expect(solver.stagedCompletions).toBe(1);

    // Invalidate generation before second mapAsync completes -> stale readback discarded cleanly
    const d1 = solver.step(cloth, body.positions, body.normals, body.indices, 1 / 60, params);
    expect(d1.backend).toBe('webgpu');
    solver.invalidateStaleReadbacks();
    await Promise.resolve();
    await Promise.resolve();
    expect(solver.stagedCompletions).toBe(1);

    // Simulate WebGPU device loss -> isLost signals fallback to CPU VBD solver
    mock.triggerLost();
    await Promise.resolve();
    expect(solver.isLost).toBe(true);

    solver.destroy();
  });
});
