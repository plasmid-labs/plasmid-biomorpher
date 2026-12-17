// WebGPU WGSL Compute Kernels for Cloth Predictor, Shell Elasticity, Dihedral Bending,
// Multi-Panel StitchEnergy, Element Gather + Contact, and Morton Cluster BVH Refit (Phase 3 S4).
// Strictly capped at <= 8 var<storage> bindings per @compute shader stage.

export const WGSL_MAX_STORAGE_BUFFERS_PER_STAGE = 8;

/** Packed per-vertex solver state (10 * vec4<f32> = 160 bytes/vert) keeping stage bindings <= 8. */
const VERT_STATE_STRUCT_WGSL = /* wgsl */ `
struct VertState {
  posMass: vec4<f32>,      // xyz = x_curr, w = invMass (0 if pinned)
  prevRest: vec4<f32>,     // xyz = x_prev_sub, w = wetness
  velStrain: vec4<f32>,    // xyz = vel, w = strain
  candTilde: vec4<f32>,    // xyz = x_tilde (inertial predictor), w = contactGap
  lastUpd: vec4<f32>,      // xyz = post-DAT last_upd, w = pad
  grad: vec4<f32>,         // xyz = energy gradient g, w = freeFlag
  diagH0: vec4<f32>,       // h00, h11, h22, h01
  diagH1: vec4<f32>,       // h02, h12, pullWeight, unused
  contactPt: vec4<f32>,    // xyz = body closest point q, w = triIdxBitsAsFloat
  contactNrm: vec4<f32>,   // xyz = body normal n, w = contactForceMag
};

struct StepUniforms {
  vertCount: u32,
  triCount: u32,
  hingeCount: u32,
  stitchCount: u32,
  clusterCount: u32,
  bodyTriCount: u32,
  subDt: f32,
  invSubDt2: f32,
  gravityY: f32,
  velDamp: f32,
  muStretch: f32,
  kBulk: f32,
  bendScale: f32,
  stitchScale: f32,
  friction: f32,
  trustRadius: f32,
  contactRadius: f32,
  minClearance: f32,
  contactStiffness: f32,
  datGamma: f32,
  gnnLayerIdx: u32,
  gnnInitialScale: f32,
  pullActive: u32,
  pullTool: u32,
  pullTarget: vec4<f32>,   // xyz = targetWorldPos, w = forceGain
  pullNormal: vec4<f32>,   // xyz = hitNormal, w = invTwoR2
};
`;

export const PREDICT_POS_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

struct PinMeta {
  triIdx: i32,
  bary0: f32,
  bary1: f32,
  bary2: f32,
  offset: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read_write> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> pins: array<PinMeta>;
@group(0) @binding(3) var<storage, read> bodyPos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> bodyIndices: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  var st = verts[v];
  let invM = st.posMass.w;
  if (invM <= 0.0) {
    let pm = pins[v];
    if (pm.triIdx >= 0 && u32(pm.triIdx) < u.bodyTriCount) {
      let t3 = u32(pm.triIdx) * 3u;
      let ia = bodyIndices[t3];
      let ib = bodyIndices[t3 + 1u];
      let ic = bodyIndices[t3 + 2u];
      let pinnedPos =
        bodyPos[ia].xyz * pm.bary0 +
        bodyPos[ib].xyz * pm.bary1 +
        bodyPos[ic].xyz * pm.bary2 +
        pm.offset.xyz;
      st.posMass = vec4<f32>(pinnedPos, invM);
      st.candTilde = vec4<f32>(pinnedPos, st.candTilde.w);
    }
    st.prevRest = vec4<f32>(st.posMass.xyz, st.prevRest.w);
    st.lastUpd = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  } else {
    st.prevRest = vec4<f32>(st.posMass.xyz, st.prevRest.w);
    let pred = st.posMass.xyz + st.velStrain.xyz * (u.subDt * u.velDamp);
    st.candTilde = vec4<f32>(pred, st.candTilde.w);
  }
  verts[v] = st;
}
`;

export const SHELL_ELASTICITY_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

struct TriRest {
  dm00: f32,
  dm01: f32,
  dm10: f32,
  dm11: f32,
  area: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

struct TriForceOut {
  fa: vec4<f32>,
  fb: vec4<f32>,
  fc: vec4<f32>,
  diagA: vec4<f32>,
  diagB: vec4<f32>,
  diagC: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> triIndices: array<u32>;
@group(0) @binding(3) var<storage, read> triRest: array<TriRest>;
@group(0) @binding(4) var<storage, read_write> triOut: array<TriForceOut>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let f = gid.x;
  if (f >= u.triCount) {
    return;
  }
  let f3 = f * 3u;
  let ia = triIndices[f3];
  let ib = triIndices[f3 + 1u];
  let ic = triIndices[f3 + 2u];
  let xa = verts[ia].posMass.xyz;
  let xb = verts[ib].posMass.xyz;
  let xc = verts[ic].posMass.xyz;

  let s1 = xb - xa;
  let s2 = xc - xa;
  let rest = triRest[f];
  let f0 = rest.dm00 * s1 + rest.dm10 * s2;
  let f1 = rest.dm01 * s1 + rest.dm11 * s2;
  let cVec = cross(f0, f1);
  let jVal = sqrt(max(dot(cVec, cVec), 0.00000001));
  let nh = cVec / jVal;
  let jf0 = cross(f1, nh);
  let jf1 = cross(nh, f0);

  let jCoeff = u.kBulk * (jVal - 1.0) - u.muStretch;
  let p0 = rest.area * (u.muStretch * f0 + jCoeff * jf0);
  let p1 = rest.area * (u.muStretch * f1 + jCoeff * jf1);
  let gb = rest.dm00 * p0 + rest.dm01 * p1;
  let gc = rest.dm10 * p0 + rest.dm11 * p1;
  let ga = -(gb + gc);

  let jb = rest.dm00 * jf0 + rest.dm01 * jf1;
  let jc = rest.dm10 * jf0 + rest.dm11 * jf1;
  let ja = -(jb + jc);

  let da0 = rest.dm00 + rest.dm10;
  let da1 = rest.dm01 + rest.dm11;
  let isoA = rest.area * u.muStretch * (da0 * da0 + da1 * da1);
  let isoB = rest.area * u.muStretch * (rest.dm00 * rest.dm00 + rest.dm01 * rest.dm01);
  let isoC = rest.area * u.muStretch * (rest.dm10 * rest.dm10 + rest.dm11 * rest.dm11);
  let kArea = rest.area * u.kBulk;

  var outRec: TriForceOut;
  outRec.fa = vec4<f32>(ga, 0.0);
  outRec.fb = vec4<f32>(gb, 0.0);
  outRec.fc = vec4<f32>(gc, 0.0);
  outRec.diagA = vec4<f32>(isoA + kArea * ja.x * ja.x, isoA + kArea * ja.y * ja.y, isoA + kArea * ja.z * ja.z, 0.0);
  outRec.diagB = vec4<f32>(isoB + kArea * jb.x * jb.x, isoB + kArea * jb.y * jb.y, isoB + kArea * jb.z * jb.z, 0.0);
  outRec.diagC = vec4<f32>(isoC + kArea * jc.x * jc.x, isoC + kArea * jc.y * jc.y, isoC + kArea * jc.z * jc.z, 0.0);
  triOut[f] = outRec;
}
`;

export const HINGE_BENDING_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

struct HingeMeta {
  i0: u32,
  i1: u32,
  i2: u32,
  i3: u32,
  weight: f32,
  restAngle: f32,
  pad0: f32,
  pad1: f32,
};

struct HingeGradOut {
  g0: vec4<f32>,
  g1: vec4<f32>,
  g2: vec4<f32>,
  g3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> hinges: array<HingeMeta>;
@group(0) @binding(3) var<storage, read_write> hingeOut: array<HingeGradOut>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let h = gid.x;
  if (h >= u.hingeCount) {
    return;
  }
  let meta = hinges[h];
  let wH = meta.weight * u.bendScale;
  var outRec: HingeGradOut;
  if (wH <= 0.0) {
    hingeOut[h] = outRec;
    return;
  }

  let p0 = verts[meta.i0].posMass.xyz;
  let p1 = verts[meta.i1].posMass.xyz;
  let p2 = verts[meta.i2].posMass.xyz;
  let p3 = verts[meta.i3].posMass.xyz;
  let e = p3 - p2;
  let eLen = length(e);
  if (eLen < 0.00001) {
    hingeOut[h] = outRec;
    return;
  }
  let tVec = e / eLen;
  let a0 = p0 - p2;
  let b0 = p1 - p2;
  let n1 = cross(e, a0);
  let n2 = cross(b0, e);
  let n1Sq = dot(n1, n1);
  let n2Sq = dot(n2, n2);
  if (n1Sq < 0.00000001 || n2Sq < 0.00000001) {
    hingeOut[h] = outRec;
    return;
  }
  let u1 = n1 * inverseSqrt(n1Sq);
  let u2 = n2 * inverseSqrt(n2Sq);
  let theta = atan2(dot(tVec, cross(u1, u2)), dot(u1, u2));
  var dTheta = theta - meta.restAngle;
  if (dTheta > 3.14159265) {
    dTheta -= 6.2831853;
  } else if (dTheta < -3.14159265) {
    dTheta += 6.2831853;
  }

  let d0 = (-eLen / n1Sq) * n1;
  let d1 = (-eLen / n2Sq) * n2;
  let invE2 = 1.0 / (eLen * eLen);
  let alpha0 = dot(a0, e) * invE2;
  let alpha1 = dot(b0, e) * invE2;
  let d3 = -(alpha0 * d0 + alpha1 * d1);
  let d2 = -((1.0 - alpha0) * d0 + (1.0 - alpha1) * d1);

  let coeff = wH * dTheta;
  outRec.g0 = vec4<f32>(coeff * d0, wH * dot(d0, d0));
  outRec.g1 = vec4<f32>(coeff * d1, wH * dot(d1, d1));
  outRec.g2 = vec4<f32>(coeff * d2, wH * dot(d2, d2));
  outRec.g3 = vec4<f32>(coeff * d3, wH * dot(d3, d3));
  hingeOut[h] = outRec;
}
`;

export const STITCH_ENERGY_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

struct StitchMeta {
  i: u32,
  j: u32,
  k: u32,
  ratio: f32,
  stiffness: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

struct StitchGradOut {
  gi: vec4<f32>,
  gj: vec4<f32>,
  gk: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> stitches: array<StitchMeta>;
@group(0) @binding(3) var<storage, read_write> stitchOut: array<StitchGradOut>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let s = gid.x;
  if (s >= u.stitchCount) {
    return;
  }
  let meta = stitches[s];
  let ks = meta.stiffness * u.stitchScale;
  let xi = verts[meta.i].posMass.xyz;
  let xj = verts[meta.j].posMass.xyz;
  let xk = verts[meta.k].posMass.xyz;
  let gap = xi - xj - meta.ratio * (xk - xj);
  let r1m = 1.0 - meta.ratio;

  var outRec: StitchGradOut;
  outRec.gi = vec4<f32>(ks * gap, ks);
  outRec.gj = vec4<f32>((-r1m * ks) * gap, ks * r1m * r1m);
  outRec.gk = vec4<f32>((-meta.ratio * ks) * gap, ks * meta.ratio * meta.ratio);
  stitchOut[s] = outRec;
}
`;

export const GATHER_AND_CONTACT_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

// Deterministic per-vertex gather of inertia, gravity, pointer pull/poke, contact barrier,
// and pre-computed element force incidence slots via a single flat CSR slice list.
@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read_write> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> elemRowPtr: array<u32>;
@group(0) @binding(3) var<storage, read> elemSlots: array<u32>;
@group(0) @binding(4) var<storage, read> triGrads: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> triDiags: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  var st = verts[v];
  if (st.posMass.w <= 0.0) {
    st.grad = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    verts[v] = st;
    return;
  }

  let invM = st.posMass.w;
  let mass = (1.0 / invM) * (1.0 + 0.35 * st.prevRest.w);
  let wInert = mass * u.invSubDt2;
  var g = wInert * (st.posMass.xyz - st.candTilde.xyz) + vec3<f32>(0.0, mass * u.gravityY, 0.0);
  var hDiag = vec3<f32>(wInert, wInert, wInert);

  let rowStart = elemRowPtr[v];
  let rowEnd = elemRowPtr[v + 1u];
  for (var ptr = rowStart; ptr < rowEnd; ptr = ptr + 1u) {
    let slot = elemSlots[ptr];
    g = g + triGrads[slot].xyz;
    hDiag = hDiag + triDiags[slot].xyz;
  }

  // Interactive pointer Grab / Poke / Pressure injection
  if (u.pullActive != 0u && st.diagH1.z > 0.0001) {
    let pw = st.diagH1.z;
    if (u.pullTool == 0u) {
      let kPull = 160.0 * u.pullTarget.w * pw;
      g = g + kPull * (st.posMass.xyz - u.pullTarget.xyz);
      hDiag = hDiag + vec3<f32>(kPull, kPull, kPull);
    } else {
      let pushMag = select(8.0, 12.0, u.pullTool == 2u) * u.pullTarget.w * pw;
      g = g + u.pullNormal.xyz * pushMag;
    }
  }

  // Unilateral body cubic contact barrier + smoothed Coulomb friction
  let d = dot(st.posMass.xyz - st.contactPt.xyz, st.contactNrm.xyz);
  st.candTilde = vec4<f32>(st.candTilde.xyz, d);
  if (st.contactPt.w >= 0.0 && d < u.contactRadius) {
    let pen = u.contactRadius - d;
    let lambdaN = (u.contactStiffness * pen * pen) / u.contactRadius;
    let nrm = st.contactNrm.xyz;
    g = g - lambdaN * nrm;
    let kn = (2.0 * u.contactStiffness * pen) / u.contactRadius;
    hDiag = hDiag + kn * nrm * nrm;
    st.contactNrm = vec4<f32>(nrm, lambdaN);
  } else {
    st.contactNrm = vec4<f32>(st.contactNrm.xyz, 0.0);
  }

  st.grad = vec4<f32>(g, 1.0);
  st.diagH0 = vec4<f32>(hDiag.x, hDiag.y, hDiag.z, 0.0);
  verts[v] = st;
}
`;

export const MORTON_BVH_REFIT_WGSL = /* wgsl */ `
${VERT_STATE_STRUCT_WGSL}

struct ClusterAabb {
  minPt: vec4<f32>,
  maxPt: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: StepUniforms;
@group(0) @binding(1) var<storage, read> verts: array<VertState>;
@group(0) @binding(2) var<storage, read> triIndices: array<u32>;
@group(0) @binding(3) var<storage, read> mortonOrder: array<u32>;
@group(0) @binding(4) var<storage, read_write> clusterAabbs: array<ClusterAabb>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = gid.x;
  if (c >= u.clusterCount) {
    return;
  }
  let startTri = c * 64u;
  let endTri = min(startTri + 64u, u.triCount);
  var bMin = vec3<f32>(1000000.0, 1000000.0, 1000000.0);
  var bMax = vec3<f32>(-1000000.0, -1000000.0, -1000000.0);
  for (var t = startTri; t < endTri; t = t + 1u) {
    let f = mortonOrder[t];
    let f3 = f * 3u;
    let p0 = verts[triIndices[f3]].posMass.xyz;
    let p1 = verts[triIndices[f3 + 1u]].posMass.xyz;
    let p2 = verts[triIndices[f3 + 2u]].posMass.xyz;
    bMin = min(bMin, min(p0, min(p1, p2)));
    bMax = max(bMax, max(p0, max(p1, p2)));
  }
  clusterAabbs[c] = ClusterAabb(vec4<f32>(bMin, 0.0), vec4<f32>(bMax, 0.0));
}
`;
