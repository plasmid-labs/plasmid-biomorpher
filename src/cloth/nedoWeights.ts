// Clean-room TypeScript loader, parser, IEEE-754 f16<->f32 converter, and 16-channel vec2
// weight interleaver for NeDO (`NEDW`) v1/v2 weight payloads (Phase 3 Slice S0).
// Pure compute helper: zero DOM or Node built-in dependencies.

export const NEDW_MAGIC_STR = 'NEDW' as const;
export const NEDW_MAGIC = 0x5744454e; // Little-endian 'NEDW'
export const NEDW_HEADER_BYTES = 20;
export const NEDW_PARAM_COUNT = 113574;
export const NEDO_TOTAL_PARAMS = NEDW_PARAM_COUNT;
export const NEDW_V1_BYTES = NEDW_HEADER_BYTES + NEDW_PARAM_COUNT * 4; // 454,316 bytes
export const NEDW_V2_BYTES = NEDW_HEADER_BYTES + NEDW_PARAM_COUNT * 2; // 227,168 bytes
export const NEDO_DEFAULT_ASSET_URL = './assets/nedo_weights_9d_f16.nedw.gz' as const;

export const NEDO_PARAM_OFFSETS = {
  inputEnc0W: 0,
  inputEnc0B: 864,
  inputEnc2W: 960,
  inputEnc2B: 10176,
  norm1W: 10272,
  norm1B: 10368,
  projW: 10464,
  projB: 19680,
  norm2W: 19776,
  norm2B: 19872,
  mlp0W: 19968,
  mlp0B: 56832,
  mlp2W: 57216,
  mlp2B: 94080,
  outNormW: 94176,
  outNormB: 94272,
  dir0W: 94368,
  dir0B: 103584,
  dir2W: 103680,
  dir2B: 103968,
  scale0W: 103971,
  scale0B: 113187,
  scale2W: 113283,
  scale2B: 113571,
  totalParams: 113574,
} as const;

export type NedoParamKey = Exclude<keyof typeof NEDO_PARAM_OFFSETS, 'totalParams'>;

export interface NedoParamSpec {
  readonly key: NedoParamKey;
  readonly torchKey: string;
  readonly offset: number;
  readonly shape: readonly [number] | readonly [number, number];
  readonly count: number;
  readonly interleaved: boolean;
}

export const NEDO_PARAM_SPECS: readonly NedoParamSpec[] = [
  { key: 'inputEnc0W', torchKey: 'input_encoder.0.weight', offset: 0, shape: [96, 9], count: 864, interleaved: false },
  { key: 'inputEnc0B', torchKey: 'input_encoder.0.bias', offset: 864, shape: [96], count: 96, interleaved: false },
  { key: 'inputEnc2W', torchKey: 'input_encoder.2.weight', offset: 960, shape: [96, 96], count: 9216, interleaved: true },
  { key: 'inputEnc2B', torchKey: 'input_encoder.2.bias', offset: 10176, shape: [96], count: 96, interleaved: false },
  { key: 'norm1W', torchKey: 'blocks.0.norm1.weight', offset: 10272, shape: [96], count: 96, interleaved: false },
  { key: 'norm1B', torchKey: 'blocks.0.norm1.bias', offset: 10368, shape: [96], count: 96, interleaved: false },
  { key: 'projW', torchKey: 'blocks.0.projection.weight', offset: 10464, shape: [96, 96], count: 9216, interleaved: true },
  { key: 'projB', torchKey: 'blocks.0.projection.bias', offset: 19680, shape: [96], count: 96, interleaved: false },
  { key: 'norm2W', torchKey: 'blocks.0.norm2.weight', offset: 19776, shape: [96], count: 96, interleaved: false },
  { key: 'norm2B', torchKey: 'blocks.0.norm2.bias', offset: 19872, shape: [96], count: 96, interleaved: false },
  { key: 'mlp0W', torchKey: 'blocks.0.mlp.0.weight', offset: 19968, shape: [384, 96], count: 36864, interleaved: true },
  { key: 'mlp0B', torchKey: 'blocks.0.mlp.0.bias', offset: 56832, shape: [384], count: 384, interleaved: false },
  { key: 'mlp2W', torchKey: 'blocks.0.mlp.2.weight', offset: 57216, shape: [96, 384], count: 36864, interleaved: true },
  { key: 'mlp2B', torchKey: 'blocks.0.mlp.2.bias', offset: 94080, shape: [96], count: 96, interleaved: false },
  { key: 'outNormW', torchKey: 'output_norm.weight', offset: 94176, shape: [96], count: 96, interleaved: false },
  { key: 'outNormB', torchKey: 'output_norm.bias', offset: 94272, shape: [96], count: 96, interleaved: false },
  { key: 'dir0W', torchKey: 'direction_head.0.weight', offset: 94368, shape: [96, 96], count: 9216, interleaved: true },
  { key: 'dir0B', torchKey: 'direction_head.0.bias', offset: 103584, shape: [96], count: 96, interleaved: false },
  { key: 'dir2W', torchKey: 'direction_head.2.weight', offset: 103680, shape: [3, 96], count: 288, interleaved: false },
  { key: 'dir2B', torchKey: 'direction_head.2.bias', offset: 103968, shape: [3], count: 3, interleaved: false },
  { key: 'scale0W', torchKey: 'scale_head.0.weight', offset: 103971, shape: [96, 96], count: 9216, interleaved: false },
  { key: 'scale0B', torchKey: 'scale_head.0.bias', offset: 113187, shape: [96], count: 96, interleaved: false },
  { key: 'scale2W', torchKey: 'scale_head.2.weight', offset: 113283, shape: [3, 96], count: 288, interleaved: false },
  { key: 'scale2B', torchKey: 'scale_head.2.bias', offset: 113571, shape: [3], count: 3, interleaved: false },
] as const;

export type NedoInterleaveSpec = readonly [offset: number, inCols: number, outRows: number];

export const NEDO_INTERLEAVE_SPECS: readonly NedoInterleaveSpec[] = [
  [NEDO_PARAM_OFFSETS.inputEnc2W, 96, 96],
  [NEDO_PARAM_OFFSETS.projW, 96, 96],
  [NEDO_PARAM_OFFSETS.mlp0W, 96, 384],
  [NEDO_PARAM_OFFSETS.mlp2W, 384, 96],
  [NEDO_PARAM_OFFSETS.dir0W, 96, 96],
] as const;

export type ParsedNedoWeights =
  | {
      readonly version: 1;
      readonly paramCount: number;
      readonly contactScale: number;
      readonly initialScale: number;
      readonly isF16: false;
      readonly weights: Float32Array;
    }
  | {
      readonly version: 2;
      readonly paramCount: number;
      readonly contactScale: number;
      readonly initialScale: number;
      readonly isF16: true;
      readonly weights: Uint16Array;
    };

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);

/** Decodes one IEEE-754 binary16 bit pattern (`0..65535`) into a JavaScript number (`float32` value). */
export function f16ToF32Scalar(bits: number): number {
  const h = bits & 0xffff;
  const sign = (h & 0x8000) << 16;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;

  if (exp === 0) {
    if (mant === 0) {
      _u32Scratch[0] = sign;
      return _f32Scratch[0] ?? 0;
    }
    let m = mant;
    let e = -14;
    while ((m & 0x400) === 0) {
      m <<= 1;
      e--;
    }
    _u32Scratch[0] = sign | ((e + 127) << 23) | ((m & 0x3ff) << 13);
    return _f32Scratch[0] ?? 0;
  }

  if (exp === 31) {
    _u32Scratch[0] = sign | 0x7f800000 | (mant !== 0 ? (mant << 13) | 0x400000 : 0);
    return _f32Scratch[0] ?? Number.NaN;
  }

  _u32Scratch[0] = sign | ((exp + 112) << 23) | (mant << 13);
  return _f32Scratch[0] ?? 0;
}

/** Encodes one number (`float32`) into IEEE-754 binary16 bits (`0..65535`) using round-to-nearest-even. */
export function f32ToF16Scalar(value: number): number {
  _f32Scratch[0] = value;
  const u32 = _u32Scratch[0] ?? 0;
  const sign = (u32 >>> 16) & 0x8000;
  const expBits = (u32 >>> 23) & 0xff;
  const mant = u32 & 0x7fffff;

  if (expBits === 0xff) {
    if (mant === 0) return sign | 0x7c00;
    return sign | 0x7e00 | (mant >>> 13);
  }

  let exp = expBits - 127;
  if (exp > 15) {
    return sign | 0x7c00;
  }

  if (exp >= -14) {
    let halfMant = mant >>> 13;
    const rem = mant & 0x1fff;
    if (rem > 0x1000 || (rem === 0x1000 && (halfMant & 1) !== 0)) {
      halfMant += 1;
      if (halfMant === 0x400) {
        halfMant = 0;
        exp += 1;
        if (exp > 15) return sign | 0x7c00;
      }
    }
    return sign | ((exp + 15) << 10) | halfMant;
  }

  if (exp >= -25) {
    const fullMant = 0x800000 | mant;
    const shift = -14 - exp + 13;
    let half = fullMant >>> shift;
    const remMask = (1 << shift) - 1;
    const halfBit = 1 << (shift - 1);
    const rem = fullMant & remMask;
    if (rem > halfBit || (rem === halfBit && (half & 1) !== 0)) {
      half += 1;
    }
    return sign | half;
  }

  return sign;
}

/** Converts IEEE-754 binary16 scalar bits or bulk `Uint16Array` to `number` or `Float32Array`. */
export function f16ToF32(bits: number): number;
export function f16ToF32(src: Uint16Array): Float32Array;
export function f16ToF32(input: number | Uint16Array): number | Float32Array {
  if (typeof input === 'number') {
    return f16ToF32Scalar(input);
  }
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    out[i] = f16ToF32Scalar(input[i] ?? 0);
  }
  return out;
}

/** Converts scalar `number` or bulk `Float32Array` to IEEE-754 binary16 (round-to-nearest-even). */
export function f32ToF16(value: number): number;
export function f32ToF16(src: Float32Array): Uint16Array;
export function f32ToF16(input: number | Float32Array): number | Uint16Array {
  if (typeof input === 'number') {
    return f32ToF16Scalar(input);
  }
  const out = new Uint16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    out[i] = f32ToF16Scalar(input[i] ?? 0);
  }
  return out;
}

function assertParamLength(length: number, label: string): void {
  if (length !== NEDW_PARAM_COUNT) {
    throw new Error(`${label}: expected ${NEDW_PARAM_COUNT} parameters, got ${length}`);
  }
}

/**
 * Packs the 5 row-major dense matrices (`inputEnc2W`, `projW`, `mlp0W`, `mlp2W`, `dir0W`) into
 * WebGPU 16-channel `vec2` interleaved layout. Only apply to un-interleaved row-major arrays
 * (such as `NEDW` v1); `NEDW` v2 binaries are already pre-interleaved on disk.
 */
export function interleaveDenseWeights<T extends Float32Array | Uint16Array>(flat: T): T {
  assertParamLength(flat.length, 'interleaveDenseWeights');
  const out = (flat instanceof Uint16Array ? new Uint16Array(flat) : new Float32Array(flat)) as T;
  for (const [base, inCols, outRows] of NEDO_INTERLEAVE_SPECS) {
    let dst = base;
    for (let o = 0; o < outRows; o += 32) {
      for (let col = 0; col < inCols; col++) {
        for (let s = 0; s < 16; s++) {
          const srcIdx = base + (o + s) * inCols + col;
          out[dst++] = flat[srcIdx] ?? 0;
          out[dst++] = flat[srcIdx + 16 * inCols] ?? 0;
        }
      }
    }
  }
  return out;
}

export const interleaveNedoWeights = interleaveDenseWeights;

/**
 * Exact inverse of `interleaveDenseWeights`: recovers `[outRows, inCols]` row-major layout
 * across the 5 dense matrices for CPU inspection or PyTorch comparison.
 */
export function deinterleaveDenseWeights<T extends Float32Array | Uint16Array>(packed: T): T {
  assertParamLength(packed.length, 'deinterleaveDenseWeights');
  const out = (packed instanceof Uint16Array ? new Uint16Array(packed) : new Float32Array(packed)) as T;
  for (const [base, inCols, outRows] of NEDO_INTERLEAVE_SPECS) {
    let srcIdx = base;
    for (let o = 0; o < outRows; o += 32) {
      for (let col = 0; col < inCols; col++) {
        for (let s = 0; s < 16; s++) {
          const dstIdx = base + (o + s) * inCols + col;
          out[dstIdx] = packed[srcIdx++] ?? 0;
          out[dstIdx + 16 * inCols] = packed[srcIdx++] ?? 0;
        }
      }
    }
  }
  return out;
}

export const deinterleaveNedoWeights = deinterleaveDenseWeights;

/**
 * Prepares `NEDW` weights for WebGPU `nnWeights` storage upload:
 * - `v2` (`isF16 === true`) is already pre-interleaved and MUST NOT be interleaved again;
 *   when `shader-f16` is unavailable (`useF16 === false`), expands directly via `f16ToF32`.
 * - `v1` (`isF16 === false`) is row-major on disk, so it is interleaved once and converted
 *   to `Uint16Array` only when `useF16 === true`.
 */
export function prepareNedoGpuWeights(
  parsed: ParsedNedoWeights,
  useF16: boolean,
): Uint16Array | Float32Array {
  if (parsed.isF16) {
    return useF16 ? parsed.weights : f16ToF32(parsed.weights);
  }
  const interleaved = interleaveDenseWeights(parsed.weights);
  return useF16 ? f32ToF16(interleaved) : interleaved;
}

/** Converts parsed `NEDW` v1 or v2 weights into a clean row-major `Float32Array(113574)`. */
export function toRowMajorFloat32(parsed: ParsedNedoWeights): Float32Array {
  if (parsed.isF16) {
    return deinterleaveDenseWeights(f16ToF32(parsed.weights));
  }
  return new Float32Array(parsed.weights);
}

/** Slices a row-major `113,574`-element weight buffer into the 24 `LearnedOptimizer` tensors. */
export function extractNedoTensorSlices(rowMajor: Float32Array): Record<NedoParamKey, Float32Array> {
  assertParamLength(rowMajor.length, 'extractNedoTensorSlices');
  const slices = {} as Record<NedoParamKey, Float32Array>;
  for (const spec of NEDO_PARAM_SPECS) {
    slices[spec.key] = rowMajor.slice(spec.offset, spec.offset + spec.count);
  }
  return slices;
}

/** Returns `true` when `bytes` begins with the RFC-1952 gzip magic header `[0x1f, 0x8b]`. */
export function isGzipCompressed(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Decompresses gzip-wrapped bytes via `DecompressionStream('gzip')`, or copies raw bytes directly. */
export async function gunzipBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<ArrayBuffer> {
  signal?.throwIfAborted?.();
  if (!isGzipCompressed(bytes)) {
    const rawCopy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    rawCopy.set(bytes);
    return rawCopy.buffer;
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream("gzip") is not available in this environment');
  }
  const owned = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  owned.set(bytes);
  const stream = new Blob([owned]).stream().pipeThrough(new DecompressionStream('gzip'));
  const decompressed = await new Response(stream).arrayBuffer();
  signal?.throwIfAborted?.();
  return decompressed;
}

/** Synchronously parses an uncompressed `NEDW` v1 or v2 `ArrayBuffer`. */
export function parseNedoWeightsRaw(raw: ArrayBuffer): ParsedNedoWeights {
  if (raw.byteLength < NEDW_HEADER_BYTES) {
    throw new Error(`NEDW buffer too small (${raw.byteLength} bytes; minimum ${NEDW_HEADER_BYTES})`);
  }

  const view = new DataView(raw);
  const magicU32 = view.getUint32(0, true);
  if (magicU32 !== NEDW_MAGIC) {
    const tag = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3),
    );
    throw new Error(`Invalid NEDW header magic: "${tag}" (0x${magicU32.toString(16)})`);
  }

  const version = view.getUint32(4, true);
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported NEDW version: ${version} (expected 1 or 2)`);
  }

  const paramCount = view.getUint32(8, true);
  if (paramCount !== NEDW_PARAM_COUNT) {
    throw new Error(`Unexpected NEDW parameter count: ${paramCount} (expected ${NEDW_PARAM_COUNT})`);
  }

  const contactScale = view.getFloat32(12, true);
  const initialScale = view.getFloat32(16, true);
  if (!Number.isFinite(contactScale) || contactScale <= 0) {
    throw new Error(`Invalid NEDW contactScale: ${contactScale}`);
  }
  if (!Number.isFinite(initialScale) || initialScale <= 0) {
    throw new Error(`Invalid NEDW initialScale: ${initialScale}`);
  }

  const isF16 = version === 2;
  const expectedBytes = NEDW_HEADER_BYTES + paramCount * (isF16 ? 2 : 4);
  if (raw.byteLength !== expectedBytes) {
    throw new Error(
      `Unexpected NEDW v${version} byte length: ${raw.byteLength} (expected ${expectedBytes})`,
    );
  }

  const payload = raw.slice(NEDW_HEADER_BYTES);
  if (isF16) {
    const weights = new Uint16Array(payload);
    for (let i = 0; i < weights.length; i++) {
      const val = f16ToF32Scalar(weights[i] ?? 0);
      if (!Number.isFinite(val)) {
        throw new Error(`Non-finite FP16 weight at index ${i}`);
      }
    }
    return {
      version: 2,
      paramCount,
      contactScale,
      initialScale,
      isF16: true,
      weights,
    };
  }

  const weights = new Float32Array(payload);
  for (let i = 0; i < weights.length; i++) {
    const val = weights[i] ?? Number.NaN;
    if (!Number.isFinite(val)) {
      throw new Error(`Non-finite FP32 weight at index ${i}`);
    }
  }
  return {
    version: 1,
    paramCount,
    contactScale,
    initialScale,
    isF16: false,
    weights,
  };
}

/** Encodes a row-major `113,574`-parameter `Float32Array` into uncompressed `NEDW` v1 or v2 bytes. */
export function encodeNedoWeightsRaw(
  rowMajor: Float32Array,
  options?: {
    readonly version?: 1 | 2;
    readonly contactScale?: number;
    readonly initialScale?: number;
  },
): ArrayBuffer {
  assertParamLength(rowMajor.length, 'encodeNedoWeightsRaw');
  const version = options?.version ?? 2;
  const contactScale = options?.contactScale ?? 1.0;
  const initialScale = options?.initialScale ?? 1e-4;
  if (!Number.isFinite(contactScale) || contactScale <= 0) {
    throw new Error(`Invalid contactScale: ${contactScale}`);
  }
  if (!Number.isFinite(initialScale) || initialScale <= 0) {
    throw new Error(`Invalid initialScale: ${initialScale}`);
  }
  for (let i = 0; i < rowMajor.length; i++) {
    if (!Number.isFinite(rowMajor[i] ?? Number.NaN)) {
      throw new Error(`Non-finite weight at index ${i}`);
    }
  }

  const isF16 = version === 2;
  const out = new ArrayBuffer(isF16 ? NEDW_V2_BYTES : NEDW_V1_BYTES);
  const view = new DataView(out);
  view.setUint32(0, NEDW_MAGIC, true);
  view.setUint32(4, version, true);
  view.setUint32(8, NEDW_PARAM_COUNT, true);
  view.setFloat32(12, contactScale, true);
  view.setFloat32(16, initialScale, true);

  if (isF16) {
    const interleaved = interleaveDenseWeights(rowMajor);
    const f16 = f32ToF16(interleaved);
    for (let i = 0; i < f16.length; i++) {
      const bits = f16[i] ?? 0;
      if (!Number.isFinite(f16ToF32Scalar(bits))) {
        throw new Error(`Weight overflowed FP16 at interleaved index ${i}`);
      }
      view.setUint16(NEDW_HEADER_BYTES + i * 2, bits, true);
    }
  } else {
    for (let i = 0; i < rowMajor.length; i++) {
      view.setFloat32(NEDW_HEADER_BYTES + i * 4, rowMajor[i] ?? 0, true);
    }
  }
  return out;
}

/** Parses either raw `NEDW` bytes or gzip-compressed `.nedw.gz` / `.nedo` bytes. */
export async function parseNedoWeights(
  buffer: ArrayBuffer,
  signal?: AbortSignal,
): Promise<ParsedNedoWeights> {
  const bytes = new Uint8Array(buffer);
  const raw = await gunzipBytes(bytes, signal);
  return parseNedoWeightsRaw(raw);
}

/** Fetches and parses a `.nedw` or `.nedw.gz` asset via `fetch` (relative path safe). */
export async function loadNedoWeights(
  url: string = NEDO_DEFAULT_ASSET_URL,
  signal?: AbortSignal,
): Promise<ParsedNedoWeights> {
  const response = await fetch(url, signal ? { signal } : undefined);
  if (!response.ok) {
    throw new Error(`Failed to fetch NeDO weights from ${url}: HTTP ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  signal?.throwIfAborted?.();
  return parseNedoWeights(buffer, signal);
}
