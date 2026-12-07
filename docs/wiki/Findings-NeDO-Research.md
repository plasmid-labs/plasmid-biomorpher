# Findings: NeDO Deep Research & Phase 3 Architecture

**Summary.** Before integrating cloth simulation into BioMorph 3D, we conducted a deep technical analysis of **Neural Deformable Optimizer (NeDO)** (`Zhou, Zhou, Cao, Macklin, & Chen, Dec 2026`, `zhoujingyu.com/nedo/`, `github.com/zhojyu/nedo`, `Apache-2.0`) across its paper, Python/Warp repository, `checkpoints/2026-12-05.pt` weights, and the live WebGPU browser demo bundles (`solver.BYezQ_kR.js` + `SimulationExamples`), together with an empirical V8 JavaScript CPU benchmark. This page records **what NeDO is**, the low-level binary/shader findings required by Phase 3 (`v3.8`) implementation slices `S0`–`S9`, and **how BioMorph 3D applies NeDO** alongside [Cloth & NeDO simulation](Theory-Cloth-Simulation.md) and [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md).

---

## 1. What NeDO Is & Why It Matters for BioMorph 3D

Cloth simulators advance over time step $\Delta t$ by minimizing the implicit Euler incremental potential $E(\mathbf{X}; \mathbf{X}_t, \mathbf{V}_t)$. Earlier learned simulators (HOOD `5.15M` params, ContourCraft `8.52M`, SENC `5.78M`, ClothTransformer `140.9M`) predict next-frame displacements in **one shot**, which cannot be iterated to convergence, breaks under timestep changes, and causes contact locking or thousands of triangle interpenetrations under rapid motion.

**NeDO** takes the opposite approach:

1. **Learned iterative optimizer (`113,574` params):** Rather than predicting a full frame, NeDO is a compact graph neural network (trained unsupervised for `500,000` steps in `98` minutes on one RTX 4090 using $E(\mathbf{X}^{(k+1)})$ itself as the loss across `15` single-layer garments and `56` motion clips) that predicts **one optimization step** $\Delta\mathbf{X}^{(k)}$ per inner iteration from instantaneous energy gradients and a short optimization history.
2. **Zero-retraining generalization via gradients:** Because the network ingests *only* normalized gradients and previous updates—never absolute positions, vertex counts, or material parameters—unseen energies (`StitchEnergy`, pointer pull springs, volumetric Stable Neo-Hookean `TetEnergy`, and BioMorph soft-tissue reaction forces) apply automatically through $\nabla E$ with zero retraining.
3. **Interleaved penetration-free DAT filtering:** After **every** neural iteration, NVIDIA Newton's **Divide-and-Truncate (DAT)** projects $\mathbf{X}^{(k)} + \Delta\mathbf{X}^{(k)} \to \mathbf{X}^{(k+1)}$ onto certified separating planes and a trust-region sphere, and **overwrites `history.last_update` with the actual truncated step** $(\mathbf{X}^{(k+1)} - \mathbf{X}^{(k)})$ so the next iteration slides smoothly along contact surfaces instead of locking.

| Benchmark Scene (`1/300 s`) | Method | Params (M) | Iters | $I_{\text{self}}$ | $I_{\text{layer}}$ | $I_{\text{body}}$ | Effective FPS |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Two layers** (`45.4K` tris) | ContourCraft (`1/300 s`) | `8.52` | – | `1343.35` | `1.18` | `7.51` | `0.25` |
| **Two layers** (`45.4K` tris) | SENC (`1/300 s`) | `5.78` | – | `4284.11` | `75.69` | `187.84` | `1.59` |
| **Two layers** (`45.4K` tris) | VBD | – | `5` / `20` | `0` / `0` | `0` / `0` | `294.18` / `2.28` | `12.12` / `4.67` |
| **Two layers** (`45.4K` tris) | GIPC | – | – | `0` | `0` | `0` | `0.28` |
| **Two layers** (`45.4K` tris) | **NeDO** | **`0.11`** | **`5` / `20`** | **`0` / `0`** | **`0` / `0`** | **`0` / `0`** | **`64.98` / `28.40`** |
| **Breaking** (`27.4K` tris) | VBD | – | `5` / `20` | `NaN` | `NaN` | `NaN` | Failed (`NaN`) |
| **Breaking** (`27.4K` tris) | **NeDO** | **`0.11`** | **`5` / `20`** | `NaN` / **`0`** | `NaN` / **`0`** | `NaN` / **`0`** | Failed / **`21.55`** |

**Documented limits in the NeDO paper:** (1) On violent floorwork (`Breaking`), `5` iterations/step can lock and diverge, whereas `20` iterations/step finishes intersection-free; (2) collision broad-phase detection and DAT truncation dominate runtime rather than the `113,574`-parameter GNN.

---

## 2. Byte-Exact `NEDW` Binary Weight Specification & Interleaving

Inspecting the browser WebGPU demo assets (`weights_9d_f16.nedo` and `weights_9d.nedo`) alongside `nedo/nn/network.py` yielded the exact binary layout consumed by Phase 3 (`S0` and `S4`).

### 2.1 Binary Header (`20` bytes little-endian, optional outer gzip `0x1f 0x8b`)

| Offset | Type | Field | Expected Value |
| :---: | :--- | :--- | :--- |
| `0` | `4s` (`char[4]`) | `magic` | `'NEDW'` |
| `4` | `u32` | `version` | `1` = FP32 (`454,316` B raw, `422,606` B `.gz`), `2` = FP16 (`227,168` B raw, `210,327` B `.gz`) |
| `8` | `u32` | `paramCount` | `113574` (`20 + paramCount * (isF16 ? 2 : 4)` total bytes) |
| `12` | `f32` | `contactScale` | `1.0` |
| `16` | `f32` | `initialScale` | `1e-4` (`9.999999747378752e-05`) |

Exact SHA-256 digests are tracked in [`docs/PROVENANCE.md`](../PROVENANCE.md#planned-phase-3-v38-nedo-solver--weight-provenance).

### 2.2 Parameter Offset Table (`113,574` Parameters across `24` Tensors)

| Parameter Slice | Start Offset | Shape (`out × in` or `len`) | Count |
| :--- | :---: | :---: | :---: |
| `inputEnc0W` / `inputEnc0B` | `0` / `864` | `96×9` / `96` | `864` / `96` |
| `inputEnc2W` / `inputEnc2B` | `960` / `10176` | `96×96` / `96` | `9,216` / `96` |
| `norm1W` / `norm1B` | `10272` / `10368` | `96` / `96` | `96` / `96` |
| `projW` / `projB` | `10464` / `19680` | `96×96` / `96` | `9,216` / `96` |
| `norm2W` / `norm2B` | `19776` / `19872` | `96` / `96` | `96` / `96` |
| `mlp0W` / `mlp0B` | `19968` / `56832` | `384×96` / `384` | `36,864` / `384` |
| `mlp2W` / `mlp2B` | `57216` / `94080` | `96×384` / `96` | `36,864` / `96` |
| `outNormW` / `outNormB` | `94176` / `94272` | `96` / `96` | `96` / `96` |
| `dir0W` / `dir0B` | `94368` / `103584` | `96×96` / `96` | `9,216` / `96` |
| `dir2W` / `dir2B` | `103680` / `103968` | `3×96` / `3` | `288` / `3` |
| `scale0W` / `scale0B` | `103971` / `113187` | `96×96` / `96` | `9,216` / `96` |
| `scale2W` / `scale2B` | `113283` / `113571` | `3×96` / `3` | `288` / `3` |

### 2.3 GPU Weight Interleaving & Fused Optimization Tricks
- **WebGPU `vec2<NetFloat>` 16-channel interleaving:** At load time, the five dense matrices `inputEnc2W` (`96×96`), `projW` (`96×96`), `mlp0W` (`384×96`), `mlp2W` (`96×384`), and `dir0W` (`96×96`) are repacked in groups of `32` output channels: for each `o` in `0, 32, 64, ...`, `inCol` in `0..inCols - 1`, and `s` in `0..15`, store `W[(o + s) * inCols + inCol]` paired with `W[(o + s + 16) * inCols + inCol]`. This lets each 16-lane workgroup compute 32 output channels via coalesced `vec2` loads.
- **Triton `FusedOptimizer` (`nedo/nn/fused.py`):** Folds upstream `LayerNorm` $(\gamma, \beta)$ affine scale/bias directly into downstream linear weights/biases (`_pack_weight`, `_pack_bias`) and accumulates the global mean pool using fixed-point `int64` `atomic_add` scaled by `2^32` for bit-deterministic reduction order.

---

## 3. Browser WebGPU Compute Pipeline (`27` WGSL Kernels)

Extracting and formatting the browser WebGPU bundles from `zhoujingyu.com/nedo/` showed how NeDO runs real-time (`60+` FPS) on commodity GPUs while exposing critical WebGPU constraints:

| Phase | WGSL `@compute` Kernels | Key Techniques & Limits |
| :--- | :--- | :--- |
| **1. Step Prep, Morton BVH & Predictor** | `prepare_step`, `refit_snapshot`, `query_vt`, `query_ee`, `update_pair_dispatch`, `dat_init`, `dat_init_predictor`, `dat_apply_incremental`, `dat_apply_predictor`, `end_predictor_cycle` | Replaces spatial hashing with a 3-level **10-bit Morton cluster BVH** (`64` prims/cluster, `8` leaves × `8` prims, `2,336` B/cluster). `query_vt`/`ee` use `8` lanes/prim and indirect dispatch (`<= 32,768` wgs). Runs up to `8` adaptive gravity predictor cycles, clearing `indirect` workgroups to `0` once `refreshFlag == 0`. |
| **2. Gradient Assembly** | `shell_elasticity` or `tet_elasticity`, `self_contact_vt`, `self_contact_ee`, `gather_gradients`, `vertex_energy_add` | `self_contact_*` avoids float atomics via lock-free per-vertex `atomicExchange` singly-linked lists (`262,144` entries = `4` MB pool). `vertex_energy_add` injects inertia, gravity, body contact/friction, Gaussian pointer pull springs, and workgroup peak-scaled `gradRms` partial sums. |
| **3. GNN & Interleaved DAT** | `rms_finalize`, `nn_encode_norm1`, `nn_csr_mean`, `nn_block_and_heads`, `nn_scale_head`, `nn_propose_dat_init`, `dat_truncate_vt`, `dat_truncate_ee`, `dat_commit_iteration` | Respects the **WebGPU default `<= 8` storage buffers per shader stage** limit (`nn_encode_norm1` uses `7`, `nn_block_and_heads` uses `6`). Uses `NetFloat = f16` when `shader-f16` is present (`f32` otherwise), shared-memory `4×96` tiled `96->384->96` GELU MLP, and IEEE-754 positive-float `u32` `atomicMin` on DAT `fractions`. |
| **4. Finish & Normals** | `finish_step`, `damp_velocity`, `measure_step`, `compute_face_normals`, `gather_vertex_normals` | Computes `(cand - pos) / dt` with mild reversal damping, 1-ring relative velocity mixing (`relDamping`) + quadratic micro-settling sleep, and area-weighted smooth normals. `112`-byte `scalars` read back every `250 ms`. |

---

## 4. Upstream `JointBody` & Stitched Seam Topology (`nedo_repo`)

Two findings in the Python/Warp codebase directly shaped BioMorph 3D's Phase 3 design:

1. **How `JointBody` (`nedo/solver/joint_body.py`, `nedo/collision/joint.py`) actually works:** Contrary to a naive assumption that `JointBody` runs neural elasticity on the character body, `BodyDAT` **concatenates** cloth (`nv`) + body (`nb`) indices and runs DAT jointly on `(cloth + update, body_target)`, while keeping the network purely on cloth DOFs. Oversized collider triangles (`extent > max(4 * max_cloth_extent, 0.08)`) are excluded from the fine hash grid and routed through `query_bipartite`. Contact forces use asymmetric `cross_contact` (body-vertex/cloth-face VT and cloth-edge/body-edge EE) alongside `BodyContactQuery` planes (`prev_faces` hint tracking) evaluated at the *intermediate* DAT-truncated body pose.
2. **Stitched seam collision exclusion (`nedo/collision/topology.py`):** In `stitch_contact_filter_keys`, stitch rows `(i, j, k)` with endpoint ratios `r == 0` or `r == 1` are welded via `connected_component_labels`, while T-junction stitches (`0 < r < 1`) are inserted into the vertex-incidence sets of edges and faces prior to computing `filter_rings = 2` sparse `vt` and `ee` exclusion keys. Without this, stitched multi-panel seams fight self-contact forces.

---

## 5. Empirical V8 CPU Benchmark & Why BioMorph Uses a Hybrid Architecture

To decide whether NeDO's `113,574`-parameter GNN could run purely on the CPU alongside Three.js `r128`, we benchmarked the exact GNN forward pass (`102,528` MACs/vertex/iteration, L1-tiled `96->384->96` per-vertex GELU MLP, `7`-neighbor CSR mean) in Node.js v22 V8 (`Float32Array`, `5` iterations/step):

| Mesh Size (`N` vertices) | Measured CPU JS (`5` iters/step) | Per-Iteration Time | vs. `16.6 ms` (`60` FPS) Budget |
| :---: | :---: | :---: | :---: |
| `400` | **`602.25 ms/step`** | `120.45 ms/iter` | ~36× over budget |
| `800` | **`1,487.47 ms/step`** | `297.49 ms/iter` | ~90× over budget |
| WebGPU (`3,000` verts) | **`~1–3 ms/step`** | `~0.2–0.5 ms/iter` | Real-time (`60–120+` FPS) |

Meanwhile, a pure WebGL2 GPGPU port of NeDO's full loop is blocked by missing compute shaders, workgroup shared memory reductions, `u32` `atomicMin`, `atomicExchange` linked lists, and indirect dispatch—while rewriting BioMorph's skin renderer off Three.js `r128` immediately would break the verified Phase 2 parity baseline.

### How BioMorph 3D Applies NeDO in Phase 3 (`v3.8`)

| BioMorph Phase 3 Component | Design Choice Grounded in NeDO Research |
| :--- | :--- |
| **Dual Compute Backend** | Keep [`skinShader.ts`](../../src/rendering/skinShader.ts) (`three@0.128.0` WebGL) untouched; run authentic WGSL NeDO (`NedoGpuSolver`) on WebGPU-capable devices with double-buffered async `mapAsync` staging readback, and fall back seamlessly to a pure TypeScript `VbdDatCpuSolver` (`500–900` verts, `< 2.5 ms/frame`) on WebGL-only browsers and SwiftShader CI. |
| **Clean-Room Procedural Garments** | Generate symmetric multi-panel garments (`bralette`, `camisole`, `drape-sheet`, `waistband`, `compression-sleeve`, `wrap-skirt`, `veil-drape`) mathematically over BioMorph's `(u, θ)` envelope with `StitchEnergy` seams and `stitch_contact_filter_keys` exclusions—zero external human or garment scan meshes. |
| **Two-Way Soft-Tissue Coupling** | Scatter equal-and-opposite barycentric contact pressure + Coulomb friction from cloth into `clothReactionForces` consumed by [`stepSoftBodyPhysics`](../../src/physics/softBodySolver.ts#L387-L414) (lifting/compressing breast & adipose tissue and illuminating Stress Map), and wick moisture from [`wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) into wet fabric friction and translucency. |
| **Opt-In Volumetric Neo-Hookean Body** | Re-use the **same 114K `NEDW` weights** on a procedural Kuhn-split tetrahedral lattice (`volumetricNedoBody.ts`) with `100:1` radial stiffness layering (bone core → muscle → soft adipose) and Joint DAT with cloth. |

---

## Sources & References

- [Sources](Sources.md) §3.5 (NeDO & NVIDIA Newton DAT) and §3.4 (`three@0.128.0`).
- [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md) — Complete `S0`–`S9` slice breakdown, file map, and verification gates.
- [`docs/PROVENANCE.md`](../PROVENANCE.md) — Apache-2.0 weight SHA-256 digests and clean-room asset policy.

## Related

- [Cloth & NeDO simulation](Theory-Cloth-Simulation.md)
- [Soft-body physics](Theory-Soft-Body-Physics.md)
- [Bio-fluids](Theory-Bio-Fluids.md)
- [Guardrails](Findings-Guardrails.md)
