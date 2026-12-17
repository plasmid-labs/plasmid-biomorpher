// WebGPU NeDO Compute Co-Processor Solver & Reference 113,574-Param GNN Evaluator (Phase 3 S4).
// Uses double-buffered async `mapAsync` staging with `resetGeneration` guard (zero queue stalls),
// strict <= 8 storage bindings per compute stage, and clean `device.lost` recovery signal.
import { SEG_U, SEG_V } from '../../anatomy/meshBuffers';
import { clamp } from '../../core/math';
import {
  computeClothNormals,
  FABRIC_PHYSICAL_PARAMS,
  type ClothBuffers,
} from '../clothBuffers';
import type {
  ClothPullInput,
  ClothSolverDiagnostics,
  ClothStepParams,
} from '../cpu/vbdDatCpuSolver';
import {
  extractNedoTensorSlices,
  loadNedoWeights,
  NEDO_DEFAULT_ASSET_URL,
  NEDO_PARAM_OFFSETS,
  parseNedoWeights,
  prepareNedoGpuWeights,
  toRowMajorFloat32,
  type ParsedNedoWeights,
} from '../nedoWeights';
import { DAT_CLEAR_TOI_WGSL, DAT_TRUNCATE_WGSL } from './shaders/datWgsl';
import {
  GATHER_AND_CONTACT_WGSL,
  HINGE_BENDING_WGSL,
  MORTON_BVH_REFIT_WGSL,
  PREDICT_POS_WGSL,
  SHELL_ELASTICITY_WGSL,
  STITCH_ENERGY_WGSL,
  WGSL_MAX_STORAGE_BUFFERS_PER_STAGE,
} from './shaders/energyAndBvhWgsl';
import { buildNedoGnnWgsl } from './shaders/nedoGnnWgsl';
import {
  getNavigatorGpu,
  GPU_BUFFER_USAGE,
  GPU_MAP_MODE,
  type WebGpuBuffer,
  type WebGpuComputePipeline,
  type WebGpuDevice,
  type WebGpuNavigatorGpu,
} from './webgpuTypes';

const VERT_STATE_FLOATS = 40; // 10 * vec4<f32> = 160 bytes per vertex
const MIN_CLEARANCE = 0.0014;
const DAT_TRUST_RADIUS = 0.0085;
const SELF_CONTACT_RADIUS = 0.0032;

export interface WgslBindingCheck {
  readonly valid: boolean;
  readonly storageCount: number;
  readonly maxAllowed: number;
}

/** Validates that a WGSL compute stage declares `<= 8` `var<storage, ...>` buffers. */
export function validateWgslStorageBindings(wgslCode: string): WgslBindingCheck {
  const matches = wgslCode.match(/var\s*<\s*storage\b/g);
  const storageCount = matches ? matches.length : 0;
  return {
    valid: storageCount <= WGSL_MAX_STORAGE_BUFFERS_PER_STAGE,
    storageCount,
    maxAllowed: WGSL_MAX_STORAGE_BUFFERS_PER_STAGE,
  };
}

function siluScalar(x: number): number {
  const xc = clamp(x, -16, 16);
  return xc / (1 + Math.exp(-xc));
}

function layerNorm96(
  input: Float32Array,
  inOff: number,
  w: Float32Array,
  b: Float32Array,
  out: Float32Array,
  outOff: number,
): void {
  let mean = 0;
  for (let c = 0; c < 96; c++) mean += input[inOff + c]!;
  mean /= 96;
  let sq = 0;
  for (let c = 0; c < 96; c++) {
    const d = input[inOff + c]! - mean;
    sq += d * d;
  }
  const invStd = 1 / Math.sqrt(sq / 96 + 1e-5);
  for (let c = 0; c < 96; c++) {
    const xHat = (input[inOff + c]! - mean) * invStd;
    out[outOff + c] = xHat * w[c]! + b[c]!;
  }
}

/**
 * Pure-TS reference implementation of the exact `113,574`-parameter NeDO `LearnedOptimizer` GNN.
 * Matches `NEDO_PARAM_OFFSETS` and `nedoGnnWgsl.ts` math for CPU unit verification without GPU hardware.
 */
export function evalNedoGnnReference(
  weightsF32: Float32Array,
  features9d: Float32Array,
  graphRowPtr: Uint32Array,
  graphNeighbors: Uint32Array,
  options?: {
    readonly blockIterations?: number;
    readonly initialScale?: number;
    readonly trustRadius?: number;
  },
): Float32Array {
  const vertCount = Math.floor(features9d.length / 9);
  if (graphRowPtr.length < vertCount + 1) {
    throw new Error(`Invalid graphRowPtr length ${graphRowPtr.length} for ${vertCount} vertices`);
  }
  const t = extractNedoTensorSlices(weightsF32);
  const blockIterations = options?.blockIterations ?? 5;
  const initialScale = options?.initialScale ?? 1e-4;
  const trustRadius = options?.trustRadius ?? DAT_TRUST_RADIUS;

  let hiddenA = new Float32Array(vertCount * 96);
  let hiddenB = new Float32Array(vertCount * 96);
  const hMid = new Float32Array(96);
  const nbrNorm = new Float32Array(vertCount * 96);
  const agg = new Float32Array(96);
  const h1 = new Float32Array(96);
  const n2 = new Float32Array(96);
  const ffnMid = new Float32Array(384);

  // 1. embed_mlp (9 -> 96 -> SiLU -> 96 -> 96)
  for (let v = 0; v < vertCount; v++) {
    const fBase = v * 9;
    for (let o = 0; o < 96; o++) {
      let acc = t.inputEnc0B[o]!;
      const row = o * 9;
      for (let i = 0; i < 9; i++) {
        acc += t.inputEnc0W[row + i]! * features9d[fBase + i]!;
      }
      hMid[o] = siluScalar(acc);
    }
    const oBase = v * 96;
    for (let o = 0; o < 96; o++) {
      let acc = t.inputEnc2B[o]!;
      const row = o * 96;
      for (let i = 0; i < 96; i++) {
        acc += t.inputEnc2W[row + i]! * hMid[i]!;
      }
      hiddenA[oBase + o] = acc;
    }
  }

  // 2. Recurrent GraphTransformer/GNN blocks
  for (let iter = 0; iter < blockIterations; iter++) {
    for (let v = 0; v < vertCount; v++) {
      layerNorm96(hiddenA, v * 96, t.norm1W, t.norm1B, nbrNorm, v * 96);
    }
    for (let v = 0; v < vertCount; v++) {
      const start = graphRowPtr[v]!;
      const end = graphRowPtr[v + 1]!;
      const deg = Math.max(1, end - start);
      agg.fill(0);
      for (let ptr = start; ptr < end; ptr++) {
        const nb = graphNeighbors[ptr]!;
        const nbOff = nb * 96;
        for (let c = 0; c < 96; c++) {
          agg[c] = agg[c]! + nbrNorm[nbOff + c]!;
        }
      }
      const invDeg = 1 / deg;
      for (let c = 0; c < 96; c++) agg[c] = agg[c]! * invDeg;

      const vOff = v * 96;
      for (let o = 0; o < 96; o++) {
        let acc = t.projB[o]!;
        const row = o * 96;
        for (let i = 0; i < 96; i++) acc += t.projW[row + i]! * agg[i]!;
        h1[o] = hiddenA[vOff + o]! + acc;
      }

      layerNorm96(h1, 0, t.norm2W, t.norm2B, n2, 0);
      for (let m = 0; m < 384; m++) {
        let acc = t.mlp0B[m]!;
        const row = m * 96;
        for (let i = 0; i < 96; i++) acc += t.mlp0W[row + i]! * n2[i]!;
        ffnMid[m] = siluScalar(acc);
      }
      for (let o = 0; o < 96; o++) {
        let acc = t.mlp2B[o]!;
        const row = o * 384;
        for (let m = 0; m < 384; m++) acc += t.mlp2W[row + m]! * ffnMid[m]!;
        hiddenB[vOff + o] = h1[o]! + acc;
      }
    }
    const swap = hiddenA;
    hiddenA = hiddenB;
    hiddenB = swap;
  }

  // 3. output_norm + dual heads (dir0/dir2 & scale0/scale2)
  const outNorm = new Float32Array(96);
  const dirMid = new Float32Array(96);
  const scMid = new Float32Array(96);
  const deltaOut = new Float32Array(vertCount * 3);

  for (let v = 0; v < vertCount; v++) {
    layerNorm96(hiddenA, v * 96, t.outNormW, t.outNormB, outNorm, 0);
    for (let i = 0; i < 96; i++) {
      let dAcc = t.dir0B[i]!;
      let sAcc = t.scale0B[i]!;
      const row = i * 96;
      for (let j = 0; j < 96; j++) {
        const val = outNorm[j]!;
        dAcc += t.dir0W[row + j]! * val;
        sAcc += t.scale0W[row + j]! * val;
      }
      dirMid[i] = siluScalar(dAcc);
      scMid[i] = siluScalar(sAcc);
    }

    let dx = 0;
    let dy = 0;
    let dz = 0;
    for (let k = 0; k < 3; k++) {
      let dSum = t.dir2B[k]!;
      let sSum = t.scale2B[k]!;
      const row = k * 96;
      for (let i = 0; i < 96; i++) {
        dSum += t.dir2W[row + i]! * dirMid[i]!;
        sSum += t.scale2W[row + i]! * scMid[i]!;
      }
      const scalePos = Math.log(1 + Math.exp(clamp(sSum, -8, 8)));
      const comp = dSum * scalePos * initialScale;
      if (k === 0) dx = comp;
      else if (k === 1) dy = comp;
      else dz = comp;
    }

    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len > trustRadius) {
      const sc = trustRadius / len;
      dx *= sc;
      dy *= sc;
      dz *= sc;
    }
    deltaOut[v * 3] = dx;
    deltaOut[v * 3 + 1] = dy;
    deltaOut[v * 3 + 2] = dz;
  }

  return deltaOut;
}

interface GpuClothResources {
  readonly cloth: ClothBuffers;
  readonly vertexCount: number;
  readonly clusterCount: number;
  readonly vertsBuf: WebGpuBuffer;
  readonly stagingBufs: readonly [WebGpuBuffer, WebGpuBuffer];
  readonly stagingBytes: number;
  readonly uniformBuf: WebGpuBuffer;
  readonly gnnUniformBuf: WebGpuBuffer;
  readonly datUniformBuf: WebGpuBuffer;
  readonly hiddenA: WebGpuBuffer;
  readonly hiddenB: WebGpuBuffer;
  readonly rawDeltaBuf: WebGpuBuffer;
  readonly toiBuf: WebGpuBuffer;
  readonly clusterAabbBuf: WebGpuBuffer;
  readonly rowPtrBuf: WebGpuBuffer;
  readonly neighborsBuf: WebGpuBuffer;
  readonly pinsBuf: WebGpuBuffer;
  readonly triIndicesBuf: WebGpuBuffer;
  readonly mortonOrderBuf: WebGpuBuffer;
  readonly bodyPosBuf: WebGpuBuffer;
  readonly bodyIndicesBuf: WebGpuBuffer;
}

interface CompiledGpuPipelines {
  readonly predict: WebGpuComputePipeline;
  readonly mortonRefit: WebGpuComputePipeline;
  readonly gnnEmbed: WebGpuComputePipeline;
  readonly gnnBlock: WebGpuComputePipeline;
  readonly gnnReadout: WebGpuComputePipeline;
  readonly datClearToi: WebGpuComputePipeline;
  readonly datTruncate: WebGpuComputePipeline;
}

/**
 * WebGPU Compute NeDO Cloth Solver.
 * Owns double-buffered async staging readbacks keyed by `resetGeneration` and cleanly
 * yields to `VbdDatCpuSolver` if `device.lost` fires or before staging frame 0 resolves.
 */
export class NedoGpuSolver {
  public readonly isF16: boolean;
  private readonly device: WebGpuDevice;
  private readonly parsedWeights: ParsedNedoWeights;
  private readonly weightsBuf: WebGpuBuffer;
  private readonly pipelines: CompiledGpuPipelines;
  private readonly stepUniformScratch = new ArrayBuffer(128);
  private readonly gnnUniformScratch = new ArrayBuffer(32);
  private readonly datUniformScratch = new ArrayBuffer(32);
  private readonly bodyPosScratch = new Float32Array((SEG_U + 1) * (SEG_V + 1) * 4);

  private resources: GpuClothResources | null = null;
  private latestReadback: Float32Array | null = null;
  private latestReadbackVertCount = 0;
  private readonly stagingPending: [boolean, boolean] = [false, false];
  private activeSlot: 0 | 1 = 0;
  private resetGeneration = 1;
  private lost = false;
  private disposed = false;
  private _dispatchedSteps = 0;
  private _stagedCompletions = 0;

  constructor(
    device: WebGpuDevice,
    parsedWeights: ParsedNedoWeights,
    isF16: boolean,
    weightsBuf: WebGpuBuffer,
    pipelines: CompiledGpuPipelines,
  ) {
    this.device = device;
    this.parsedWeights = parsedWeights;
    this.isF16 = isF16;
    this.weightsBuf = weightsBuf;
    this.pipelines = pipelines;

    void device.lost.then(() => {
      this.lost = true;
    });
  }

  public get isLost(): boolean {
    return this.lost || this.disposed;
  }

  public get currentResetGeneration(): number {
    return this.resetGeneration;
  }

  public get dispatchedSteps(): number {
    return this._dispatchedSteps;
  }

  public get stagedCompletions(): number {
    return this._stagedCompletions;
  }

  /** Invalidates any in-flight async staging readbacks when garments or parts switch/reset. */
  public invalidateStaleReadbacks(): void {
    this.resetGeneration++;
    this.latestReadback = null;
    this.latestReadbackVertCount = 0;
  }

  private destroyResources(): void {
    const r = this.resources;
    if (!r) return;
    r.vertsBuf.destroy();
    r.stagingBufs[0].destroy();
    r.stagingBufs[1].destroy();
    r.uniformBuf.destroy();
    r.gnnUniformBuf.destroy();
    r.datUniformBuf.destroy();
    r.hiddenA.destroy();
    r.hiddenB.destroy();
    r.rawDeltaBuf.destroy();
    r.toiBuf.destroy();
    r.clusterAabbBuf.destroy();
    r.rowPtrBuf.destroy();
    r.neighborsBuf.destroy();
    r.pinsBuf.destroy();
    r.triIndicesBuf.destroy();
    r.mortonOrderBuf.destroy();
    r.bodyPosBuf.destroy();
    r.bodyIndicesBuf.destroy();
    this.resources = null;
  }

  private ensureClothResources(
    cloth: ClothBuffers,
    bodyPositions: Float32Array,
    bodyIndices: Uint16Array,
  ): GpuClothResources {
    if (this.resources && this.resources.cloth === cloth) {
      return this.resources;
    }

    this.invalidateStaleReadbacks();
    this.destroyResources();

    const V = cloth.vertexCount;
    const F = cloth.triCount;
    const clusterCount = Math.max(1, Math.ceil(F / 64));
    const stagingBytes = V * VERT_STATE_FLOATS * 4;
    const d = this.device;

    const vertsInit = new Float32Array(V * VERT_STATE_FLOATS);
    for (let v = 0; v < V; v++) {
      const base = v * VERT_STATE_FLOATS;
      const v3 = v * 3;
      const isPin = cloth.pinned[v]! !== 0;
      const invMass = isPin ? 0 : 1 / Math.max(1e-6, cloth.vertexMass[v]!);
      vertsInit[base] = cloth.positions[v3]!;
      vertsInit[base + 1] = cloth.positions[v3 + 1]!;
      vertsInit[base + 2] = cloth.positions[v3 + 2]!;
      vertsInit[base + 3] = invMass;
      vertsInit[base + 4] = cloth.prevPos[v3]!;
      vertsInit[base + 5] = cloth.prevPos[v3 + 1]!;
      vertsInit[base + 6] = cloth.prevPos[v3 + 2]!;
      vertsInit[base + 7] = cloth.wetness[v]!;
      vertsInit[base + 8] = cloth.velocities[v3]!;
      vertsInit[base + 9] = cloth.velocities[v3 + 1]!;
      vertsInit[base + 10] = cloth.velocities[v3 + 2]!;
      vertsInit[base + 11] = cloth.strain[v]!;
    }

    const vertsBuf = d.createBuffer({
      label: 'nedo-verts',
      size: stagingBytes,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    d.queue.writeBuffer(vertsBuf, 0, vertsInit);

    const makeStaging = (idx: number) =>
      d.createBuffer({
        label: `nedo-staging-${idx}`,
        size: stagingBytes,
        usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
      });
    const stagingBufs: readonly [WebGpuBuffer, WebGpuBuffer] = [makeStaging(0), makeStaging(1)];
    this.stagingPending[0] = false;
    this.stagingPending[1] = false;
    this.activeSlot = 0;

    const makeStorage = (label: string, size: number, data?: ArrayBufferView): WebGpuBuffer => {
      const aligned = Math.max(16, Math.ceil(size / 16) * 16);
      const buf = d.createBuffer({
        label,
        size: aligned,
        usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
      });
      if (data) {
        d.queue.writeBuffer(buf, 0, data);
      }
      return buf;
    };

    const uniformBuf = d.createBuffer({
      label: 'nedo-step-u',
      size: 128,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const gnnUniformBuf = d.createBuffer({
      label: 'nedo-gnn-u',
      size: 32,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const datUniformBuf = d.createBuffer({
      label: 'nedo-dat-u',
      size: 32,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });

    const pinBytes = new ArrayBuffer(V * 32);
    const pinI32 = new Int32Array(pinBytes);
    const pinF32 = new Float32Array(pinBytes);
    for (let v = 0; v < V; v++) {
      const fOff = v * 8;
      pinI32[fOff] = cloth.pinBodyTri[v]!;
      pinF32[fOff + 1] = cloth.pinBodyBary[v * 3]!;
      pinF32[fOff + 2] = cloth.pinBodyBary[v * 3 + 1]!;
      pinF32[fOff + 3] = cloth.pinBodyBary[v * 3 + 2]!;
      pinF32[fOff + 4] = cloth.pinOffset[v * 3]!;
      pinF32[fOff + 5] = cloth.pinOffset[v * 3 + 1]!;
      pinF32[fOff + 6] = cloth.pinOffset[v * 3 + 2]!;
      pinF32[fOff + 7] = 0;
    }

    const triU32 = new Uint32Array(cloth.indices.length);
    for (let i = 0; i < cloth.indices.length; i++) triU32[i] = cloth.indices[i]!;

    const bodyIdxU32 = new Uint32Array(bodyIndices.length);
    for (let i = 0; i < bodyIndices.length; i++) bodyIdxU32[i] = bodyIndices[i]!;

    for (let b = 0; b < Math.floor(bodyPositions.length / 3); b++) {
      this.bodyPosScratch[b * 4] = bodyPositions[b * 3]!;
      this.bodyPosScratch[b * 4 + 1] = bodyPositions[b * 3 + 1]!;
      this.bodyPosScratch[b * 4 + 2] = bodyPositions[b * 3 + 2]!;
      this.bodyPosScratch[b * 4 + 3] = 0;
    }

    const res: GpuClothResources = {
      cloth,
      vertexCount: V,
      clusterCount,
      vertsBuf,
      stagingBufs,
      stagingBytes,
      uniformBuf,
      gnnUniformBuf,
      datUniformBuf,
      hiddenA: makeStorage('nedo-hA', V * 96 * 4),
      hiddenB: makeStorage('nedo-hB', V * 96 * 4),
      rawDeltaBuf: makeStorage('nedo-dx', V * 16),
      toiBuf: makeStorage('nedo-toi', V * 4),
      clusterAabbBuf: makeStorage('nedo-aabbs', clusterCount * 32),
      rowPtrBuf: makeStorage('nedo-rowPtr', cloth.graphRowPtr.byteLength, cloth.graphRowPtr),
      neighborsBuf: makeStorage('nedo-nbrs', cloth.graphNeighbors.byteLength, cloth.graphNeighbors),
      pinsBuf: makeStorage('nedo-pins', pinBytes.byteLength, new Uint8Array(pinBytes)),
      triIndicesBuf: makeStorage('nedo-tri', triU32.byteLength, triU32),
      mortonOrderBuf: makeStorage('nedo-morton', cloth.mortonOrder.byteLength, cloth.mortonOrder),
      bodyPosBuf: makeStorage('nedo-bodyPos', this.bodyPosScratch.byteLength, this.bodyPosScratch),
      bodyIndicesBuf: makeStorage('nedo-bodyIdx', bodyIdxU32.byteLength, bodyIdxU32),
    };
    this.resources = res;
    return res;
  }

  /** Submits a WebGPU NeDO compute step and schedules non-blocking double-buffered readback. */
  public step(
    cloth: ClothBuffers,
    bodyPositions: Float32Array,
    _bodyNormals: Float32Array,
    bodyIndices: Uint16Array,
    dt: number,
    params: ClothStepParams,
    pull?: ClothPullInput,
  ): ClothSolverDiagnostics {
    const t0 = performance.now();
    const res = this.ensureClothResources(cloth, bodyPositions, bodyIndices);
    const V = res.vertexCount;
    const clampedDt = clamp(dt, 0.001, 0.035);
    const subDt = clampedDt;
    const bodyVertCount = Math.min(Math.floor(bodyPositions.length / 3), (SEG_U + 1) * (SEG_V + 1));

    for (let b = 0; b < bodyVertCount; b++) {
      this.bodyPosScratch[b * 4] = bodyPositions[b * 3]!;
      this.bodyPosScratch[b * 4 + 1] = bodyPositions[b * 3 + 1]!;
      this.bodyPosScratch[b * 4 + 2] = bodyPositions[b * 3 + 2]!;
      this.bodyPosScratch[b * 4 + 3] = 0;
    }
    this.device.queue.writeBuffer(res.bodyPosBuf, 0, this.bodyPosScratch);

    const fabric = FABRIC_PHYSICAL_PARAMS[cloth.fabric];
    const stiff = clamp(params.stiffnessScale, 0.2, 4.5);
    const suU32 = new Uint32Array(this.stepUniformScratch);
    const suF32 = new Float32Array(this.stepUniformScratch);
    suU32[0] = V;
    suU32[1] = cloth.triCount;
    suU32[2] = cloth.hingeCount;
    suU32[3] = cloth.stitchCount;
    suU32[4] = res.clusterCount;
    suU32[5] = Math.floor(bodyIndices.length / 3);
    suF32[6] = subDt;
    suF32[7] = 1 / (subDt * subDt);
    suF32[8] = -9.81 * params.gravity;
    suF32[9] = Math.exp(-(params.damping ?? 3.2) * subDt);
    suF32[10] = fabric.stretchKe * stiff;
    suF32[11] = (fabric.areaKa + fabric.stretchKe) * stiff;
    suF32[12] = stiff;
    suF32[13] = stiff;
    suF32[14] = params.friction;
    suF32[15] = DAT_TRUST_RADIUS;
    suF32[16] = 0.0045;
    suF32[17] = MIN_CLEARANCE;
    suF32[18] = 7800;
    suF32[19] = 0.85;
    suU32[20] = 0;
    suF32[21] = this.parsedWeights.initialScale;
    suU32[22] = pull?.active ? 1 : 0;
    suU32[23] = pull?.tool === 'pressure' ? 2 : pull?.tool === 'poke' ? 1 : 0;
    suF32[24] = pull?.targetWorldPos[0] ?? 0;
    suF32[25] = pull?.targetWorldPos[1] ?? 0;
    suF32[26] = pull?.targetWorldPos[2] ?? 0;
    suF32[27] = pull?.forceGain ?? 1;
    suF32[28] = pull?.hitNormal[0] ?? 0;
    suF32[29] = pull?.hitNormal[1] ?? 0;
    suF32[30] = pull?.hitNormal[2] ?? 1;
    suF32[31] = pull ? 1 / (2 * Math.max(0.0036, Math.pow(pull.radius * 0.52, 2))) : 0;
    this.device.queue.writeBuffer(res.uniformBuf, 0, this.stepUniformScratch);

    const gnnU32 = new Uint32Array(this.gnnUniformScratch);
    const gnnF32 = new Float32Array(this.gnnUniformScratch);
    gnnU32[0] = V;
    gnnU32[1] = 0;
    gnnF32[2] = DAT_TRUST_RADIUS;
    gnnF32[3] = this.parsedWeights.initialScale;
    gnnF32[4] = 1 / subDt;
    this.device.queue.writeBuffer(res.gnnUniformBuf, 0, this.gnnUniformScratch);

    const datU32 = new Uint32Array(this.datUniformScratch);
    const datF32 = new Float32Array(this.datUniformScratch);
    datU32[0] = V;
    datU32[1] = res.clusterCount;
    datF32[2] = 1 / subDt;
    datF32[3] = MIN_CLEARANCE;
    datF32[4] = 0.85;
    datF32[5] = SELF_CONTACT_RADIUS;
    this.device.queue.writeBuffer(res.datUniformBuf, 0, this.datUniformScratch);

    const wgV = Math.max(1, Math.ceil(V / 64));
    const wgC = Math.max(1, Math.ceil(res.clusterCount / 64));
    const d = this.device;
    const p = this.pipelines;

    const encoder = d.createCommandEncoder({ label: 'nedo-cloth-step' });
    const pass = encoder.beginComputePass({ label: 'nedo-compute' });

    const bgPredict = d.createBindGroup({
      layout: p.predict.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.uniformBuf } },
        { binding: 1, resource: { buffer: res.vertsBuf } },
        { binding: 2, resource: { buffer: res.pinsBuf } },
        { binding: 3, resource: { buffer: res.bodyPosBuf } },
        { binding: 4, resource: { buffer: res.bodyIndicesBuf } },
      ],
    });
    pass.setPipeline(p.predict);
    pass.setBindGroup(0, bgPredict);
    pass.dispatchWorkgroups(wgV);

    const bgBvh = d.createBindGroup({
      layout: p.mortonRefit.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.uniformBuf } },
        { binding: 1, resource: { buffer: res.vertsBuf } },
        { binding: 2, resource: { buffer: res.triIndicesBuf } },
        { binding: 3, resource: { buffer: res.mortonOrderBuf } },
        { binding: 4, resource: { buffer: res.clusterAabbBuf } },
      ],
    });
    pass.setPipeline(p.mortonRefit);
    pass.setBindGroup(0, bgBvh);
    pass.dispatchWorkgroups(wgC);

    const bgEmbed = d.createBindGroup({
      layout: p.gnnEmbed.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.gnnUniformBuf } },
        { binding: 1, resource: { buffer: res.vertsBuf } },
        { binding: 2, resource: { buffer: this.weightsBuf } },
        { binding: 3, resource: { buffer: res.hiddenA } },
      ],
    });
    pass.setPipeline(p.gnnEmbed);
    pass.setBindGroup(0, bgEmbed);
    pass.dispatchWorkgroups(wgV);

    const blockPasses = Math.max(1, Math.min(5, Math.round(clamp(params.iterations, 4, 30) / 4)));
    for (let b = 0; b < blockPasses; b++) {
      const inBuf = b % 2 === 0 ? res.hiddenA : res.hiddenB;
      const outBuf = b % 2 === 0 ? res.hiddenB : res.hiddenA;
      const bgBlock = d.createBindGroup({
        layout: p.gnnBlock.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: res.gnnUniformBuf } },
          { binding: 1, resource: { buffer: inBuf } },
          { binding: 2, resource: { buffer: outBuf } },
          { binding: 3, resource: { buffer: this.weightsBuf } },
          { binding: 4, resource: { buffer: res.rowPtrBuf } },
          { binding: 5, resource: { buffer: res.neighborsBuf } },
        ],
      });
      pass.setPipeline(p.gnnBlock);
      pass.setBindGroup(0, bgBlock);
      pass.dispatchWorkgroups(wgV);
    }

    const finalHidden = blockPasses % 2 === 1 ? res.hiddenB : res.hiddenA;
    const bgReadout = d.createBindGroup({
      layout: p.gnnReadout.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.gnnUniformBuf } },
        { binding: 1, resource: { buffer: finalHidden } },
        { binding: 2, resource: { buffer: this.weightsBuf } },
        { binding: 3, resource: { buffer: res.rawDeltaBuf } },
      ],
    });
    pass.setPipeline(p.gnnReadout);
    pass.setBindGroup(0, bgReadout);
    pass.dispatchWorkgroups(wgV);

    const bgClearToi = d.createBindGroup({
      layout: p.datClearToi.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.datUniformBuf } },
        { binding: 1, resource: { buffer: res.toiBuf } },
      ],
    });
    pass.setPipeline(p.datClearToi);
    pass.setBindGroup(0, bgClearToi);
    pass.dispatchWorkgroups(wgV);

    const bgDat = d.createBindGroup({
      layout: p.datTruncate.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: res.datUniformBuf } },
        { binding: 1, resource: { buffer: res.vertsBuf } },
        { binding: 2, resource: { buffer: res.rawDeltaBuf } },
        { binding: 3, resource: { buffer: res.toiBuf } },
        { binding: 4, resource: { buffer: res.clusterAabbBuf } },
      ],
    });
    pass.setPipeline(p.datTruncate);
    pass.setBindGroup(0, bgDat);
    pass.dispatchWorkgroups(wgV);

    pass.end();

    const writeSlot = this.activeSlot;
    const shouldCopy = !this.stagingPending[writeSlot];
    if (shouldCopy) {
      encoder.copyBufferToBuffer(res.vertsBuf, 0, res.stagingBufs[writeSlot], 0, res.stagingBytes);
    }

    d.queue.submit([encoder.finish()]);
    this._dispatchedSteps++;

    if (shouldCopy) {
      this.stagingPending[writeSlot] = true;
      const capturedGen = this.resetGeneration;
      const stagingBuf = res.stagingBufs[writeSlot];
      void stagingBuf
        .mapAsync(GPU_MAP_MODE.READ, 0, res.stagingBytes)
        .then(() => {
          this.stagingPending[writeSlot] = false;
          if (!this.disposed && !this.lost && capturedGen === this.resetGeneration && this.resources?.vertexCount === V) {
            const view = new Float32Array(stagingBuf.getMappedRange(0, res.stagingBytes));
            if (!this.latestReadback || this.latestReadback.length !== view.length) {
              this.latestReadback = new Float32Array(view.length);
            }
            this.latestReadback.set(view);
            this.latestReadbackVertCount = V;
            this._stagedCompletions++;
          }
          try {
            stagingBuf.unmap();
          } catch {
            // Buffer already destroyed or unmapped during reset/device loss
          }
        })
        .catch(() => {
          this.stagingPending[writeSlot] = false;
        });
      this.activeSlot = writeSlot === 0 ? 1 : 0;
    }

    // Apply latest completed double-buffered GPU state (never blocking on queue completion)
    if (this.latestReadback && this.latestReadbackVertCount === V) {
      const rb = this.latestReadback;
      const pos = cloth.positions;
      const vel = cloth.velocities;
      for (let v = 0; v < V; v++) {
        const base = v * VERT_STATE_FLOATS;
        const v3 = v * 3;
        const px = rb[base]!;
        const py = rb[base + 1]!;
        const pz = rb[base + 2]!;
        if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
          pos[v3] = px;
          pos[v3 + 1] = py;
          pos[v3 + 2] = pz;
        }
        const vx = rb[base + 8]!;
        const vy = rb[base + 9]!;
        const vz = rb[base + 10]!;
        if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
          vel[v3] = vx;
          vel[v3 + 1] = vy;
          vel[v3 + 2] = vz;
        }
        cloth.contactGap[v] = rb[base + 15]!;
      }

      if (params.symmetricBody && !pull?.active) {
        const cx = cloth.centerLineX;
        const twoCx = 2 * cx;
        for (let v = 0; v < V; v++) {
          const m = cloth.mirrorVertex[v]!;
          if (m < v || m >= V) continue;
          const v3 = v * 3;
          if (m === v) {
            pos[v3] = cx;
            vel[v3] = 0;
          } else {
            const m3 = m * 3;
            const ax = 0.5 * (pos[v3]! + (twoCx - pos[m3]!));
            const ay = 0.5 * (pos[v3 + 1]! + pos[m3 + 1]!);
            const az = 0.5 * (pos[v3 + 2]! + pos[m3 + 2]!);
            pos[v3] = ax;
            pos[v3 + 1] = ay;
            pos[v3 + 2] = az;
            pos[m3] = twoCx - ax;
            pos[m3 + 1] = ay;
            pos[m3 + 2] = az;
          }
        }
      }
      computeClothNormals(cloth);
    }

    let maxSpeed = 0;
    let activeContacts = 0;
    let minGap = Infinity;
    for (let v = 0; v < V; v++) {
      const v3 = v * 3;
      const g = cloth.contactGap[v]!;
      if (g < minGap) minGap = g;
      if (cloth.contactBodyTri[v]! >= 0 && g < 0.0045) activeContacts++;
      const sp = Math.sqrt(
        cloth.velocities[v3]! ** 2 + cloth.velocities[v3 + 1]! ** 2 + cloth.velocities[v3 + 2]! ** 2,
      );
      if (sp > maxSpeed) maxSpeed = sp;
    }

    return {
      backend: 'webgpu',
      iterations: blockPasses,
      gradRms: 0,
      maxSpeed,
      minBodyGap: Number.isFinite(minGap) ? minGap : 0.05,
      activeContacts,
      stepTimeMs: performance.now() - t0,
    };
  }

  public destroy(): void {
    this.disposed = true;
    this.invalidateStaleReadbacks();
    this.destroyResources();
    this.weightsBuf.destroy();
    this.device.destroy();
  }
}

export async function createNedoGpuSolver(options?: {
  readonly gpu?: WebGpuNavigatorGpu | null;
  readonly weightsUrl?: string;
  readonly weightsRaw?: ArrayBuffer;
  readonly signal?: AbortSignal;
}): Promise<NedoGpuSolver | null> {
  const gpu = options?.gpu !== undefined ? options.gpu : getNavigatorGpu();
  if (!gpu) return null;

  let adapter = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  if (!adapter) return null;

  const adapterHasF16 = adapter.features.has('shader-f16');
  let device: WebGpuDevice | null = null;
  let useF16 = false;
  try {
    if (adapterHasF16) {
      try {
        device = await adapter.requestDevice({ requiredFeatures: ['shader-f16'] });
        useF16 = Boolean(device?.features.has('shader-f16'));
      } catch {
        device = await adapter.requestDevice();
        useF16 = false;
      }
    } else {
      device = await adapter.requestDevice();
      useF16 = false;
    }
  } catch {
    return null;
  }
  if (!device) return null;

  let parsedWeights: ParsedNedoWeights;
  try {
    if (options?.weightsRaw) {
      parsedWeights = await parseNedoWeights(options.weightsRaw, options.signal);
    } else {
      parsedWeights = await loadNedoWeights(
        options?.weightsUrl ?? NEDO_DEFAULT_ASSET_URL,
        options?.signal,
      );
    }
  } catch {
    device.destroy();
    return null;
  }

  const gnnShaders = buildNedoGnnWgsl({ enableF16: useF16 });
  const stageSources = [
    PREDICT_POS_WGSL,
    SHELL_ELASTICITY_WGSL,
    HINGE_BENDING_WGSL,
    STITCH_ENERGY_WGSL,
    GATHER_AND_CONTACT_WGSL,
    MORTON_BVH_REFIT_WGSL,
    gnnShaders.precondAndEmbedWgsl,
    gnnShaders.graphBlockWgsl,
    gnnShaders.readoutWgsl,
    DAT_CLEAR_TOI_WGSL,
    DAT_TRUNCATE_WGSL,
  ];
  for (const src of stageSources) {
    if (!validateWgslStorageBindings(src).valid) {
      device.destroy();
      return null;
    }
  }

  try {
    const gpuWeights = useF16
      ? prepareNedoGpuWeights(parsedWeights, true)
      : toRowMajorFloat32(parsedWeights);
    const weightsBuf = device.createBuffer({
      label: 'nedo-weights',
      size: Math.ceil(gpuWeights.byteLength / 16) * 16,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(weightsBuf, 0, gpuWeights);

    const compile = (label: string, code: string): WebGpuComputePipeline =>
      device!.createComputePipeline({
        label,
        layout: 'auto',
        compute: {
          module: device!.createShaderModule({ label, code }),
          entryPoint: 'main',
        },
      });

    const pipelines: CompiledGpuPipelines = {
      predict: compile('predict', PREDICT_POS_WGSL),
      mortonRefit: compile('morton-refit', MORTON_BVH_REFIT_WGSL),
      gnnEmbed: compile('gnn-embed', gnnShaders.precondAndEmbedWgsl),
      gnnBlock: compile('gnn-block', gnnShaders.graphBlockWgsl),
      gnnReadout: compile('gnn-readout', gnnShaders.readoutWgsl),
      datClearToi: compile('dat-clear', DAT_CLEAR_TOI_WGSL),
      datTruncate: compile('dat-truncate', DAT_TRUNCATE_WGSL),
    };

    return new NedoGpuSolver(device, parsedWeights, useF16, weightsBuf, pipelines);
  } catch {
    device.destroy();
    return null;
  }
}

export { NEDO_PARAM_OFFSETS };
