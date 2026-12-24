# Phase 3 Plan: NeDO Cloth Simulation & Volumetric Soft-Tissue Coupling (`v3.8`)

> **Superseded for implementation (2026-12-22):** follow [`PHASE3_REWORK_PLAN.md`](PHASE3_REWORK_PLAN.md) for scope, slices, module layout, naming and weights. In particular, the weight asset is **not** committed under `public/assets/`, and volumetric mode moves to v3.9. This page is kept as the research and original-intent record.
>
> **Status:** Proposed Engineering Plan (Post-Phase 2 `v3.7.0` Modular TypeScript Studio).  
> **Scope:** Deep technical research on **Neural Deformable Optimizer (NeDO)** (`Zhou et al., Dec 2026`, `zhojyu/nedo`, `zhoujingyu.com/nedo/`) and a slice-by-slice implementation plan (`S0`–`S9`) adding penetration-free cloth simulation, multi-panel seam stitching, two-way soft-tissue compression/support, Bio-Fluid moisture absorption, and an opt-in volumetric tetrahedral Neo-Hookean soft-tissue mode to **BioMorph 3D**.

---

## Part 1 — Deep Research Findings on NeDO

### 1.1 Core Paradigm: Learned Iterative Implicit-Euler Optimization + Interleaved DAT

Traditional physics cloth solvers minimize the implicit Euler incremental potential at each time step $\Delta t$:

$$
\mathbf{X}_{t+1} = \arg\min_{\mathbf{X}} E(\mathbf{X}; \mathbf{X}_t, \mathbf{V}_t)
$$

Prior learned cloth simulators (HOOD, ContourCraft, SENC, ClothTransformer) predict next-frame displacements in **one shot**, which prevents them from iterating to numerical convergence and causes non-recoverable contact locking or thousands of triangle interpenetrations under rapid motion (or timestep changes from $1/30\text{ s}$ to $1/300\text{ s}$).

**NeDO** (`Zhou, Zhou, Cao, Macklin, & Chen, 2026`, Dalian University of Technology & NVIDIA) bridges numerical optimization and deep learning:

1. **Learned iterative optimizer, not a one-shot predictor:** Each NeDO network call computes **one optimization increment** $\Delta\mathbf{X}^{(k)}$ from the *exact instantaneous energy gradient* $\nabla E(\mathbf{X}^{(k)})$ and a short optimization history. More iterations refine accuracy toward Newton/GIPC convergence without changing weights.
2. **Self-supervised training without a teacher solver:** The incremental potential evaluated after each update, $E(\mathbf{X}^{(k+1)})$, is minimized directly as the training loss (`500,000` steps across `15` single-layer garments and `56` human motion sequences in `98` minutes on 1× RTX 4090).
3. **Zero-retraining generalization through the gradient:** Because the network consumes *only* gradients and previous updates (no mesh coordinates, material scalars, or topology-specific parameters), unseen energy formulations—`StitchEnergy`, elastoplasticity, robotic grasping springs, and 3D volumetric Stable Neo-Hookean `TetEnergy`—enter seamlessly through $\nabla E$.
4. **Penetration-free contact by construction:** After **every** neural iteration, **Divide-and-Truncate (DAT)** (`nedo/collision/dat.py`, adapted from NVIDIA Newton) projects $\mathbf{X}^{(k)} + \Delta\mathbf{X}^{(k)}$ onto separating planes and a trust-region sphere, then feeds the *actual truncated step* back into the optimizer's history so tangential slip continues without locking.

| Method (`1/300 s`, Two-layer 45.4K tris) | Iterations | $I_{\text{self}}$ | $I_{\text{layer}}$ | $I_{\text{body}}$ | Effective FPS |
| :--- | :---: | :---: | :---: | :---: | :---: |
| ContourCraft | – | `1343.35` | `1.18` | `7.51` | `0.25` |
| SENC | – | `4284.11` | `75.69` | `187.84` | `1.59` |
| VBD | `5` / `20` | `0` / `0` | `0` / `0` | `294.18` / `2.28` | `12.12` / `4.67` |
| GIPC | – | `0` | `0` | `0` | `0.28` |
| **NeDO** | **`5` / `20`** | **`0` / `0`** | **`0` / `0`** | **`0` / `0`** | **`64.98` / `28.40`** |

*(Limit noted by the paper: on extreme breakdancing sequences with violent impacts, `5` iterations/step can lock and diverge, whereas `20` iterations/step completes with `0` intersections at `21.55` eff. FPS; collision detection and DAT dominate runtime rather than the network.)*

---

### 1.2 Exact `LearnedOptimizer` Graph Neural Network (`113,574` Parameters)

Verified from `nedo/nn/network.py` (`width = 96`, `depth = 1`, `initial_scale = 1e-4`, `MIN_LOG_SCALE = -20.0`) and `nedo/nn/fused.py`:

#### A. Overflow-Safe Scale-Invariant 9D Input Features
Given unpinned vertex mask `pinned` $\in \{0,1\}^V$, masked gradient $\mathbf{g} = \nabla E(\mathbf{X}^{(k)}) \odot (1 - \text{pinned})$, previous iteration's masked gradient $\mathbf{g}_{\text{prev}}$, previous truncated update $\Delta\mathbf{X}_{\text{prev}}$, and global per-axis step log-scale $\mathbf{s}_{\log} \in \mathbb{R}^{1\times 3}$ (initialized to $\ln(10^{-4})$):

1. **Two-pass peak-scaled free RMS** (`free_rms`):
   $$p = \max_{v,c} |g_{v,c}|, \quad g_{\text{rms}} = \max\!\left(p \sqrt{\max\!\left(\frac{\sum_{v,c}(g_{v,c}/\max(p, 1))^2}{\max(3|\{v:\neg\text{pinned}_v\}|, 1)}, \varepsilon_{\text{tiny}}\right)}, \varepsilon_{\text{tiny}}\right)$$
2. **Step scale:** $\boldsymbol{\sigma} = \max(\exp(\mathbf{s}_{\log}), \varepsilon_{\text{tiny}}) \in \mathbb{R}^{1\times 3}$.
3. **Soft-clipped 9D node feature vector** ($\operatorname{soft\_clip}(z) = 10\tanh(z/10)$):
   $$\mathbf{f}_v = \Big[\operatorname{soft\_clip}\!\Big(\frac{\mathbf{g}_v}{g_{\text{rms}}}\Big),\; \operatorname{soft\_clip}\!\Big(\frac{\mathbf{g}_{\text{prev}, v}}{g_{\text{rms}}}\Big),\; \operatorname{soft\_clip}\!\Big(\frac{\Delta\mathbf{x}_{\text{prev}, v}}{\boldsymbol{\sigma}}\Big)\Big] \in \mathbb{R}^9$$

#### B. Layers & Exact Parameter Breakdown (`113,574` total)

| Stage | Module Spec | Parameter Count |
| :--- | :--- | :---: |
| `input_encoder` | `Linear(9 -> 96) -> SiLU -> Linear(96 -> 96)` | `10,272` |
| `blocks[0].norm1` + `projection` | `LayerNorm(96)`, CSR 1-ring `neighbor_mean` (symmetrized edges **+ self-loops** `(i,i)`), `Linear(96 -> 96)` + residual | `9,504` |
| `blocks[0].norm2` + `mlp` | `LayerNorm(96)`, `Linear(96 -> 384) -> GELU -> Linear(384 -> 96)` + residual | `74,400` |
| `output_norm` | `LayerNorm(96)` | `192` |
| `direction_head` | `Linear(96 -> 96) -> SiLU -> Linear(96 -> 3) -> tanh` (last layer zero-init) | `9,603` |
| `scale_head` | Global mean pool $\bar{\mathbf{h}} = \frac{1}{V}\sum_v \mathbf{h}_v$, `Linear(96 -> 96) -> SiLU -> Linear(96 -> 3)` (last bias $\ln 3$) | `9,603` |
| **Total** | | **`113,574`** |

#### C. Update Rule & Crucial Post-DAT History Feedback
- **Per-axis step-size update:**
  $$\mathbf{s}_{\log}^{(k+1)} = \max\!\left(-20.0,\; \mathbf{s}_{\log}^{(k)} + 2\tanh\!\left(\frac{\text{scale\_head}(\bar{\mathbf{h}})}{2}\right) - 1\right)$$
- **Proposed displacement:** $\Delta\mathbf{x}_v = \exp(\mathbf{s}_{\log}^{(k+1)}) \odot \mathbf{d}_v$, where $\mathbf{d}_v = \tanh(\text{direction\_head}(\mathbf{h}_v)) \in (-1, 1)^3$.
- **Critical post-DAT correction** (`Solver.evaluate_update` / `JointBody.step`): After DAT projects $\mathbf{x}_{\text{cand}} + \Delta\mathbf{x} \to \mathbf{x}_{\text{next}}$ (enforcing pin targets and contact safety), `history.last_update` is overwritten with the **actual projected displacement** $(\mathbf{x}_{\text{next}} - \mathbf{x}_{\text{cand}})$, not the raw GNN proposal. This informs the next iteration where normal motion was arrested so it can pivot along tangent sliding directions.

---

### 1.3 Incremental Potential & Energy Formulations (`nedo/energy/`)

1. **Inertia & Gravity (`nedo/energy/kernels.py`):**
   - Predictor velocity damping: $\tilde{\mathbf{x}}_i = \mathbf{x}_i^n + \Delta t\, e^{-d\Delta t}\mathbf{v}_i^n$ (`initialization` modes `"inertial"`, `"gravity"`, `"adaptive"`).
   - Potential & gradient:
     $$E_{\text{inert}, i} = \frac{m_i}{2\Delta t^2}\|\mathbf{x}_i - \tilde{\mathbf{x}}_i\|^2, \quad E_{\text{grav}, i} = m_i g y_i$$
   - Post-step velocity: $\mathbf{v}_i^{n+1} = (\mathbf{x}_i^{n+1} - \mathbf{x}_i^n)/\Delta t$, plus optional 1-ring relative velocity mixing (`relDamping`) and quadratic-onset sleep in the WebGPU port.

2. **Cloth Membrane Elasticity (`kernels.py: stretching`, `model.py: ModelBuilder`):**
   - For each rest triangle $(i, j, k)$, build a local 2D orthonormal frame $(\hat{\mathbf{b}}_0, \hat{\mathbf{b}}_1)$ in the triangle plane, form $D_m \in \mathbb{R}^{2\times 2}$, and precompute $D_m^{-1}$ and rest area $A_f$.
   - Deformed deformation gradient columns $\mathbf{f}_0, \mathbf{f}_1 = [\mathbf{x}_j - \mathbf{x}_i,\; \mathbf{x}_k - \mathbf{x}_i]\, D_m^{-1}$; area ratio $J = \sqrt{\max(\|\mathbf{f}_0 \times \mathbf{f}_1\|^2, 10^{-20})}$; $\mu = \text{tri\_ke}$, $\kappa_{\text{bulk}} = \text{tri\_ka} + \text{tri\_ke}$:
     $$E_{\text{stretch}, f} = A_f\left[\frac{\mu}{2}\left(\|\mathbf{f}_0\|^2 + \|\mathbf{f}_1\|^2 - 2J\right) + \frac{\kappa_{\text{bulk}}}{2}(J - 1)^2\right]$$
     with $C^1$ linear extension in $\det = \|\mathbf{f}_0 \times \mathbf{f}_1\|^2$ below $10^{-20}$ (`slope` = $(\kappa_{\text{bulk}}(10^{-10}-1)-\mu)/(2\cdot 10^{-10})$).

3. **Dihedral Hinge Bending (`kernels.py: bending`):**
   - For shared edge $(x_2, x_3)$ of rest length $L_e$ and opposite vertices $(x_0, x_1)$ with weight $w_h = k_{\text{edge}} L_e$:
     $$\theta = \operatorname{atan2}\!\big(\hat{\mathbf{t}}\cdot(\hat{\mathbf{n}}_1\times\hat{\mathbf{n}}_2),\; \hat{\mathbf{n}}_1\cdot\hat{\mathbf{n}}_2\big), \quad E_{\text{bend}, h} = \frac{1}{2} w_h \theta^2$$
     (degenerate triangles/edges with $\|\cdot\| < 10^{-6}$ skipped; exact analytical `normal_derivative` gradients over all 4 hinge vertices). Note: for curved tailored BioMorph garments, we can generalize $\theta \to \theta - \theta_0$ where $\theta_0$ is the rest dihedral angle.

4. **Multi-Panel Stitching & Body Attachment (`nedo/energy/stitch.py`):**
   - Seam stitch rows $(i, j, k)$ with barycentric ratio $r \in [0, 1]$:
     $$\mathbf{g} = (\mathbf{x}_i - \mathbf{x}_j) - r(\mathbf{x}_k - \mathbf{x}_j), \quad E_{\text{stitch}} = \frac{1}{2}k_{\text{stitch}}\|\mathbf{g}\|^2$$
     with topological collision exclusion (`stitch_contact_filter_keys`) uniting welded/T-junction seam neighborhoods into the $k$-ring filter (`filter_rings = 2`).
   - Barycentric body attachment springs: $\frac{1}{2}k_{\text{att}}\|\mathbf{x}_i - \mathbf{x}_{\text{target}}\|^2$ where $\mathbf{x}_{\text{target}}$ tracks a local orthonormal frame on a host body triangle.

5. **Volumetric Tetrahedral Stable Neo-Hookean Elasticity (`nedo/energy/tet.py`):**
   - Given Lamé constants $\mu = \frac{E}{2(1+\nu)}$, $\lambda_0 = \frac{E\nu}{(1+\nu)(1-2\nu)}$, shifted $\lambda = \lambda_0 + \mu$, rest tetrahedron volume $V_t$, optional per-tet stiffness scale $s_t$, deformation gradient $F = [\mathbf{x}_j-\mathbf{x}_i, \mathbf{x}_k-\mathbf{x}_i, \mathbf{x}_l-\mathbf{x}_i]D_m^{-1}$, cofactor $[c_0, c_1, c_2]$, and $J = \det F$:
     $$E_{\text{tet}, t} = V_t s_t\left[\frac{\mu}{2}(\|F\|_F^2 - 3) + \frac{\lambda}{2}\left(J - 1 - \frac{\mu}{\lambda}\right)^2 - \frac{\mu^2}{2\lambda}\right]$$
   - First Piola-Kirchhoff stress $P = \mu F + \lambda(J - 1 - \frac{\mu}{\lambda})[c_0, c_1, c_2]$, forces $H = V_t s_t P D_m^{-T}$.
   - Note: NeDO runs the **exact same `2026-12-05.pt` weights** on `TetModelBuilder` meshes (`beam-mass-ratio`, `beam-stiffness-ratio`, `squishy-ball`, `teapot`) with up to `100:1` density or stiffness ratios.

6. **Cubic Contact Potential & Smoothed Coulomb Friction (`nedo/energy/contact.py`):**
   - Penetration $p = \max(r_c - d, 0)$, normal force magnitude $\lambda_N = k_c \frac{p^2}{r_c}$, energy $V_c = \frac{k_c}{3r_c}p^3$ ($C^2$ smooth at $d = r_c$).
   - Tangential relative slip $\mathbf{u}_T = \Delta\mathbf{u} - (\Delta\mathbf{u}\cdot\hat{\mathbf{n}})\hat{\mathbf{n}}$, smoothing width $\epsilon = \epsilon_f \Delta t$, $\rho = \min(\|\mathbf{u}_T\| / \epsilon, 1)$, frictional load $\mu_f \lambda_N$:
     $$f(\|\mathbf{u}_T\|) = \begin{cases} \mu_f\lambda_N\,\|\mathbf{u}_T\|\,\rho\left(1 - \frac{\rho}{3}\right), & \|\mathbf{u}_T\| < \epsilon \\ \mu_f\lambda_N\,\left(\|\mathbf{u}_T\| - \frac{\epsilon}{3}\right), & \|\mathbf{u}_T\| \ge \epsilon \end{cases}$$

---

### 1.4 Collision Broad-Phase, DAT Truncation & `JointBody` Coupling

1. **Broad-Phase Strategies (Python/Warp vs. WebGPU):**
   - Python/Warp (`nedo/collision/hash.py`): $64^3$ spatial hash table (`cell = (r + bound)*1.001 + 1e-6`, 27-cell neighbor query).
   - Browser WebGPU (`sim.pretty.js`): **3-level Morton-sorted AABB cluster BVH** (`64` primitives/cluster $\to$ `8` leaves $\times 8$ primitives, `2,336` bytes/cluster). On GPU, Morton BVH avoids hash-table histograms and enables 8-lane coalesced warp/subgroup traversal.

2. **Divide-and-Truncate (`nedo/collision/dat.py`, `separators.py`):**
   - **Separating-axis certificate:** `vt_separator` tests closest-point vector, triangle normal, and 3 edge-cross axes; `ee_separator` tests closest-segment vector, $\mathbf{d}_b \times \mathbf{d}_a$, 4 vertex-segment axes, and 2 orthogonalized axes; picks valid separator $(\hat{\mathbf{n}}, \text{support}, g > 0)$ maximizing separation gap $g$.
   - **Motion-weighted division plane:** $\text{ratio} = \operatorname{clamp}(\frac{\text{neg\_approach}}{\text{pos\_approach} + \text{neg\_approach}}, \max(0.05, \frac{\varepsilon}{g}), 1 - \max(0.05, \frac{\varepsilon}{g}))$, placing $\mathbf{d} = \text{support} + (\text{ratio}\cdot g)\hat{\mathbf{n}}$.
   - **Per-vertex atomic truncation:** Compute $t = \operatorname{clamp}(\frac{s_0}{s_0 - s_1}\gamma, 0, 1)$ where $s_0 = \hat{\mathbf{n}}\cdot(\mathbf{v} - \mathbf{d}) - \varepsilon$, $\gamma \in \{0.75, 0.85\}$, and take $\min_k t$ across all pairs via IEEE-754 positive-float `u32` `atomicMin`.
   - **Trust-region sphere & refresh flag:** Clamp displaced vertices inside sphere radius $r_{\text{DAT}} = \frac{1}{2}\gamma r_q$ (`8.5 mm` at default $r_q = 0.02\text{ m}, \gamma = 0.85$) around `snapshot.reference`, triggering broad-phase refresh whenever `budget < 1` or reaching $r_{\text{DAT}}$.
   - **8-cycle predictor rollout:** At the start of each step, DAT incrementally advances `positions` toward inertial + gravity so the initial state already sits cleanly in contact before iteration `0`.

3. **`JointBody` Coupled Cloth-Body Stepping (`nedo/solver/joint_body.py`, `nedo/collision/joint.py`):**
   - Crucial insight from reading the source: `JointBody` does **not** run neural weights or FEM energy on the collider body; instead, `BodyDAT` concatenates cloth (`nv`) + body (`nb`) into a single topology, jointly projects `(cloth + update, body_target)` through DAT on **every inner iteration**, and adds `cross_contact` (body-vertex/cloth-face VT and cloth-edge/body-edge EE) onto cloth vertices alongside `BodyContactQuery` planes against the *intermediate* DAT-clipped body pose.
   - **Implication for BioMorph 3D:** BioMorph's body is *already deformable* (viscoelastic soft tissue in `softBodySolver.ts`, and optionally Neo-Hookean tetrahedral in `S8`). By running Joint DAT between the garment mesh and BioMorph's live body surface + scattering `cross_contact` / `body_contact` reaction forces back to compliant body vertices, both sides deform coherently and stay penetration-free!

---

### 1.5 Browser WebGPU Analysis & Empirical CPU Benchmark

Inspecting the live WebGPU demo (`solver.BYezQ_kR.js` + `SimulationExamples...js` from `zhoujingyu.com/nedo/`) revealed critical browser engineering constraints:
- **Asset format (`NEDW`):** `weights_9d_f16.nedo` is `210,327` bytes gzipped (`227,168` bytes raw, magic `b'NEDW'`, version `2`, `113,574` params, `contactScale=1.0`, `initialScale=1e-4`), `weights_9d.nedo` (FP32) is `422,606` bytes gzipped (`454,316` bytes raw, version `1`). Dense matrices (`inputEnc2W`, `projW`, `mlp0W`, `mlp2W`, `dir0W`) are repacked into interleaved 16-channel `vec2<NetFloat>` pairs for coalesced subgroup loads.
- **27 WGSL compute stages:** Includes `refit_snapshot`, `query_vt`/`query_ee` (8 threads/primitive), `update_pair_dispatch` (indirect workgroups capped at `32,768`), lock-free `atomicExchange` contact linked lists (`262,144` slots), `<= 8` storage buffers per shader stage (WebGPU spec default limit), `shader-f16` optional feature detection, and `112`-byte `scalars` readback every `250 ms` (vertex positions read back only once per mouse pick).
- **WebGPU fallback gap:** The upstream WebGPU demo has **zero fallback** when `navigator.gpu` is unavailable (including mobile browsers without WebGPU and headless CI under SwiftShader).

#### Empirical V8 JavaScript Benchmark (Measured on This Machine)
We benchmarked the exact `113,574`-parameter NeDO GNN forward pass (`102,528` MACs/vertex/iteration, streamed `96->384->96` L1-tiled MLP) in Node.js v22 V8 (`Float32Array`, `5` iterations/step):

| Cloth Vertices (`N`) | CPU JS `5 iters/step` | Per-Iteration Time | Real-Time 60 Hz Budget (`16.6 ms`) |
| :---: | :---: | :---: | :---: |
| `400` | **`602.25 ms/step`** | `120.45 ms/iter` | ~36× over budget |
| `800` | **`1,487.47 ms/step`** | `297.49 ms/iter` | ~90× over budget |
| WebGPU (`N = 3,000`) | **`~1–3 ms/step`** | `~0.2–0.5 ms/iter` | Real-time (60–120+ FPS) |

**Architectural Conclusion:**
1. Running NeDO's 114K GNN on single-threaded JS CPU is ~50–100× too slow for interactive 60 FPS editing, and a WebGL2 GPGPU port is infeasible (WebGL2 lacks compute shaders, workgroup shared memory reductions, `u32` `atomicMin`, `atomicExchange`, and indirect dispatch).
2. Replacing `Three.js r128` immediately would break the verified Phase 2 `skinShader.ts` + 12-view parity baseline.
3. Therefore, BioMorph 3D Phase 3 (`v3.8`) will use a **Hybrid WebGPU NeDO Compute Co-Processor + Deterministic CPU VBD-DAT Fallback** alongside `Three.js r128` WebGL rendering.

---

## Part 2 — BioMorph 3D Phase 3 (`v3.8`) Architecture & Module Design

### 2.1 Hybrid Compute Co-Processor & Three.js r128 Bridge

```text
  Pointer / UI / Store (src/state/studioState.ts, src/physics/interaction.ts)
         │
         ├──► Anatomy & Body Soft Tissue (src/anatomy/*, src/physics/softBodySolver.ts)
         │         │   ▲                                  │
         │         │   │ clothReactionForces (N_body*3)   │ bodyPos, bodyVel, wetTrailRed
         │         ▼   │                                  ▼
         └──► Cloth Solver Router (src/cloth/clothEngine.ts)
                   ├── [WebGPU available] ──► NedoGpuSolver (WGSL Compute: Morton BVH + 114K GNN + Joint DAT)
                   │                              └─► Double-buffered async staging mapAsync() readback
                   └── [WebGL-only / CI ] ──► VbdDatCpuSolver (Pure TS VBD + (u,theta) SDF + Edge/VT DAT)
                   │
                   ▼
         Three.js r128 Scene (src/rendering/skinShader.ts [untouched] + src/rendering/clothShader.ts)
```

- **Zero-regression boundary:** `src/rendering/skinShader.ts` keeps its single `skinMaterial` and 7 GLSL hooks untouched (`AGENTS.md` §6.1–6.4).
- **Double-buffered WebGPU↔WebGL sync:** On frame $t$, `NedoGpuSolver` submits GPU compute dispatches (`dt = 1/300` or substepped) and maps staging buffer `A` while rendering the latest completed positions in buffer `B` (one-frame latency ≤ `16 ms`, zero `device.queue.onSubmittedWorkDone()` stalls). When `navigator.gpu` is missing or fails adapter acquisition, `clothEngine` cleanly activates `VbdDatCpuSolver` and surfaces `"CPU VBD"` vs `"WebGPU NeDO"` in `#hud-cloth-backend`.

### 2.2 Proposed Repository Layout & Module Responsibilities

| Module Path | Responsibility | Purity / DOM Rule |
| :--- | :--- | :--- |
| `scripts/export-nedo-weights.py` | Converts Apache-2.0 `checkpoints/2026-12-05.pt` into `NEDW` v2 FP16 (`public/assets/nedo_weights_9d_f16.nedw.gz`) and verifies SHA-256. | Offline build script |
| `scripts/train-cleanroom-nedo.py` | Clean-room self-supervised PyTorch trainer using *only* procedural BioMorph `(u, θ)` torso/limb sweeps + procedural garments (no HOOD/SMPL data). | Offline training script |
| `public/assets/nedo_weights_9d_f16.nedw.gz` | ~210 KB gzipped `113,574`-param `NEDW` v2 FP16 weight payload fetched via relative `./assets/nedo_weights_9d_f16.nedw.gz`. | Static asset (`base: './'`) |
| `src/cloth/clothBuffers.ts` | `ClothBuffers` typed arrays (`positions`, `restPos`, `velocities`, `normals`, `uvs`, `colors`, `vertexMass`, `dmInv`, `faceArea`, `hingeIndices`, `hingeWeights`, `hingeRestAngles`, `stitchIndices`, `stitchRatios`, `pinned`, `wetness`, `strain`, `graphRowPtr`, `graphNeighbors`, `mortonMap`). | Pure (no DOM/Three) |
| `src/cloth/garments.ts` | Procedural multi-panel garment generator for all 5 parts (`torso`: `none`, `bralette`, `camisole`, `drape-sheet`, `waistband`; `arm`/`leg`: `compression-sleeve`; `glutes`: `wrap-skirt`; `head`: `veil-drape`) with exact L/R mirror symmetry, symmetric `StitchEnergy` seams, fabric presets (`silk`, `cotton-jersey`, `compression-lycra`, `heavy-linen`), and `fitScale`. | Pure (no DOM/Three) |
| `src/cloth/nedoWeights.ts` | `NEDW` binary parser (`magic === 'NEDW'`, v1 FP32 / v2 FP16), IEEE-754 half-float conversion, 16-channel `vec2` weight interleaving, and gzip `DecompressionStream` support. | Pure (no DOM/Three) |
| `src/cloth/cpu/vbdDatCpuSolver.ts` | Pure TS deterministic fallback solver (`VbdDatCpuSolver`): Vertex Block Descent (`3×3` analytical Hessian diagonal/Cholesky per vertex for membrane + dihedral + stitch + body SDF barrier + friction) followed by edge/VT DAT truncation, targeting `500–900` vertices in `< 2.5 ms/frame`. | Pure (no DOM/Three) |
| `src/cloth/webgpu/nedoGpuSolver.ts` + `src/cloth/webgpu/shaders/*.wgsl` | WebGPU NeDO solver: `shader-f16` detection, Morton cluster BVH (`64` prims/cluster), `shell_elasticity` + `tet_elasticity`, `StitchEnergy`, `contact` (`atomicExchange` linked lists), `pull` spring, 114K GNN (`<= 8` storage bindings/stage), Joint/Body DAT, and async staging readback. | GPU compute (isolates `navigator.gpu` via feature guard) |
| `src/cloth/coupling.ts` | Bidirectional cloth ↔ tissue coupling: evaluates barycentric contact normal load + friction traction against live body mesh (`VERT_COUNT = 7905`), produces mirror-coherent `clothReactionForces` fed into `softBodySolver.ts` Pass 1, and tracks per-vertex compressive pressure for `heatmap` Stress Map visualization. | Pure (no DOM/Three) |
| `src/cloth/moistureCoupling.ts` | Samples `wetTrailCanvas.ts` `getRedChannel()` at closest `(vFrac, u)` skin coordinates when cloth-skin gap $< 1.5\,r_c$; accumulates/evaporates per-vertex `clothWetness`, modulates cling friction $\mu_f$ & areal density, and drives shader translucency. | Pure (no DOM/Three) |
| `src/cloth/clothEngine.ts` | Unified step orchestrator selecting `NedoGpuSolver` or `VbdDatCpuSolver`, running `coupling.ts` and `moistureCoupling.ts`, and exposing deterministic hooks for tests. | Pure coordinator |
| `src/rendering/clothShader.ts` + `src/shaders/cloth*.glsl` | Dedicated `clothMaterial` (`MeshPhysicalMaterial` with `side: THREE.DoubleSide`, never touching `skinMaterial`), sRGB->linear vertex color pipeline (`AGENTS.md` §6.2), procedural weave normal/roughness, Charlie microfiber sheen, and wet-fabric darkening + underlying dermis/areola translucency, plus 3D pull-tether indicator. | Rendering module (DOM/WebGL allowed) |
| `src/physics/volumetricNedoBody.ts` | **Opt-in (`S8`):** Procedural watertight tetrahedralization of BioMorph's `(u, θ)` grid around spinal centerline (Kuhn 6-tet prism split, positive rest volumes, zero external human assets), heterogeneous radial stiffness (`100:1` core/muscle/adipose), and Stable Neo-Hookean `TetEnergy` solved by the same 114K NeDO GNN + Joint DAT. | Pure (no DOM/Three) |

### 2.3 Bidirectional Couplings & Biomechanical Features

1. **Two-Way Soft-Tissue Compression & Support (`src/cloth/coupling.ts` + `src/physics/softBodySolver.ts`):**
   - **Action (`Body -> Cloth`):** BioMorph's live deformed `positions`, `normals`, and `velocities` act as the Joint DAT collider surface + `BodyContactQuery` planes for the cloth. Garment `fitScale < 1.0` introduces circumferential pre-strain around the bust, ribcage, waist, or limb.
   - **Reaction (`Cloth -> Body`):** Every active cloth–body contact $(v_{\text{cloth}}, f_{\text{body}}, \text{bary } \beta_{0,1,2})$ applies equal-and-opposite force $-\mathbf{F}_c$ distributed by $\beta_{0,1,2}$ into `clothReactionForces[idx*3..+2]` (summed symmetrically and seam-synchronized between `i = 0` and `i = SEG_V`).
   - **Soft-tissue solver integration:** `stepSoftBodyPhysics` accepts optional `clothReactionForces` in `SoftBodyStepParams` and adds them in Pass 1 (divided by effective rigidity / modulated by `compliance[idx]`). Under a tight `bralette` or `waistband`, breast tissue is physically compressed/lifted against `softGravSag`, and releasing/dragging the cloth visibly rebounds the underlying tissue.
   - **Stress Map integration:** `updateVertexColors` combines tissue displacement strain with `|clothReactionForces|` in `'heatmap'` mode so compression bands glow amber/crimson cleanly in linear space.

2. **Procedural Clean-Room Garments & `StitchEnergy` (`src/cloth/garments.ts`):**
   - **Zero external scan/garment assets:** Every garment is generated mathematically over BioMorph's live rest pose `(u, θ)` envelope + radial clearance offset (`+6 mm` to `+14 mm` outside skin) so `chestVolume`, `girth`, `gender`, `breastSpacing`, `breastPtosis`, `chestOffsetX`, and `part` automatically tailor the garment pattern!
   - **Strict L/R Mirror Symmetry:** Following `AGENTS.md` §6.3, panel grids mirror quad triangulation diagonals across the sagittal plane (`x = 0`), clamp `sin/cos` near-zeros, and emit symmetric `(i, j, k, r)` `StitchEnergy` rows (e.g., bralette cup center gore, underband, shoulder straps, side seams).
   - **Interactive Pull/Poke:** `src/physics/interaction.ts` raycasts `[clothMesh, bodyMesh]` in priority order; dragging cloth in `Grab`/`Pull` mode injects a Gaussian rest-space spring (`w = exp(-0.5 * ||r - r_hit||^2 / R^2)`) directly into the energy gradient (mirroring NeDO's WebGPU `vertex_energy_add`), while `Poke`/`Pressure` indents cloth into compliant flesh underneath.

3. **Bio-Fluid v3.7 Moisture Absorption (`src/cloth/moistureCoupling.ts` + `src/rendering/clothShader.ts`):**
   - Cloth vertices store `(bodyU, bodyV)` projection coordinates or query nearest body triangle UV on contact. When `dist < 1.5 * bodyContactRadius`, moisture transfers from `wetTrail.getRedChannel()` (`256×256`) + ambient `state.fluid.wetness` into `clothBuffers.wetness[i]`, balanced by fabric-specific absorption (`silk` absorbs/turns translucent quickly, `heavy-linen` holds water mass) and evaporation matching `wetTrailCanvas.ts`.
   - Wet regions gain increased body-cloth friction $\mu_f(\text{wet}) = \mu_{f,0}(1 + 1.4 w)$ (sweaty cling), slightly higher vertex mass, darker diffuse albedo, lower micro-roughness, and linear-space underlying skin color bleed-through (`uWetTranslucency`).

4. **Opt-In Volumetric Tetrahedral NeDO Soft Tissue (`src/physics/volumetricNedoBody.ts`):**
   - Controlled via `state.physics.solverMode: 'spring-heuristic' | 'nedo-volumetric'` (default `'spring-heuristic'` preserves 100% Phase 2 golden/parity behavior!).
   - Builds a watertight multi-shell interior lattice: `K` concentric shells between a spinal/bone core (`r = 0`) and the outer `(u, θ)` surface (`r = 1`) partitioned into positive-volume Kuhn tetrahedra (`J > 0`), pinning inner bone-core vertices (`comp < 0.08`) while assigning heterogeneous Young's modulus `E(comp)` (`100:1` firm muscle core vs soft adipose/breast domes) and true Poisson ratio $\nu \in [0.0, 0.49]$ via Stable Neo-Hookean `TetEnergy`.
   - Runs through the **same 113,574-param NeDO GNN** + Joint DAT with cloth, enabling genuine volume-preserving indentation bulges, gravitational breast/glute droop without heuristic `softAnchorY` hacks, and tear-free interaction.

### 2.4 State Schema, Exports & Static Test Compatibility (`v3.8`)

- **`ClothState` in `src/state/studioState.ts`:**
  ```ts
  export type GarmentId = 'none' | 'bralette' | 'camisole' | 'drape-sheet' | 'waistband' | 'compression-sleeve' | 'wrap-skirt' | 'veil-drape';
  export type FabricPreset = 'silk' | 'cotton-jersey' | 'compression-lycra' | 'heavy-linen';
  export interface ClothState {
    garment: GarmentId;
    fabric: FabricPreset;
    fitScale: number;       // 0.86..1.10 (circumferential pre-strain)
    stiffnessScale: number; // 0.25..4.00
    friction: number;       // 0.05..1.20
    wetAbsorption: number;  // 0.00..1.00
    iterations: number;     // 5 | 10 | 20 | 30
    showClothHeatmap: boolean;
  }
  ```
  Plus `PhysicsState.solverMode: 'spring-heuristic' | 'nedo-volumetric'`.
- **Backward-compatible serialization:** `parseSettings` in `src/io/stateSerializer.ts` accepts legacy `v3.7` `.JSON` and `# BIOMORPH_META:` payloads cleanly by filling default `cloth: { garment: 'none', ... }` and `physics.solverMode: 'spring-heuristic'`.
- **Multi-mesh `.OBJ`/`.MTL` export:** `buildOBJ` adds `o BioMorph_Garment` (`g BioMorph_Fabric`, `usemtl BioMorph_Fabric`) when `cloth.garment !== 'none'` and `options.garment !== false`, preserving existing `BioMorph_Body` + `BioMorph_BioFluid` structure when `garment === 'none'`.
- **Test gate updates required when bumping `STUDIO_VERSION` to `'v3.8'` in Slice `S1`/`S7`:**
  - `tests/src-hygiene.test.ts` (L76–98) currently asserts `STUDIO_VERSION` in `src/` matches `v3.7-single/index.html` (`'v3.7'`). Because `v3.7-single/index.html` is an immutable parity archive, S1/S7 must update that test to check `v3.7-single/index.html === 'v3.7'`, `src/ + index.html === 'v3.8'`, and keep `v3.3/index.html === 'v3.3'`.
  - `tests/pages.test.ts` (L69–71) and `tests/ui/studioMarkup.test.ts` (L68) must update `<title>BioMorph 3D v3.8` while continuing to verify all v3.7 IDs and `[data-fem-only]` markers remain intact (plus new `data-tab="cloth"` / `#cloth-*` checks).

---

## Part 3 — Slice-by-Slice Roadmap (`S0`–`S9`), Model Routing & Quality Gates

Follow Phase 2's proven slice discipline: **one cohesive PR per slice, strict TypeScript, zero placeholders, and explicit verification gates before proceeding.**

| Slice | Scope & Key Deliverables | Recommended Model | Depends On | Verification Gate (Must Pass) |
| :--- | :--- | :---: | :---: | :--- |
| **S0** | `scripts/export-nedo-weights.py`, `public/assets/nedo_weights_9d_f16.nedw.gz`, `src/cloth/nedoWeights.ts`, `scripts/train-cleanroom-nedo.py`, `docs/PROVENANCE.md` SHA-256 verification | `flash` | — | Vitest validates `NEDW` header, `113,574` param count, FP16↔FP32 round-trip tolerance `< 1e-3`, and relative `./assets/...` build output in `dist/assets/`. |
| **S1** | `STUDIO_VERSION = 'v3.8'` (or gated until S7 UI flip), `ClothState` + `PhysicsState.solverMode` in `studioState.ts`, `stateSerializer.ts` v3.7->v3.8 migration, `objExporter.ts` garment group export | `flash` | — | `npm run typecheck`, `npm test` (existing 331 tests + new v3.7 backward-compat & garment OBJ round-trip tests pass; `v3.7-single` golden byte parity preserved when `garment === 'none'`). |
| **S2** | `src/cloth/clothBuffers.ts`, `src/cloth/garments.ts` (procedural symmetric panels + `(i,j,k,r)` `StitchEnergy` + 4 fabric presets across all 5 body parts) | `pro` (math/topology) + `flash` (tests) | S1 | Positive rest triangle areas (`> 1e-10`), exact L/R mirror symmetry `< 1e-5` on symmetric body, zero `NaN`s, zero self-intersection at tailored rest pose, positive edge/hinge topology invariants. |
| **S3** | `src/cloth/cpu/vbdDatCpuSolver.ts` (pure TS VBD implicit Euler + `StitchEnergy` + `(u,θ)` manifold contact + Coulomb friction + VT/edge DAT truncation) | `pro` | S2 | Deterministic seeded 120-step drape & tension tests (`< 2.5 ms/frame` at `~600` verts), zero body penetration (`dist >= 0`), mirror error `< 1e-5` under symmetric drape, zero `NaN`s. |
| **S4** | `src/cloth/webgpu/nedoGpuSolver.ts` + WGSL kernels (Morton BVH, membrane/dihedral/stitch/contact/pull gradients, 114K `LearnedOptimizer` GNN, Joint/Body DAT, double-buffered async `mapAsync`) | `pro` | S0, S2 | WebGPU unit/integration test (hardware or WGSL validation), `<= 8` storage bindings per compute pass, `0` VT/EE intersections on 120-step drape + pull test, graceful fallback signal when `navigator.gpu` absent. |
| **S5** | `src/cloth/coupling.ts`, `src/cloth/clothEngine.ts`, `softBodySolver.ts` `clothReactionForces` input & Stress Map pressure accumulation | `pro` | S3, S4 | Two-way force conservation test (action = -reaction within `1e-5`), visible breast/adipose compression under tight `bralette` (`fitScale = 0.90`), L/R symmetry `< 1e-5`, zero regression in Phase 2 golden physics trajectories when `clothReactionForces` omitted. |
| **S6** | `src/cloth/moistureCoupling.ts`, `src/rendering/clothShader.ts` + `src/shaders/cloth*.glsl` (linear-space weave/Charlie sheen/wet translucency + tether line) | `pro` (GLSL) + `flash` (moisture unit tests) | S3, S5 | `tests/src-hygiene.test.ts` (no `r1`/`r2`, no scientific GLSL floats, single `skinMaterial`), moisture increases friction & darkens/clears fabric over `wetTrail`, full evaporation to `0`. |
| **S7** | `index.html` Cloth tab (`data-tab="cloth"`), `#hud-cloth-backend` badge, `src/ui/sidebar.ts` / `sync.ts`, cloth raycast priority in `interaction.ts`, `debugHook.ts` `window.__biomorph.cloth`, `v3.8` test-gate updates | `flash` (wiring/DOM) + `pro` (review) | S1–S6 | `tests/ui/studioMarkup.test.ts` passes (all v3.7 IDs intact + new cloth controls), `npm run build` succeeds, `Pull`/`Poke` moves garment & indents tissue interactively. |
| **S8** | `src/physics/volumetricNedoBody.ts` (procedural Kuhn-split `(u, θ)` radial tetrahedral lattice + `TetEnergy` + Joint DAT via NeDO GNN) | `pro` | S0, S4, S5 | Positive rest Jacobian (`det > 0`) for every tet across all 5 parts, mirror symmetry `< 1e-5`, `100:1` layered stiffness stability test, true Poisson lateral bulge under indentation, Joint DAT keeps body & cloth penetration-free. |
| **S9** | Headless Playwright `scripts/smoke.mjs` updates (WebGPU flag pass + SwiftShader CPU fallback pass + `scripts/checks/cloth-drape.mjs`), `docs/wiki/` sync check | `pro` + `flash` | S7, S8 | `npm run typecheck`, `npm test`, `npm run build`, `npm run smoke` (all pages including `v3.8`, `v3.8-mobile`, `v3.7-single`, `v3.3`, `shader-fallback`), and `node scripts/build-wiki.mjs` all exit `0`. |

---

### Critical Guardrails & Pitfalls Checklist (Mandatory for Every Slice)

1. **`AGENTS.md` §6 Shader & Color Guardrails:**
   - Never name any GLSL variable `r1` or `r2` (`cube_uv_reflection_fragment` `#define r1 0.8` macro collision in `three@0.128.0`).
   - Never use scientific float literals (`1e-8`) in `.glsl` files; use decimal floats (`0.0000001`).
   - Keep **exactly one** `skinMaterial` across the app; `clothShader.ts` owns a separate `clothMaterial`.
   - Convert all cloth/heatmap sRGB vertex colors via `.convertSRGBToLinear()` before writing `BufferAttribute`.
2. **Module Purity & Test Hygiene (`tests/src-hygiene.test.ts`):**
   - Zero `document.` or `window.` references in `src/cloth/**` (except if an explicit WebGPU/UI adapter is cleanly isolated under `src/rendering/` or injected via interface, matching `src/fluids/wetTrailCanvas.ts`).
   - Zero `any` annotations without a same-line explaining `//` comment; `strict: true` + `noUncheckedIndexedAccess: true`.
   - Zero `window.alert()` / `window.confirm()`; route all backend/WebGPU fallback notices through `toast.showToast(...)` and `#hud-cloth-backend`.
3. **WebGPU Hardware & CI Portability:**
   - Never exceed **8 storage buffers per WGSL compute stage** (split kernels or pack structs if needed).
   - Never rely on `shader-f16` unconditionally; provide clean FP32 WGSL fallback and CPU `VbdDatCpuSolver` fallback.
   - Keep asset URLs relative (`./assets/...` with `vite.config.ts` `base: './'`) for GitHub Pages subpath deployment.
   - Run headless Chromium smoke/parity jobs **one at a time** on this 4-core sandbox (`docs/PHASE2_PLAN.md` CI rule).
4. **Clean-Room Licensing:**
   - All BioMorph procedural garments and volumetric tet meshes remain 100% clean-room TypeScript math (Apache-2.0).
   - Keep `v3.3/`, `v3.7-single/`, and `legacy/*.html` completely untouched.
