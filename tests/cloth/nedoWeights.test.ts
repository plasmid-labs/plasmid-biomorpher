import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NEDO_DEFAULT_ASSET_URL,
  NEDO_INTERLEAVE_SPECS,
  NEDO_PARAM_OFFSETS,
  NEDO_PARAM_SPECS,
  NEDO_TOTAL_PARAMS,
  NEDW_HEADER_BYTES,
  NEDW_MAGIC,
  NEDW_MAGIC_STR,
  NEDW_PARAM_COUNT,
  NEDW_V1_BYTES,
  NEDW_V2_BYTES,
  deinterleaveDenseWeights,
  deinterleaveNedoWeights,
  encodeNedoWeightsRaw,
  extractNedoTensorSlices,
  f16ToF32,
  f16ToF32Scalar,
  f32ToF16,
  f32ToF16Scalar,
  gunzipBytes,
  interleaveDenseWeights,
  interleaveNedoWeights,
  isGzipCompressed,
  loadNedoWeights,
  parseNedoWeights,
  parseNedoWeightsRaw,
  prepareNedoGpuWeights,
  toRowMajorFloat32,
} from '../../src/cloth/nedoWeights';

const root = join(__dirname, '..', '..');
const SHIPPED_ASSET_PATH = join(root, 'public', 'assets', 'nedo_weights_9d_f16.nedw.gz');
const SHIPPED_GZIP_SHA256 = 'd7b3246e0ec4f3617a744157a2c0bc24ae71943cf7d00684c474d5965b26371f';
const SHIPPED_RAW_SHA256 = '2c3546c431780a98f69d4356a7dca120ef665c8bd293b73174d268c1e4831b51';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

function makeDeterministicWeights(): Float32Array {
  const out = new Float32Array(NEDW_PARAM_COUNT);
  for (let i = 0; i < out.length; i++) {
    // Bounded smooth signal within [-2, 2] matching typical LearnedOptimizer scales
    out[i] = Math.sin(i * 0.01731) * 1.25 + Math.cos(i * 0.00419) * 0.5;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NEDW schema & binary constants', () => {
  it('defines exact header, parameter count, byte size, and default asset constants', () => {
    expect(NEDW_MAGIC_STR).toBe('NEDW');
    expect(NEDW_MAGIC).toBe(0x5744454e);
    expect(NEDW_HEADER_BYTES).toBe(20);
    expect(NEDW_PARAM_COUNT).toBe(113574);
    expect(NEDO_TOTAL_PARAMS).toBe(113574);
    expect(NEDW_V1_BYTES).toBe(454316);
    expect(NEDW_V2_BYTES).toBe(227168);
    expect(NEDO_DEFAULT_ASSET_URL).toBe('./assets/nedo_weights_9d_f16.nedw.gz');
  });

  it('defines 24 contiguous tensor specs summing exactly to 113,574 and 5 dense interleave matrices', () => {
    expect(NEDO_PARAM_SPECS).toHaveLength(24);
    expect(NEDO_PARAM_OFFSETS.totalParams).toBe(113574);

    let cursor = 0;
    const interleavedSpecs: Array<readonly [number, number, number]> = [];
    for (const spec of NEDO_PARAM_SPECS) {
      expect(spec.offset).toBe(cursor);
      expect(NEDO_PARAM_OFFSETS[spec.key]).toBe(spec.offset);
      const shapeProduct = spec.shape.reduce((acc, dim) => acc * dim, 1);
      expect(spec.count).toBe(shapeProduct);
      if (spec.interleaved) {
        expect(spec.shape).toHaveLength(2);
        const outRows = spec.shape[0];
        const inCols = spec.shape[1] ?? 0;
        interleavedSpecs.push([spec.offset, inCols, outRows]);
      }
      cursor += spec.count;
    }
    expect(cursor).toBe(113574);

    expect(NEDO_INTERLEAVE_SPECS).toEqual([
      [960, 96, 96],
      [10464, 96, 96],
      [19968, 96, 384],
      [57216, 384, 96],
      [94368, 96, 96],
    ]);
    expect(interleavedSpecs).toEqual([...NEDO_INTERLEAVE_SPECS]);
  });
});

describe('Shipped public/assets/nedo_weights_9d_f16.nedw.gz asset', () => {
  it('matches provenance digests, decompresses cleanly, parses v2 metadata, and slices all 24 tensors', async () => {
    const gzBytes = new Uint8Array(readFileSync(SHIPPED_ASSET_PATH));
    expect(isGzipCompressed(gzBytes)).toBe(true);
    expect(gzBytes.byteLength).toBe(210327);
    expect(sha256Hex(gzBytes)).toBe(SHIPPED_GZIP_SHA256);

    const gzBuf = toArrayBuffer(gzBytes);
    const rawBuf = await gunzipBytes(gzBytes);
    expect(rawBuf.byteLength).toBe(NEDW_V2_BYTES);
    expect(sha256Hex(new Uint8Array(rawBuf))).toBe(SHIPPED_RAW_SHA256);

    const parsed = await parseNedoWeights(gzBuf);
    expect(parsed.version).toBe(2);
    expect(parsed.isF16).toBe(true);
    expect(parsed.paramCount).toBe(NEDW_PARAM_COUNT);
    expect(parsed.contactScale).toBe(1.0);
    expect(parsed.initialScale).toBeCloseTo(1e-4, 9);
    expect(parsed.weights).toBeInstanceOf(Uint16Array);
    expect(parsed.weights).toHaveLength(NEDW_PARAM_COUNT);
    for (let i = 0; i < parsed.weights.length; i++) {
      const val = f16ToF32Scalar(parsed.weights[i] ?? 0);
      expect(Number.isFinite(val)).toBe(true);
    }

    const rowMajor = toRowMajorFloat32(parsed);
    expect(rowMajor).toHaveLength(NEDW_PARAM_COUNT);
    for (let i = 0; i < rowMajor.length; i++) {
      expect(Number.isFinite(rowMajor[i] ?? Number.NaN)).toBe(true);
    }

    const slices = extractNedoTensorSlices(rowMajor);
    expect(Object.keys(slices)).toHaveLength(24);
    for (const spec of NEDO_PARAM_SPECS) {
      expect(slices[spec.key]).toHaveLength(spec.count);
    }

    const scale2B = slices.scale2B;
    expect(scale2B).toHaveLength(3);
    const meanScaleBias = ((scale2B[0] ?? 0) + (scale2B[1] ?? 0) + (scale2B[2] ?? 0)) / 3;
    expect(Math.abs(meanScaleBias - Math.log(3))).toBeLessThan(0.05);
  });
});

describe('IEEE-754 binary16 f16ToF32 / f32ToF16 conversion', () => {
  it('handles exact bit patterns, +/-0, subnormals, RNE ties, overflow, +/-Inf, and NaN', () => {
    // +0 and -0 preservation
    expect(f32ToF16(0)).toBe(0x0000);
    expect(f32ToF16(-0)).toBe(0x8000);
    expect(Object.is(f16ToF32(0x0000), 0)).toBe(true);
    expect(Object.is(f16ToF32(0x8000), -0)).toBe(true);

    // Normals & exact extremes
    expect(f32ToF16(1.0)).toBe(0x3c00);
    expect(f32ToF16(-1.0)).toBe(0xbc00);
    expect(f16ToF32(0x3c00)).toBe(1.0);
    expect(f16ToF32(0xbc00)).toBe(-1.0);
    expect(f32ToF16(1e-4)).toBe(0x068e);
    expect(Math.abs(f16ToF32(0x068e) - 1e-4)).toBeLessThan(1e-6);
    expect(f32ToF16(65504)).toBe(0x7bff);
    expect(f16ToF32(0x7bff)).toBe(65504);

    // Overflow to +/-Inf
    expect(f32ToF16(65519)).toBe(0x7bff);
    expect(f32ToF16(65520)).toBe(0x7c00);
    expect(f32ToF16(-1e5)).toBe(0xfc00);
    expect(f32ToF16(Number.POSITIVE_INFINITY)).toBe(0x7c00);
    expect(f32ToF16(Number.NEGATIVE_INFINITY)).toBe(0xfc00);
    expect(f16ToF32(0x7c00)).toBe(Number.POSITIVE_INFINITY);
    expect(f16ToF32(0xfc00)).toBe(Number.NEGATIVE_INFINITY);

    // Subnormals & RNE ties-to-even
    const pow2Neg24 = Math.pow(2, -24);
    const pow2Neg25 = Math.pow(2, -25);
    const pow2Neg14 = Math.pow(2, -14);
    const pow2Neg26 = Math.pow(2, -26);

    expect(f32ToF16(pow2Neg24)).toBe(0x0001);
    expect(f16ToF32(0x0001)).toBe(pow2Neg24);
    expect(f32ToF16(pow2Neg25)).toBe(0x0000); // exact tie between 0 (even) and 1 (odd)
    expect(f32ToF16(1.5 * pow2Neg25)).toBe(0x0001);
    expect(f32ToF16(3 * pow2Neg25)).toBe(0x0002); // exact tie between 1 (odd) and 2 (even)
    expect(f32ToF16(pow2Neg14 - pow2Neg26)).toBe(0x0400); // rounds up across subnormal->normal boundary
    expect(f32ToF16(pow2Neg14 - pow2Neg25)).toBe(0x0400); // tie-to-even across subnormal->normal boundary
    expect(f32ToF16(pow2Neg14 - pow2Neg24)).toBe(0x03ff);
    expect(f32ToF16(-pow2Neg26)).toBe(0x8000); // underflows preserving negative sign

    // NaN handling (quiet + signaling)
    const encodedNan = f32ToF16(Number.NaN);
    expect((encodedNan & 0x7c00) === 0x7c00 && (encodedNan & 0x03ff) !== 0).toBe(true);
    expect(Number.isNaN(f16ToF32(encodedNan))).toBe(true);
    expect(Number.isNaN(f16ToF32(0x7e00))).toBe(true);
    expect(Number.isNaN(f16ToF32(0x7c01))).toBe(true);
    expect(f32ToF16Scalar(1.0)).toBe(0x3c00);
  });

  it('round-trips Float32Array samples in [-2, 2] within 1e-3 error', () => {
    const src = new Float32Array(4097);
    for (let i = 0; i < src.length; i++) {
      src[i] = -2.0 + (4.0 * i) / (src.length - 1);
    }
    const packed = f32ToF16(src);
    expect(packed).toBeInstanceOf(Uint16Array);
    const decoded = f16ToF32(packed);
    expect(decoded).toBeInstanceOf(Float32Array);
    expect(decoded).toHaveLength(src.length);

    let maxErr = 0;
    for (let i = 0; i < src.length; i++) {
      const err = Math.abs((src[i] ?? 0) - (decoded[i] ?? 0));
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1e-3);
  });
});

describe('16-channel vec2 interleaving, GPU prep & NEDW v1/v2 round-trips', () => {
  it('inverts interleaveDenseWeights bit-for-bit on Float32Array and Uint16Array', () => {
    expect(interleaveNedoWeights).toBe(interleaveDenseWeights);
    expect(deinterleaveNedoWeights).toBe(deinterleaveDenseWeights);

    const f32RowMajor = makeDeterministicWeights();
    const f32Interleaved = interleaveDenseWeights(f32RowMajor);
    expect(f32Interleaved).not.toBe(f32RowMajor);
    // Dense interleaved matrix values are permuted while biases stay untouched
    expect(f32Interleaved[960 + 1]).not.toBe(f32RowMajor[960 + 1]);
    expect(f32Interleaved.slice(0, 960)).toEqual(f32RowMajor.slice(0, 960));
    expect(f32Interleaved.slice(103971)).toEqual(f32RowMajor.slice(103971));

    const f32Recovered = deinterleaveDenseWeights(f32Interleaved);
    expect(f32Recovered).toEqual(f32RowMajor);

    const u16RowMajor = f32ToF16(f32RowMajor);
    const u16Interleaved = interleaveDenseWeights(u16RowMajor);
    const u16Recovered = deinterleaveDenseWeights(u16Interleaved);
    expect(u16Recovered).toEqual(u16RowMajor);
  });

  it('never double-interleaves v2 in prepareNedoGpuWeights and round-trips v1/v2 payloads', () => {
    const rowMajor = makeDeterministicWeights();

    const v2Raw = encodeNedoWeightsRaw(rowMajor, {
      version: 2,
      contactScale: 1.25,
      initialScale: 2e-4,
    });
    expect(v2Raw.byteLength).toBe(NEDW_V2_BYTES);
    const v2Parsed = parseNedoWeightsRaw(v2Raw);
    expect(v2Parsed.version).toBe(2);
    expect(v2Parsed.isF16).toBe(true);
    expect(v2Parsed.contactScale).toBeCloseTo(1.25, 6);
    expect(v2Parsed.initialScale).toBeCloseTo(2e-4, 8);

    // v2 weights are already pre-interleaved on disk -> must not double-interleave
    const gpuF16 = prepareNedoGpuWeights(v2Parsed, true);
    expect(gpuF16).toBe(v2Parsed.weights);

    const gpuF32FromV2 = prepareNedoGpuWeights(v2Parsed, false);
    expect(gpuF32FromV2).toBeInstanceOf(Float32Array);
    const expectedInterleavedFromV2 = interleaveDenseWeights(toRowMajorFloat32(v2Parsed));
    expect(gpuF32FromV2).toEqual(expectedInterleavedFromV2);

    // v1 round-trip & parity with v2 GPU upload
    const v1Raw = encodeNedoWeightsRaw(rowMajor, {
      version: 1,
      contactScale: 1.25,
      initialScale: 2e-4,
    });
    expect(v1Raw.byteLength).toBe(NEDW_V1_BYTES);
    const v1Parsed = parseNedoWeightsRaw(v1Raw);
    expect(v1Parsed.version).toBe(1);
    expect(v1Parsed.isF16).toBe(false);
    expect(v1Parsed.weights).toEqual(rowMajor);
    expect(toRowMajorFloat32(v1Parsed)).toEqual(rowMajor);

    const gpuF16FromV1 = prepareNedoGpuWeights(v1Parsed, true);
    expect(gpuF16FromV1).toEqual(v2Parsed.weights);

    const gpuF32FromV1 = prepareNedoGpuWeights(v1Parsed, false);
    expect(gpuF32FromV1).toEqual(interleaveDenseWeights(rowMajor));

    const v2RowMajor = toRowMajorFloat32(v2Parsed);
    let maxErr = 0;
    for (let i = 0; i < rowMajor.length; i++) {
      const err = Math.abs((rowMajor[i] ?? 0) - (v2RowMajor[i] ?? 0));
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1e-3);
  });
});

describe('Error validation, AbortSignal, and loadNedoWeights fetch behavior', () => {
  it('rejects malformed NEDW headers, payload sizes, invalid scales, and non-finite weights', () => {
    const validRowMajor = makeDeterministicWeights();
    const validV2 = encodeNedoWeightsRaw(validRowMajor, { version: 2 });
    const validV1 = encodeNedoWeightsRaw(validRowMajor, { version: 1 });

    expect(() => parseNedoWeightsRaw(new ArrayBuffer(19))).toThrow(/too small/i);

    const badMagic = validV2.slice(0);
    new Uint8Array(badMagic).set([0x4e, 0x4f, 0x50, 0x45], 0); // 'NOPE'
    expect(() => parseNedoWeightsRaw(badMagic)).toThrow(/magic/i);

    for (const badVersion of [0, 3]) {
      const copy = validV2.slice(0);
      new DataView(copy).setUint32(4, badVersion, true);
      expect(() => parseNedoWeightsRaw(copy)).toThrow(/version/i);
    }

    const badCount = validV2.slice(0);
    new DataView(badCount).setUint32(8, NEDW_PARAM_COUNT - 1, true);
    expect(() => parseNedoWeightsRaw(badCount)).toThrow(/parameter count/i);

    expect(() => parseNedoWeightsRaw(validV2.slice(0, NEDW_V2_BYTES - 2))).toThrow(/byte length/i);
    const oversized = new Uint8Array(NEDW_V2_BYTES + 2);
    oversized.set(new Uint8Array(validV2), 0);
    expect(() => parseNedoWeightsRaw(oversized.buffer)).toThrow(/byte length/i);
    expect(() => parseNedoWeightsRaw(validV1.slice(0, NEDW_V1_BYTES - 4))).toThrow(/byte length/i);

    for (const badScale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const badContact = validV2.slice(0);
      new DataView(badContact).setFloat32(12, badScale, true);
      expect(() => parseNedoWeightsRaw(badContact)).toThrow(/contactScale/i);

      const badInitial = validV2.slice(0);
      new DataView(badInitial).setFloat32(16, badScale, true);
      expect(() => parseNedoWeightsRaw(badInitial)).toThrow(/initialScale/i);
    }

    for (const badBits of [0x7e00, 0x7c00, 0xfc00]) {
      const badF16 = validV2.slice(0);
      new DataView(badF16).setUint16(NEDW_HEADER_BYTES + 14, badBits, true);
      expect(() => parseNedoWeightsRaw(badF16)).toThrow(/non-finite fp16/i);
    }

    for (const badFloat of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const badF32 = validV1.slice(0);
      new DataView(badF32).setFloat32(NEDW_HEADER_BYTES + 12, badFloat, true);
      expect(() => parseNedoWeightsRaw(badF32)).toThrow(/non-finite fp32/i);
    }

    expect(() => encodeNedoWeightsRaw(new Float32Array(10))).toThrow(/expected 113574/i);
    expect(() => encodeNedoWeightsRaw(validRowMajor, { contactScale: 0 })).toThrow(/contactScale/i);
    expect(() => encodeNedoWeightsRaw(validRowMajor, { initialScale: Number.NaN })).toThrow(/initialScale/i);

    const nanWeights = new Float32Array(validRowMajor);
    nanWeights[123] = Number.NaN;
    expect(() => encodeNedoWeightsRaw(nanWeights)).toThrow(/non-finite/i);

    const overflowWeights = new Float32Array(validRowMajor);
    overflowWeights[123] = 70000;
    expect(() => encodeNedoWeightsRaw(overflowWeights, { version: 2 })).toThrow(/overflowed fp16/i);
    // Allowed in FP32 v1
    expect(encodeNedoWeightsRaw(overflowWeights, { version: 1 }).byteLength).toBe(NEDW_V1_BYTES);
  });

  it('honors AbortSignal, handles DecompressionStream unavailability, and verifies loadNedoWeights fetch', async () => {
    const gzBytes = new Uint8Array(readFileSync(SHIPPED_ASSET_PATH));
    const gzBuf = toArrayBuffer(gzBytes);

    const aborted = new AbortController();
    aborted.abort(new Error('cancelled'));
    await expect(gunzipBytes(gzBytes, aborted.signal)).rejects.toThrow(/cancelled/i);
    await expect(parseNedoWeights(gzBuf, aborted.signal)).rejects.toThrow(/cancelled/i);

    // Mocked fetch HTTP 404 failure
    const fetchMock404 = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock404);
    await expect(loadNedoWeights('./missing.nedw.gz')).rejects.toThrow(/HTTP 404/);
    expect(fetchMock404).toHaveBeenCalledWith('./missing.nedw.gz', undefined);

    // Mocked fetch success with default URL and shipped gzip payload
    const fetchMockOk = vi.fn(
      async () =>
        new Response(gzBuf, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    );
    vi.stubGlobal('fetch', fetchMockOk);
    const loaded = await loadNedoWeights();
    expect(fetchMockOk).toHaveBeenCalledWith(NEDO_DEFAULT_ASSET_URL, undefined);
    expect(loaded.version).toBe(2);
    expect(loaded.paramCount).toBe(NEDW_PARAM_COUNT);

    // Missing DecompressionStream error guard for gzip, while raw uncompressed still succeeds
    vi.stubGlobal('DecompressionStream', undefined);
    await expect(gunzipBytes(gzBytes)).rejects.toThrow(/DecompressionStream\("gzip"\)/);

    const rawV1 = encodeNedoWeightsRaw(makeDeterministicWeights(), { version: 1 });
    const parsedUncompressed = await parseNedoWeights(rawV1);
    expect(parsedUncompressed.version).toBe(1);
    expect(parsedUncompressed.isF16).toBe(false);
  });
});
