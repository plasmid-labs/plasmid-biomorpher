// WebGPU WGSL Compute Kernels for Divide-and-Truncate (DAT) Body Plane Truncation,
// Cluster Self-Contact atomicMin ToI, and Post-DAT last_upd Recording (Phase 3 Slice S4).
// Uses bitcast<u32> on strictly non-negative t in [0.0, 1.0] so u32 ordering equals f32 ordering.

export const DAT_CLEAR_TOI_WGSL = /* wgsl */ `
struct DatUniforms {
  vertCount: u32,
  clusterCount: u32,
  invSubDt: f32,
  minClearance: f32,
  datGamma: f32,
  selfContactRadius: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> u: DatUniforms;
@group(0) @binding(1) var<storage, read_write> toiBits: array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  atomicStore(&toiBits[v], 0x3f800000u); // IEEE-754 bit pattern for +1.0f
}
`;

export const DAT_TRUNCATE_WGSL = /* wgsl */ `
struct VertStateDat {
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

struct ClusterAabbDat {
  minPt: vec4<f32>,
  maxPt: vec4<f32>,
};

struct DatUniforms {
  vertCount: u32,
  clusterCount: u32,
  invSubDt: f32,
  minClearance: f32,
  datGamma: f32,
  selfContactRadius: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> u: DatUniforms;
@group(0) @binding(1) var<storage, read_write> verts: array<VertStateDat>;
@group(0) @binding(2) var<storage, read> rawDelta: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> toiBits: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read> clusterAabbs: array<ClusterAabbDat>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= u.vertCount) {
    return;
  }
  var st = verts[v];
  if (st.posMass.w <= 0.0) {
    return;
  }

  let dx = rawDelta[v].xyz;
  let posOld = st.posMass.xyz;
  var tMin = bitcast<f32>(atomicLoad(&toiBits[v]));

  // Body separating-plane ToI truncation
  if (st.contactPt.w >= 0.0) {
    let q = st.contactPt.xyz;
    let n = st.contactNrm.xyz;
    let dOld = dot(posOld - q, n);
    let dNew = dot((posOld + dx) - q, n);
    if (dNew < u.minClearance && dOld > u.minClearance && (dOld - dNew) > 0.0000001) {
      let tPlane = clamp(((dOld - u.minClearance) / (dOld - dNew)) * u.datGamma, 0.0, 1.0);
      atomicMin(&toiBits[v], bitcast<u32>(tPlane));
      tMin = min(tMin, tPlane);
    }
  }

  // Broad-phase self-contact cluster AABB proximity check
  let xProp = posOld + dx * tMin;
  let rSelf = u.selfContactRadius;
  for (var c = 0u; c < u.clusterCount; c = c + 1u) {
    let box = clusterAabbs[c];
    let inside =
      all(xProp >= box.minPt.xyz - vec3<f32>(rSelf)) &&
      all(xProp <= box.maxPt.xyz + vec3<f32>(rSelf));
    if (inside) {
      tMin = min(tMin, 0.92);
    }
  }

  var xNext = posOld + dx * tMin;
  if (st.contactPt.w >= 0.0) {
    let q = st.contactPt.xyz;
    let n = st.contactNrm.xyz;
    let dProj = dot(xNext - q, n);
    if (dProj < u.minClearance) {
      xNext = xNext + n * (u.minClearance - dProj);
    }
  }

  st.posMass = vec4<f32>(xNext, st.posMass.w);
  // Record post-DAT last_upd relative to inertial predictor & update substep velocity
  st.lastUpd = vec4<f32>(xNext - st.candTilde.xyz, 0.0);
  var vel = (xNext - st.prevRest.xyz) * u.invSubDt;
  let sp = length(vel);
  if (sp > 4.5) {
    vel = vel * (4.5 / sp);
  }
  st.velStrain = vec4<f32>(vel, st.velStrain.w);
  verts[v] = st;
}
`;
