// WebGPU WGSL Kernels for NeDO 113,574-Parameter LearnedOptimizer GNN (Phase 3 Slice S4).
// Matches NEDO_PARAM_OFFSETS in src/cloth/nedoWeights.ts across 3 compute stages with <= 6
// storage bindings per stage, supporting both optional `shader-f16` and default FP32 fallback.
import { NEDO_PARAM_OFFSETS } from '../../nedoWeights';

export interface NedoGnnWgslProgram {
  readonly enableF16: boolean;
  readonly precondAndEmbedWgsl: string;
  readonly graphBlockWgsl: string;
  readonly readoutWgsl: string;
}

const OFF = NEDO_PARAM_OFFSETS;

export function buildNedoGnnWgsl(options: { enableF16: boolean }): NedoGnnWgslProgram {
  const enableF16 = options.enableF16;
  const f16Header = enableF16 ? 'enable f16;\n' : '';
  const weightElemType = enableF16 ? 'f16' : 'f32';
  const loadWeight = enableF16 ? 'f32(weights[idx])' : 'weights[idx]';

  const sharedUniforms = /* wgsl */ `
struct GnnUniforms {
  vertCount: u32,
  blockIdx: u32,
  trustRadius: f32,
  initialScale: f32,
  invSubDt: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

fn symLogCompress(v: vec3<f32>) -> vec3<f32> {
  return sign(v) * log(vec3<f32>(1.0, 1.0, 1.0) + abs(v));
}

fn silu(x: f32) -> f32 {
  return x / (1.0 + exp(-clamp(x, -16.0, 16.0)));
}
`;

  // Stage 1: Diagonal preconditioned 9D input [P^-1 g, g, last_upd / dt] -> embed_mlp (9 -> 96 -> 96)
  // Storage bindings: 1 (verts), 2 (weights), 3 (hiddenA) = 3 storage buffers (<= 8)
  const precondAndEmbedWgsl = /* wgsl */ `${f16Header}
${sharedUniforms}
struct VertStateSlim {
  posMass: vec4<f32>,
  prevRest: vec4<f32>,
  velStrain: vec4<f32>,
  candTilde: vec4<f32>,
  lastUpd: vec4<f32>,
  grad: vec4<f32>,
  diagH0: vec4<f32>,
  diagH1: vec4<f32>,
  contactPt: vec4<f32>,
  contactNrm: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: GnnUniforms;
@group(0) @binding(1) var<storage, read> verts: array<VertStateSlim>;
@group(0) @binding(2) var<storage, read> weights: array<${weightElemType}>;
@group(0) @binding(3) var<storage, read_write> hiddenOut: array<f32>;

fn readW(idx: u32) -> f32 {
  return ${loadWeight};
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  let st = verts[v];
  let g = st.grad.xyz;
  let invP = vec3<f32>(
    1.0 / max(abs(st.diagH0.x), 0.001),
    1.0 / max(abs(st.diagH0.y), 0.001),
    1.0 / max(abs(st.diagH0.z), 0.001),
  );
  let pInvG = symLogCompress(invP * g);
  let rawG = symLogCompress(g);
  let stepHist = symLogCompress(st.lastUpd.xyz * u.invSubDt);

  var x9: array<f32, 9>;
  x9[0] = pInvG.x; x9[1] = pInvG.y; x9[2] = pInvG.z;
  x9[3] = rawG.x;  x9[4] = rawG.y;  x9[5] = rawG.z;
  x9[6] = stepHist.x; x9[7] = stepHist.y; x9[8] = stepHist.z;

  var hMid: array<f32, 96>;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var acc = readW(${OFF.inputEnc0B}u + o);
    let rowBase = ${OFF.inputEnc0W}u + o * 9u;
    for (var i = 0u; i < 9u; i = i + 1u) {
      acc = acc + readW(rowBase + i) * x9[i];
    }
    hMid[o] = silu(acc);
  }

  let outBase = v * 96u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var acc = readW(${OFF.inputEnc2B}u + o);
    let rowBase = ${OFF.inputEnc2W}u + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      acc = acc + readW(rowBase + i) * hMid[i];
    }
    hiddenOut[outBase + o] = acc;
  }
}
`;

  // Stage 2: Recurrent GNN + FFN block (norm1 -> 1-ring CSR aggregate -> proj -> res -> norm2 -> 96->384->96 -> res)
  // Storage bindings: 1 (hiddenIn), 2 (hiddenOut), 3 (weights), 4 (rowPtr), 5 (neighbors) = 5 storage buffers (<= 8)
  const graphBlockWgsl = /* wgsl */ `${f16Header}
${sharedUniforms}
@group(0) @binding(0) var<uniform> u: GnnUniforms;
@group(0) @binding(1) var<storage, read> hiddenIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> hiddenOut: array<f32>;
@group(0) @binding(3) var<storage, read> weights: array<${weightElemType}>;
@group(0) @binding(4) var<storage, read> rowPtr: array<u32>;
@group(0) @binding(5) var<storage, read> neighbors: array<u32>;

fn readW(idx: u32) -> f32 {
  return ${loadWeight};
}

fn layerNorm1(inOff: u32, outArr: ptr<function, array<f32, 96>>) {
  var mean = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    mean = mean + hiddenIn[inOff + c];
  }
  mean = mean * (1.0 / 96.0);
  var sq = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    let d = hiddenIn[inOff + c] - mean;
    sq = sq + d * d;
  }
  let invStd = inverseSqrt(sq * (1.0 / 96.0) + 0.00001);
  for (var c = 0u; c < 96u; c = c + 1u) {
    let xHat = (hiddenIn[inOff + c] - mean) * invStd;
    (*outArr)[c] = xHat * readW(${OFF.norm1W}u + c) + readW(${OFF.norm1B}u + c);
  }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  let base = v * 96u;
  let start = rowPtr[v];
  let end = rowPtr[v + 1u];
  let deg = max(1u, end - start);

  var agg: array<f32, 96>;
  var nbrBuf: array<f32, 96>;
  for (var c = 0u; c < 96u; c = c + 1u) {
    agg[c] = 0.0;
  }
  for (var ptr = start; ptr < end; ptr = ptr + 1u) {
    let nb = neighbors[ptr];
    layerNorm1(nb * 96u, &nbrBuf);
    for (var c = 0u; c < 96u; c = c + 1u) {
      agg[c] = agg[c] + nbrBuf[c];
    }
  }
  let invDeg = 1.0 / f32(deg);
  for (var c = 0u; c < 96u; c = c + 1u) {
    agg[c] = agg[c] * invDeg;
  }

  var h1: array<f32, 96>;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var acc = readW(${OFF.projB}u + o);
    let rowBase = ${OFF.projW}u + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      acc = acc + readW(rowBase + i) * agg[i];
    }
    h1[o] = hiddenIn[base + o] + acc;
  }

  var mean2 = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    mean2 = mean2 + h1[c];
  }
  mean2 = mean2 * (1.0 / 96.0);
  var sq2 = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    let d = h1[c] - mean2;
    sq2 = sq2 + d * d;
  }
  let invStd2 = inverseSqrt(sq2 * (1.0 / 96.0) + 0.00001);
  var n2: array<f32, 96>;
  for (var c = 0u; c < 96u; c = c + 1u) {
    n2[c] = ((h1[c] - mean2) * invStd2) * readW(${OFF.norm2W}u + c) + readW(${OFF.norm2B}u + c);
  }

  var ffnMid: array<f32, 384>;
  for (var m = 0u; m < 384u; m = m + 1u) {
    var acc = readW(${OFF.mlp0B}u + m);
    let rowBase = ${OFF.mlp0W}u + m * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      acc = acc + readW(rowBase + i) * n2[i];
    }
    ffnMid[m] = silu(acc);
  }

  for (var o = 0u; o < 96u; o = o + 1u) {
    var acc = readW(${OFF.mlp2B}u + o);
    let rowBase = ${OFF.mlp2W}u + o * 384u;
    for (var m = 0u; m < 384u; m = m + 1u) {
      acc = acc + readW(rowBase + m) * ffnMid[m];
    }
    hiddenOut[base + o] = h1[o] + acc;
  }
}
`;

  // Stage 3: output_norm + dual heads (dir0/dir2 & scale0/scale2) -> rawDeltaOut (vec4<f32>)
  // Storage bindings: 1 (hiddenIn), 2 (weights), 3 (rawDeltaOut) = 3 storage buffers (<= 8)
  const readoutWgsl = /* wgsl */ `${f16Header}
${sharedUniforms}
@group(0) @binding(0) var<uniform> u: GnnUniforms;
@group(0) @binding(1) var<storage, read> hiddenIn: array<f32>;
@group(0) @binding(2) var<storage, read> weights: array<${weightElemType}>;
@group(0) @binding(3) var<storage, read_write> rawDeltaOut: array<vec4<f32>>;

fn readW(idx: u32) -> f32 {
  return ${loadWeight};
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  let base = v * 96u;
  var mean = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    mean = mean + hiddenIn[base + c];
  }
  mean = mean * (1.0 / 96.0);
  var sq = 0.0;
  for (var c = 0u; c < 96u; c = c + 1u) {
    let d = hiddenIn[base + c] - mean;
    sq = sq + d * d;
  }
  let invStd = inverseSqrt(sq * (1.0 / 96.0) + 0.00001);
  var oNorm: array<f32, 96>;
  for (var c = 0u; c < 96u; c = c + 1u) {
    oNorm[c] = ((hiddenIn[base + c] - mean) * invStd) * readW(${OFF.outNormW}u + c) + readW(${OFF.outNormB}u + c);
  }

  var dirMid: array<f32, 96>;
  var scMid: array<f32, 96>;
  for (var i = 0u; i < 96u; i = i + 1u) {
    var dAcc = readW(${OFF.dir0B}u + i);
    var sAcc = readW(${OFF.scale0B}u + i);
    let dRow = ${OFF.dir0W}u + i * 96u;
    let sRow = ${OFF.scale0W}u + i * 96u;
    for (var j = 0u; j < 96u; j = j + 1u) {
      let val = oNorm[j];
      dAcc = dAcc + readW(dRow + j) * val;
      sAcc = sAcc + readW(sRow + j) * val;
    }
    dirMid[i] = silu(dAcc);
    scMid[i] = silu(sAcc);
  }

  var dirOut = vec3<f32>(0.0, 0.0, 0.0);
  var scOut = vec3<f32>(0.0, 0.0, 0.0);
  for (var k = 0u; k < 3u; k = k + 1u) {
    var dSum = readW(${OFF.dir2B}u + k);
    var sSum = readW(${OFF.scale2B}u + k);
    let rowBase = k * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      dSum = dSum + readW(${OFF.dir2W}u + rowBase + i) * dirMid[i];
      sSum = sSum + readW(${OFF.scale2W}u + rowBase + i) * scMid[i];
    }
    if (k == 0u) {
      dirOut.x = dSum;
      scOut.x = log(1.0 + exp(clamp(sSum, -8.0, 8.0)));
    } else if (k == 1u) {
      dirOut.y = dSum;
      scOut.y = log(1.0 + exp(clamp(sSum, -8.0, 8.0)));
    } else {
      dirOut.z = dSum;
      scOut.z = log(1.0 + exp(clamp(sSum, -8.0, 8.0)));
    }
  }

  var dx = dirOut * scOut * u.initialScale;
  let len = length(dx);
  if (len > u.trustRadius) {
    dx = dx * (u.trustRadius / len);
  }
  rawDeltaOut[v] = vec4<f32>(dx, 0.0);
}
`;

  return {
    enableF16,
    precondAndEmbedWgsl,
    graphBlockWgsl,
    readoutWgsl,
  };
}
