# Theory: Cloth Simulation & NeDO Coupling

> **Status: Implemented in BioMorph 3D `v3.8` (`src/cloth/**`, `src/physics/volumetricNedoBody.ts`, `src/rendering/clothShader.ts`).**  
> Per [Wiki Honesty Rules](Home.md#keeping-the-wiki-honest), this page documents the mathematical and architectural design implemented for Phase 3 (`v3.8`) as specified in [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md), grounded in [NeDO](Sources.md#35-deformable-cloth-contact--neural-optimization-phase-3) (`Zhou et al., 2026`, `zhojyu/nedo`) and NVIDIA Newton's Divide-and-Truncate (`DAT`) collision filter. Standard spring-heuristic soft-body behavior (`solverMode = 'spring-heuristic'`) remains documented in [Soft-body physics](Theory-Soft-Body-Physics.md).

**Summary.** Phase 3 adds penetration-free cloth simulation (procedural tailored multi-panel garments with seam stitching in [`garments.ts`](../../src/cloth/garments.ts)), two-way soft-tissue compression and support via [`clothEngine.ts`](../../src/cloth/clothEngine.ts) and [`coupling.ts`](../../src/cloth/coupling.ts) against [`softBodySolver.ts`](../../src/physics/softBodySolver.ts), moisture absorption from [`wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) in [`moistureCoupling.ts`](../../src/cloth/moistureCoupling.ts), physically based fabric shading in [`clothShader.ts`](../../src/rendering/clothShader.ts), and an opt-in volumetric tetrahedral Neo-Hookean soft-tissue solver ([`volumetricNedoBody.ts`](../../src/physics/volumetricNedoBody.ts)). The runtime uses a **Hybrid WebGPU NeDO Compute Co-Processor** (`113,574`-parameter learned iterative implicit-Euler optimizer in [`nedoGpuSolver.ts`](../../src/cloth/webgpu/nedoGpuSolver.ts) using [`nedoWeights.ts`](../../src/cloth/nedoWeights.ts) + 3-level Morton cluster BVH + VT/EE DAT) alongside untouched `Three.js r128` WebGL skin rendering, paired with a deterministic **CPU VBD+DAT Fallback** ([`vbdDatCpuSolver.ts`](../../src/cloth/cpu/vbdDatCpuSolver.ts)) for WebGL-only browsers and headless CI.

---

## 1. Implicit Euler Incremental Potential

Cloth and volumetric tissue advance over time step $\Delta t$ (typically $1/300\text{ s}$ for NeDO substeps) by minimizing the incremental potential:

$$\mathbf{X}_{t+1} = \arg\min_{\mathbf{X}} E(\mathbf{X}; \mathbf{X}_t, \mathbf{V}_t), \qquad \tilde{\mathbf{X}} = \mathbf{X}_t + \Delta t\, e^{-d\Delta t}\mathbf{V}_t$$

$$E(\mathbf{X}) = \sum_{i \in V}\frac{m_i}{2\Delta t^2}\|\mathbf{x}_i - \tilde{\mathbf{x}}_i\|^2 + \sum_{i \in V} m_i g\, y_i + E_{\text{elastic}}(\mathbf{X}) + E_{\text{stitch}}(\mathbf{X}) + E_{\text{contact}}(\mathbf{X}) + E_{\text{friction}}(\mathbf{X}) + E_{\text{pull}}(\mathbf{X})$$

Unlike one-shot neural cloth predictors that map frame $t \to t+1$ in a single forward pass, NeDO minimizes $E(\mathbf{X})$ iteratively ($\mathbf{X}^{(0)}, \mathbf{X}^{(1)}, \dots, \mathbf{X}^{(K)}$), so any unseen energy term—seam stitches, interactive pointer pull springs, tissue reaction coupling, or tetrahedral elasticity—acts directly through the instantaneous analytical gradient $\nabla_{\mathbf{X}} E(\mathbf{X}^{(k)})$.

---

## 2. NeDO `LearnedOptimizer` Architecture (`113,574` Parameters)

At inner iteration $k$, let $\text{pinned}_i \in \{0, 1\}$ mark kinematic constraints, $\mathbf{g} = \nabla E(\mathbf{X}^{(k)}) \odot (1 - \text{pinned})$, $\mathbf{g}_{\text{prev}}$ be the previous iteration's masked gradient, and $\Delta\mathbf{X}_{\text{prev}}$ be the previous **DAT-projected** vertex update.

### 2.1 Scale-Invariant 9D Input Features
1. **Overflow-safe two-pass free RMS** (`free_rms`):
   $$p = \max_{i,c} |g_{i,c}|, \qquad g_{\text{rms}} = \max\!\left(p \sqrt{\max\!\left(\frac{\sum_{i,c}\left(g_{i,c}/\max(p, 1)\right)^2}{\max(3|\{i:\neg\text{pinned}_i\}|, 1)}, \varepsilon_{\text{tiny}}\right)}, \varepsilon_{\text{tiny}}\right)$$
2. **Adaptive per-axis log step scale** $\mathbf{s}_{\log}^{(k)} \in \mathbb{R}^{1\times 3}$ (initialized to $\ln(10^{-4})$, clamped $\ge -20.0$) with $\boldsymbol{\sigma} = \max(\exp(\mathbf{s}_{\log}^{(k)}), \varepsilon_{\text{tiny}})$.
3. **Soft-clipped 9D node vector** ($\operatorname{soft\_clip}(z) = 10\tanh(z/10)$):
   $$\mathbf{f}_i = \Big[\operatorname{soft\_clip}\!\Big(\frac{\mathbf{g}_i}{g_{\text{rms}}}\Big),\; \operatorname{soft\_clip}\!\Big(\frac{\mathbf{g}_{\text{prev}, i}}{g_{\text{rms}}}\Big),\; \operatorname{soft\_clip}\!\Big(\frac{\Delta\mathbf{x}_{\text{prev}, i}}{\boldsymbol{\sigma}}\Big)\Big] \in \mathbb{R}^9$$

### 2.2 Graph Message Passing & Dual Heads
Over the symmetrized 1-ring mesh graph **augmented with self-loops** $(i,i)$ (represented in CSR `rowPtr`/`neighbors` format):

1. **Encoder (`10,272` params):** $\mathbf{h}_i^{(0)} = \text{Linear}_{96\to 96}(\operatorname{SiLU}(\text{Linear}_{9\to 96}(\mathbf{f}_i)))$.
2. **MeanGraphBlock (`83,904` params, depth 1):**
   $$\bar{\mathbf{m}}_i = \frac{1}{|\mathcal{N}(i)|}\sum_{j \in \mathcal{N}(i)} \operatorname{LayerNorm}_1(\mathbf{h}_j^{(0)}), \qquad \mathbf{h}_i^{(1)} = \mathbf{h}_i^{(0)} + W_{\text{proj}}\bar{\mathbf{m}}_i + \mathbf{b}_{\text{proj}}$$
   $$\mathbf{h}_i^{(2)} = \mathbf{h}_i^{(1)} + \text{Linear}_{384\to 96}\!\Big(\operatorname{GELU}\!\big(\text{Linear}_{96\to 384}(\operatorname{LayerNorm}_2(\mathbf{h}_i^{(1)}))\big)\Big)$$
3. **Output Norm (`192` params):** $\hat{\mathbf{h}}_i = \operatorname{LayerNorm}_{\text{out}}(\mathbf{h}_i^{(2)})$.
4. **Direction Head (`9,603` params):** $\mathbf{d}_i = \tanh\!\big(\text{Linear}_{96\to 3}(\operatorname{SiLU}(\text{Linear}_{96\to 96}(\hat{\mathbf{h}}_i)))\big) \in (-1, 1)^3$.
5. **Global Scale Controller (`9,603` params):** From global vertex mean pool $\bar{\mathbf{h}} = \frac{1}{|V|}\sum_i \hat{\mathbf{h}}_i$:
   $$\Delta\mathbf{s}_{\log} = 2\tanh\!\left(\frac{\text{Linear}_{96\to 3}(\operatorname{SiLU}(\text{Linear}_{96\to 96}(\bar{\mathbf{h}})))}{2}\right) - 1 \in (-3, 1)^3$$
   $$\mathbf{s}_{\log}^{(k+1)} = \max\!\left(-20.0,\; \mathbf{s}_{\log}^{(k)} + \Delta\mathbf{s}_{\log}\right), \qquad \Delta\mathbf{x}_i^{\text{prop}} = \exp\!\big(\mathbf{s}_{\log}^{(k+1)}\big) \odot \mathbf{d}_i$$

After DAT collision filtering projects $\mathbf{X}^{(k)} + \Delta\mathbf{X}^{\text{prop}} \to \mathbf{X}^{(k+1)}$, the history buffer records $\Delta\mathbf{X}_{\text{prev}} = \mathbf{X}^{(k+1)} - \mathbf{X}^{(k)}$ (the truncated displacement), preserving exact physical feedback when normal motion is blocked.

---

## 3. Energy Formulations (`Cloth`, `Stitch`, `Tet`, `Contact`, `Pull`)

### 3.1 Cloth Membrane Elasticity
For rest triangle $(i, j, k)$ with rest area $A_f$, local 2D orthonormal triangle frame $(\hat{\mathbf{b}}_0, \hat{\mathbf{b}}_1)$, and inverse rest shape matrix $D_m^{-1} \in \mathbb{R}^{2\times 2}$, let deformed edge vectors $\mathbf{e}_1 = \mathbf{x}_j - \mathbf{x}_i$, $\mathbf{e}_2 = \mathbf{x}_k - \mathbf{x}_i$ form deformation gradient columns $[\mathbf{f}_0, \mathbf{f}_1] = [\mathbf{e}_1, \mathbf{e}_2]D_m^{-1}$. With $\det = \|\mathbf{f}_0 \times \mathbf{f}_1\|^2$, clamped area stretch $J = \sqrt{\max(\det, 10^{-20})}$, shear parameter $\mu = k_e$, and bulk parameter $\kappa = k_a + k_e$:

$$E_{\text{stretch}, f} = A_f \left[\frac{\mu}{2}\left(\|\mathbf{f}_0\|^2 + \|\mathbf{f}_1\|^2 - 2J\right) + \frac{\kappa}{2}(J - 1)^2\right]$$

extended $C^1$-linearly in $\det$ below $10^{-20}$ so collapsed triangles remain well-conditioned.

### 3.2 Dihedral Hinge Bending
For interior edge $(\mathbf{x}_2, \mathbf{x}_3)$ of rest length $L_e$ shared by opposite vertices $\mathbf{x}_0, \mathbf{x}_1$ with unit face normals $\hat{\mathbf{n}}_1, \hat{\mathbf{n}}_2$ and edge tangent $\hat{\mathbf{t}} = (\mathbf{x}_3 - \mathbf{x}_2)/\|\mathbf{x}_3 - \mathbf{x}_2\|$:

$$\theta = \operatorname{atan2}\!\big(\hat{\mathbf{t}}\cdot(\hat{\mathbf{n}}_1\times\hat{\mathbf{n}}_2),\; \hat{\mathbf{n}}_1\cdot\hat{\mathbf{n}}_2\big), \qquad E_{\text{bend}, h} = \frac{1}{2}\, k_{\text{bend}} L_e\, (\theta - \theta_0)^2$$

where $\theta_0 = 0$ for flat sheets and optionally retains tailored panel curvature for form-fitting garments.

### 3.3 Multi-Panel `StitchEnergy`
Garments assembled from symmetric panels use barycentric point-to-edge stitches $(i, j, k, r)$ where $r \in [0, 1]$:

$$\mathbf{g} = (\mathbf{x}_i - \mathbf{x}_j) - r(\mathbf{x}_k - \mathbf{x}_j), \qquad E_{\text{stitch}} = \sum \frac{1}{2}k_{\text{stitch}}\|\mathbf{g}\|^2$$

$$
\nabla_{\mathbf{x}_i} E_{\text{stitch}} = k_{\text{stitch}}\mathbf{g}, \qquad
\nabla_{\mathbf{x}_j} E_{\text{stitch}} = -(1 - r)k_{\text{stitch}}\mathbf{g}, \qquad
\nabla_{\mathbf{x}_k} E_{\text{stitch}} = -r\,k_{\text{stitch}}\mathbf{g}
$$

Vertices linked across seams ($r \in \{0, 1\}$ or T-junctions $0 < r < 1$) are merged into the $k$-ring topological collision filter (`filter_rings = 2`) so adjacent panels never fight self-contact along stitched seams.

### 3.4 Volumetric Stable Neo-Hookean `TetEnergy` (Opt-In `S8`)
For a procedural interior tetrahedral mesh (`tet_dm_inverse` $D_m^{-1} \in \mathbb{R}^{3\times 3}$, rest volume $V_t$, per-tet heterogeneity scale $s_t$), with Lamé parameters $\mu = \frac{E}{2(1+\nu)}$ and shifted $\lambda = \frac{E\nu}{(1+\nu)(1-2\nu)} + \mu$:

$$F = [\mathbf{x}_j - \mathbf{x}_i,\; \mathbf{x}_k - \mathbf{x}_i,\; \mathbf{x}_l - \mathbf{x}_i]D_m^{-1}, \qquad J = \det(F)$$

$$E_{\text{tet}, t} = V_t s_t \left[\frac{\mu}{2}\left(\|F\|_F^2 - 3\right) + \frac{\lambda}{2}\left(J - 1 - \frac{\mu}{\lambda}\right)^2 - \frac{\mu^2}{2\lambda}\right]$$

First Piola-Kirchhoff stress $P = \mu F + \lambda(J - 1 - \frac{\mu}{\lambda})\operatorname{cof}(F)$ gives analytical gradients $H = V_t s_t P D_m^{-T}$. Assigning $s_t$ across radial layers from BioMorph's bone axis (`100×`) through muscle to soft adipose (`1×`) enables true volume-preserving compression without `softAnchorY` heuristics.

### 3.5 Cubic Contact & Smoothed Coulomb Friction
For contact distance $d$ (signed normal gap for cloth–body; unsigned VT/EE separation for self-contact) within radius $r_c$ and stiffness $k_c$:

$$p = \max(r_c - d, 0), \qquad \lambda_N = k_c\frac{p^2}{r_c}, \qquad V_c(d) = \frac{k_c}{3r_c}p^3$$

With relative tangential slip $\mathbf{u}_T = \Delta\mathbf{u} - (\Delta\mathbf{u}\cdot\hat{\mathbf{n}})\hat{\mathbf{n}}$ and smoothing threshold $\epsilon = \epsilon_f \Delta t$ ($\rho = \min(\|\mathbf{u}_T\|/\epsilon, 1)$):

$$f(\|\mathbf{u}_T\|) = \begin{cases} \mu_f \lambda_N \|\mathbf{u}_T\|\,\rho\left(1 - \frac{\rho}{3}\right), & \|\mathbf{u}_T\| < \epsilon \\ \mu_f \lambda_N \left(\|\mathbf{u}_T\| - \frac{\epsilon}{3}\right), & \|\mathbf{u}_T\| \ge \epsilon \end{cases}$$

### 3.6 Pointer Pull Spring
Interactive `Grab`/`Pull` injects a Gaussian rest-space spring centered at hit rest position $\mathbf{r}_{\text{hit}}$ (restricted to the hit panel):

$$\mathbf{f}_{\text{pull}, i} = k_{\text{pull}}\exp\!\left(-\frac{\|\mathbf{r}_i - \mathbf{r}_{\text{hit}}\|^2}{2R_{\text{pull}}^2}\right)\left(\mathbf{p}_{\text{target}} - \mathbf{x}_i\right)$$

subtracted directly from the gradient input $\mathbf{g}_i$ so NeDO propagates tension, wrinkles, and contact naturally across the whole garment.

---

## 4. Penetration-Free Contact: Divide-and-Truncate (`DAT`) & `JointBody`

1. **Broad-phase (Morton Cluster BVH on WebGPU):** Primitives are sorted by 10-bit Morton codes on rest coordinates and grouped into a 3-level AABB hierarchy (`64` primitives/cluster $\to$ `8` leaves $\times 8$ primitives).
2. **Separating-axis plane construction:** For every active VT and EE pair inside `query_radius`, `vt_separator` and `ee_separator` certify an oriented separator $(\hat{\mathbf{n}}, \text{support}, g > 0)$ maximizing separation $g$.
3. **Approach-weighted division plane:**
   $$\text{ratio} = \operatorname{clamp}\!\left(\frac{v_{\text{neg}}}{v_{\text{pos}} + v_{\text{neg}}},\; \max\!\Big(0.05, \frac{\varepsilon}{g}\Big),\; 1 - \max\!\Big(0.05, \frac{\varepsilon}{g}\Big)\right), \qquad \mathbf{d} = \text{support} + (\text{ratio}\cdot g)\,\hat{\mathbf{n}}$$
4. **Per-vertex atomic truncation & trust region:** Each vertex $v$ computes $t = \operatorname{clamp}(\frac{s_0}{s_0 - s_1}\gamma, 0, 1)$ ($\gamma \in \{0.75, 0.85\}$, $s_0 = \hat{\mathbf{n}}\cdot(\mathbf{v}-\mathbf{d}) - \varepsilon$), reduces $t_v = \min t$ via IEEE-754 positive-float `u32` `atomicMin`, and clamps displacement within sphere radius $r_{\text{DAT}} = \frac{1}{2}\gamma r_q$ around the BVH snapshot reference.
5. **Joint cloth–body coupling:** Concatenating garment and live BioMorph skin vertices into `BodyDAT` truncates fast body motion and cloth updates simultaneously against cross-VT and cross-EE separators so neither tissue nor cloth can tunnel during rapid `Pulse` or `Poke` events.

---

## 5. Bidirectional BioMorph Couplings

### 5.1 Soft-Tissue Compression & Support (`coupling.ts` ↔ `softBodySolver.ts`)
During contact resolution between cloth vertex $v_c$ and body triangle $(a, b, c)$ with barycentric coordinates $(\beta_a, \beta_b, \beta_c)$, let $\mathbf{F}_{c} = \mathbf{F}_{\text{normal}} + \mathbf{F}_{\text{friction}}$ be the force exerted by the body onto $v_c$. By Newton's third law, the reaction force scattered onto `clothReactionForces` is:

$$\mathbf{F}_{\text{body}, m} \mathrel{+}= -\beta_m \mathbf{F}_c \quad (m \in \{a, b, c\})$$

accumulated symmetrically across mirrored triangles and synchronized across posterior spine columns `i = 0` and `i = SEG_V` (see [Parametric anatomy](Theory-Parametric-Anatomy.md)). `softBodySolver.ts` Pass 1 adds `clothReactionForces` directly to compliant tissue vertices (`compliance[idx]`), physically compressing breasts/adipose tissue under tight garments and feeding compressive magnitude into `viewMode === 'heatmap'` vertex colors (linear-space `convertSRGBToLinear()`, [Skin rendering](Theory-Skin-Rendering.md)).

### 5.2 Bio-Fluid `wetTrail` Moisture Coupling (`moistureCoupling.ts` ↔ `wetTrailCanvas.ts`)
When cloth gap $d < 1.5\,r_c$, vertex $v_c$ samples the body's $256\times 256$ software red-channel buffer ([Bio-fluids](Theory-Bio-Fluids.md)) at the hit triangle's interpolated UV $(v_{\text{frac}}, u)$ plus global `state.fluid.wetness`:

- **Absorption & evaporation:** Cloth wetness $w_c \in [0, 1]$ absorbs toward skin wetness proportional to `state.cloth.wetAbsorption` and fabric absorbency, decaying cleanly to `0` when dry.
- **Mechanical coupling:** Local Coulomb friction rises ($\mu_f(w_c) = \mu_{f,0}(1 + 1.4 w_c)$) for wet skin-cling, and areal mass scales by $(1 + 0.35 w_c)$.
- **Optical coupling:** `clothShader.ts` modulates linear albedo darkening (`mix(1.0, 0.56, w_c)`), wet micro-roughness, Charlie microfiber sheen, and linear-space translucency blending the underlying `baseHex` / `areolaColor` skin tone beneath wet patches.

---

## 6. Dual-Backend Execution Strategy (WebGPU + CPU VBD-DAT Fallback)

Empirical V8 JavaScript benchmarking of the exact `113,574`-parameter NeDO GNN (`102,528` MACs/vertex/iteration) showed `602.25 ms/step` at `N = 400` vertices and `1,487.47 ms/step` at `N = 800` vertices (`5` iters/step) on single-threaded CPU JS—roughly `36–90×` slower than a `16.6 ms` frame budget. Conversely, a pure WebGL2 GPGPU port is blocked by lack of compute shaders, `u32` `atomicMin`, `atomicExchange` contact linked lists, and workgroup reductions.

Phase 3 therefore uses a **two-backend architecture**:

| Backend | Target Devices | Solver & Mesh Budget | Sync with `Three.js r128` |
| :--- | :--- | :--- | :--- |
| **`NedoGpuSolver` (WebGPU)** | Desktop/Mobile GPUs with `navigator.gpu` (`shader-f16` optional) | Authentic `113,574`-param NeDO WGSL GNN + Morton BVH + VT/EE DAT (`1,500–4,000` verts @ `60+` FPS) | Double-buffered async `GPUBuffer.mapAsync(READ)` staging into `BufferAttribute` (zero stall) |
| **`VbdDatCpuSolver` (CPU Fallback)** | WebGL-only browsers, Safari/iOS fallback, SwiftShader CI | Pure TypeScript Vertex Block Descent (`3×3` local Hessian per vertex) + `(u, θ)` body manifold contact + VT/edge DAT (`500–900` verts, `< 2.5 ms/frame`) | Direct shared `Float32Array` update (deterministic seeded tests) |

Both backends share identical `ClothBuffers`, `garments.ts`, `coupling.ts`, `moistureCoupling.ts`, and `clothShader.ts` contracts.

| Phase 3 Capability | Shipped Modules (`v3.8`) |
| :--- | :--- |
| NeDO Weights (`NEDW` v1/v2) | [`nedoWeights.ts`](../../src/cloth/nedoWeights.ts), `public/assets/nedo_weights_9d_f16.nedw.gz` |
| Tailored Multi-Panel Garments | [`clothBuffers.ts`](../../src/cloth/clothBuffers.ts), [`garments.ts`](../../src/cloth/garments.ts) |
| CPU Fallback (`VBD + DAT`) | [`vbdDatCpuSolver.ts`](../../src/cloth/cpu/vbdDatCpuSolver.ts) |
| WebGPU NeDO Compute Solver | [`nedoGpuSolver.ts`](../../src/cloth/webgpu/nedoGpuSolver.ts), `src/cloth/webgpu/shaders/*.ts` |
| Cloth Orchestrator & Two-Way Reaction | [`clothEngine.ts`](../../src/cloth/clothEngine.ts), [`coupling.ts`](../../src/cloth/coupling.ts), [`softBodySolver.ts`](../../src/physics/softBodySolver.ts) |
| Moisture Wicking & Fabric PBR | [`moistureCoupling.ts`](../../src/cloth/moistureCoupling.ts), [`clothShader.ts`](../../src/rendering/clothShader.ts), `src/shaders/cloth*.glsl` |
| Opt-In Volumetric Neo-Hookean Mode | [`volumetricNedoBody.ts`](../../src/physics/volumetricNedoBody.ts) |

---

## 7. Physically Based Fabric Shading & Analytical Microstructure (`clothShader.ts`)

Drawing directly from the analytical fabric shader in `zhoujingyu.com/nedo/` while respecting BioMorph's `three@0.128.0` shader guardrails ([Guardrails](Findings-Guardrails.md) & [Skin rendering](Theory-Skin-Rendering.md)):

1. **Separate Linear-Space `clothMaterial`:** A dedicated `THREE.MeshPhysicalMaterial` (`side: THREE.DoubleSide`, `.convertSRGBToLinear()` vertex colors) keeps the single `skinMaterial` completely untouched (`AGENTS.md` §6.4).
2. **Zero-Aliasing Analytical Weave & Knit Normal Derivatives:** Instead of finite-differencing high-frequency noise with `dFdx(h)`/`dFdy(h)` (which produces $2\times 2$ quad mosaic blocks), fabric presets evaluate closed-form $C^\infty$ height and exact analytical UV derivatives $(h, \partial_u h, \partial_v h)$ faded by screen-space `fwidth`:
   - **Plain weave (`silk`, `heavy-linen`):** Warp/weft crossover modulation $\text{alt} = 0.45\cos(\pi u)\cos(\pi v)$ with exact $\partial_u h, \partial_v h$ projected onto orthonormal screen-space UV tangents.
   - **Jersey knit (`cotton-jersey`, `compression-lycra`):** Interlocking wale columns $\varphi = 2\pi v + 0.58\cos(2\pi u)$, $h = (0.55\cos(2\pi u) + 0.45\cos\varphi)\,\phi_{\text{lod}}$ with analytical $(\partial_u h, \partial_v h)$.
3. **Oren-Nayar Diffuse + Charlie Microfiber Sheen + Wet Translucency:** Rough matte fabrics use Fujii's qualitative Oren-Nayar diffuse lobe (`A = π / (π + (π/2 - 2/3)m)`, `B = m·A`) paired with Estevez & Kulla's (2017) Charlie inverted-Gaussian microfiber NDF and Ashikhmin visibility in custom GLSL (avoiding Three.js r128's numeric `.sheen` `TypeError`). Wet cloth vertices (`clothWetness` $w_c$) darken diffuse albedo, lower micro-roughness, and blend linear-space dermis/areola chroma beneath soaked patches.

---

## Sources

- [Sources](Sources.md) (§3.5 NeDO, NVIDIA Newton DAT, Charlie microfiber sheen [Estevez & Kulla 2017], and qualitative Oren-Nayar diffuse [Oren & Nayar 1994 / Fujii]; §3.4 Three.js r128).
- [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md) — Deep research metrics, module layout, and `S0`–`S9` implementation roadmap.
- [`docs/PROVENANCE.md`](../PROVENANCE.md) — Apache-2.0 weight digests (`NEDW` v1/v2) and clean-room procedural asset boundary.

## Related

- [NeDO research](Findings-NeDO-Research.md)
- [Soft-body physics](Theory-Soft-Body-Physics.md)
- [Bio-fluids](Theory-Bio-Fluids.md)
- [Skin rendering](Theory-Skin-Rendering.md)
- [Parametric anatomy](Theory-Parametric-Anatomy.md)
- [Guardrails](Findings-Guardrails.md)
