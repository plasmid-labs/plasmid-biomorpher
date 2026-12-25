# Theory: Soft-Body Physics

**Summary.** BioMorph 3D deforms its body mesh with a small, deliberately cheap solver, `stepSoftBodyPhysics` in [`src/physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts), wired with [`src/physics/interaction.ts`](../../src/physics/interaction.ts) and [`src/main.ts`](../../src/main.ts) (archived parity baseline: [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html), ~lines 2764–3013). Every vertex of the $(\text{SEG\_U}+1)\times(\text{SEG\_V}+1) = 93 \times 85$ parametric grid is an independent damped spring anchored to its rest position, scaled by a per-vertex compliance. Gravity moves the spring anchor. Poke, Pressure and Grab add Gaussian-weighted forces around the pointer hit. Three position-only correction passes follow the integration: a symmetric Jacobi shear smoothing, an edge-length stretch limit, and a second tether clamp. The solver is a game-physics heuristic. It is not a finite-element or mass-spring model of tissue, and none of its constants are calibrated to measured tissue properties. For the compliant XPBD, 17-capsule SDF hand grasping, friction ellipsoid, and physical kPa pressure solver in Example 2 (`singles/v3.6-hand-grab/index.html`), see [Theory: XPBD soft-body grabbing](Theory-XPBD-Soft-Body-Grabbing.md). This page documents what the v3.7 code does and where its comments claim more than it does.

Approximate line numbers below refer to the archived single-file baseline [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html) at the time of writing.

## 1. Frame structure

`animate()` (about line 4274) clamps the frame time to $[0.001, 0.05]$ s and calls `stepSoftBodyPhysics(dt)` once per frame, then `updateBioFluids(dt)`.

Since #22 the frame's `dt` is split into $n = \lceil dt / 0.024\rceil$ equal substeps ($n\ge1$), so each step is at most 24 ms and simulated time tracks wall time down to 20 fps. At 60 fps $n=1$ and the step is unchanged.

Order of operations per substep (`softBodySubstep`):

1. **Pass 1** (per vertex): spring, gravity anchor shift, touch force, midline contact, damped velocity update, velocity cap, position update, max-strain tether.
2. **Pass 2**: symmetric Jacobi shear smoothing, then seam column synchronisation.
3. **Edge-length constraint**: `EDGE_ITERATIONS = 2` Jacobi passes, each followed by seam re-sync.
4. **Tether re-clamp** (post-smoothing).
Once per frame, after the substeps: `geometry.attributes.position.needsUpdate`, `stitchSeamNormals()`, heatmap colours and the HUD peaks (maximum over substeps). Stages 1-4 all run per substep, so every substep ends constrained and mirror exact.

## 2. Per-vertex spring to the rest pose

For vertex $i$ with compliance $c_i$ (`complianceArr[idx]`, produced by the morphology evaluator from fat, age and region terms), rest position $\mathbf r_i$ (`restPos`) and current position $\mathbf p_i$:

$$k_i = \frac{3.8\,S}{\max(0.35,\ c_i)}\qquad(\texttt{localK}, \text{line 2805})$$

where $S$ is the Tissue Stiffness slider (`state.physics.stiffness`, range 6-90, default 28). The restoring force is

$$\mathbf f_i = -k_i\,(\mathbf p_i - \mathbf r_i').$$

Soft regions (large $c_i$) get a lower $k_i$. The floor $\max(0.35, c_i)$ stops very stiff regions (small $c_i$) from getting an unbounded gain, so $k_i \le 3.8\,S/0.35$.

The spring is a plain anchor to the rest pose. There are **no neighbour springs** between vertices. Inter-vertex coupling comes only from the shear smoothing (section 6) and the edge-length limit (section 8). The section banner, "Kelvinlet Touch + Structural Springs" (line 2717), overstates this: there are no structural springs.

**The stiffness slider is a unitless spring gain.** Before issue #12 its label read as kPa. The fix (commit 555d3ae) changed only the label to "Tissue Stiffness (spring gain)". The solver and the meaning of saved settings did not change. $3.8\,S$ multiplies a displacement in scene units to give an acceleration (the solver uses unit mass), so it has units of $\text{s}^{-2}$, not pressure.

## 3. Gravity sag relative to the 1 G rest pose

The Gravity slider $G$ (`state.physics.gravity`, 0.0-2.5, default 1.0) does not apply a force. It shifts the spring anchor vertically:

$$\mathbf r_i' = \mathbf r_i - \big(0,\ (G-1)\cdot 0.022\cdot c_i,\ 0\big)\qquad(\texttt{softGravSag()}, \texttt{softAnchorY()})$$

At $G=1$ there is no offset, so the authored rest pose is the 1 G pose. At $G=2.5$ the anchor drops by $0.033\,c_i$ scene units. At $G=0$ it rises by $0.022\,c_i$. The offset scales with compliance, so soft tissue sags more than stiff tissue. The equilibrium shift is independent of $S$, because the anchor moves rather than the force growing.

The shear smoothing and the edge-length rest vectors are measured from this anchor too, so the anchor pose is an exact fixed point of the whole step (#21).

The same $G$ also drives the droplet solver, where it sets surface-flow speed and the overhang-detach gate (see [Theory-Bio-Fluids](Theory-Bio-Fluids.md)).

## 4. Damping and velocity cap

Velocity is updated as semi-implicit Euler followed by an exponential decay (line 2857):

$$\mathbf v \leftarrow \big(\mathbf v + \mathbf f\,\Delta t\big)\,e^{-14\,\zeta\,\Delta t}$$

with $\zeta$ the Damping slider (`state.physics.damping`, 0.05-0.85, default 0.24). The decay is applied after the force is added. The new velocity is then clamped:

$$\|\mathbf v\| > 4.5 \;\Rightarrow\; \mathbf v \leftarrow 4.5\,\mathbf v/\|\mathbf v\|\qquad(\text{line 2864}).$$

The position update is $\mathbf p \leftarrow \mathbf p + \mathbf v\,\Delta t$.

**What "ζ" is.** The slider label is "Viscoelastic Damping (ζ)", but the quantity is not a classical damping ratio. The continuous equivalent of the update is $\ddot x = -k x - c\,\dot x$ with $c = 14\,\zeta$. The classical damping ratio of that oscillator is $c/(2\sqrt k) = 7\zeta/\sqrt k$. At the defaults ($S=28$, $c_i=1$) this is $k = 106.4$ and $7(0.24)/\sqrt{106.4} \approx 0.16$, an underdamped response. At $\zeta = 0.85$ it is about 0.58, so **the slider never reaches critical damping for $c_i \ge 0.35$ at the default stiffness**. The "Overdamped" end label is therefore loose. Stiffer settings are even less damped for the same slider value.

## 5. Touch force models

This section covers the brush tools. While the **Hand** tool is selected (arm and leg), this solver does not run: see [XPBD soft-body grabbing §6.6](Theory-XPBD-Soft-Body-Grabbing.md#66-coupling-to-the-main-studio-mesh).

Pointer events fill the `interaction` object. `pointerdown` raycasts the body mesh and stores `hitPoint`, `hitNormal` (the hit **face** normal, normalised) and, for Grab, `grabStartPoint`, `grabTargetPoint` and a camera-facing `grabPlane`. For Poke and Pressure, `pointermove` re-raycasts and updates `hitPoint` and `hitNormal`. For Grab, it intersects the ray with `grabPlane` to move `grabTargetPoint`, and `hitPoint` stays at the press location. Touch is active when `interaction.active && state.tool !== 'orbit'`. Two-finger gestures cancel the touch (`activePointers.size === 2`).

For a vertex at distance $d$ from the hit point and with $R$ the Touch Contact Radius slider, forces apply only if $d^2 < 2.4\,R^2$ (that is, $d < 1.55\,R$). Two radial weights are computed (lines 2818-2819):

$$w = \exp\!\Big(-\frac{d^2}{0.68\,R^2}\Big),\qquad
\rho = \exp\!\Big(-\frac{(d - 0.85\,R)^2}{0.28\,R^2}\Big).$$

Here $w$ is a Gaussian with $\sigma \approx 0.58\,R$, and $\rho$ is a Gaussian ring peaking at $d = 0.85R$ with $\sigma \approx 0.37\,R$. With $F$ the Applied Force slider and $\hat{\mathbf n}$ the hit normal, the effective compliance factor is $e_i = 0.45 + 0.95\,c_i$.

| Tool | Force added to vertex | Code |
| :--- | :--- | :--- |
| Poke | $-\hat{\mathbf n}\;P\,w$ with $P = 21\,F\,e_i$ | line 2823 |
| Pressure | the same with $P = 32\,F\,e_i$ | line 2823 |
| Grab | $+\,(\mathbf t - \mathbf s)\;52\,F\,e_i\,w$, where $\mathbf s$ is `grabStartPoint` and $\mathbf t$ is `grabTargetPoint` | line 2835 |

The Poisson bulge for Poke and Pressure is

$$\mathbf f_{\text{bulge}} = +\hat{\mathbf n}\; P\,\nu\,0.36\,\rho,$$

where $\nu$ is the Poisson slider (`state.physics.poisson`, 0.0-0.5, default 0.48). Note that $P$ here does not include $w$.

### Is it a Kelvinlet?

**No.** The code banner and the REPO_BOOTSTRAP planning notes ("Kelvinlet touch forces", `softBodySolver.ts`) use the word Kelvinlet. The implemented falloff is a **Gaussian** in distance, plus a Gaussian ring. A Kelvinlet is the closed-form Green's-function response of an elastic solid to a point load, with algebraic (not Gaussian) decay, and it would involve the elastic constants (a shear modulus and Poisson ratio) in the displacement field. The code evaluates none of that. It adds a force to each vertex's spring-damper and lets the per-vertex spring determine the displacement. The Kelvinlet name is best read as inspiration for "a localised, smooth, radially decaying brush". The sources in REPO_BOOTSTRAP section 3 do not include a Kelvinlet reference, so none is cited here.

### Honest limits of the models

- Poke and Pressure share the same shape. Pressure is Poke with a gain of $32/21 \approx 1.52$. It is not a distributed or sustained pressure model.
- **The Poisson term is a normal-direction lift, not a lateral flow.** The code comment says "Volume-preserving lateral Poisson bulge around indentation rim". The force is along $+\hat{\mathbf n}$ (outward, opposite to the push), weighted by a ring. Nothing measures or conserves volume, and the push and bulge forces are not balanced. At $\nu=0$ the bulge vanishes. At the default $\nu=0.48$ its peak force is $0.17\,P$.
- At the cutoff $d^2 = 2.4R^2$ the weight $w = e^{-3.53} \approx 0.03$, so the cutoff is a small step rather than a smooth fade.
- Grab is a spring-like pull. Its force is proportional to the dragged displacement $\mathbf t - \mathbf s$, not a position constraint. With the vertex spring this gives an equilibrium displacement of $\approx 52\,F\,e_i\,w\,c_i/(3.8\,S)\cdot(\mathbf t-\mathbf s)$ (for $c_i \ge 0.35$), which is less than the pointer drag at default settings.
- The "pressure" HUD value is `lerp(peakPressureKPa, maxForce*0.42, 0.25)` (line 3012) and the displacement value is `maxDisp*1000`. The kPa label has no physical calibration. Displacement is in millimetres only if scene units are metres, which the Radius slider label ("m") assumes.

### Midline contact

For breast vertices (`chestSideArr` is $\pm1$), a one-sided penalty keeps the two sides from interpenetrating at the centre line $x_c$ = `chestOffsetX * girth`:

$$b = \min(0.0035,\ 0.85\,|r_x - x_c|),\qquad s = (p_x - x_c)\,\sigma,\qquad
\text{if } s<b:\ f_x \mathrel{+}= \sigma\,(b-s)\,220,\ \ f_z \mathrel{+}= (b-s)\,65$$

with $\sigma = \pm 1$ the side flag (lines 2844-2855). It is mirror-symmetric by construction.

## 6. Max-strain tether

After the position update, each vertex is projected back into a ball around its anchor (line 2884):

$$L_i = 0.145\,(0.65 + 0.55\,c_i),\qquad
\text{if } \|\mathbf p - \mathbf r'\| > L_i:\ \mathbf p \leftarrow \mathbf r' + L_i\,\frac{\mathbf p-\mathbf r'}{\|\mathbf p-\mathbf r'\|}.$$

For compliance 0.1 to 1.35 this is a limit of roughly 0.10 to 0.20 scene units. The tether guarantees that no vertex runs away, which is what prevents "tearing the mesh inside-out" in the code comment. It is a position clamp only: the **velocity is not modified**, so a vertex pinned on the boundary keeps its outward velocity until the spring reverses it.

## 7. Symmetric Jacobi shear smoothing (Pass 2) and L/R symmetry

For interior rings $j = 1,\dots,\text{SEG\_U}-1$ and all columns $i = 0,\dots,\text{SEG\_V}-1$ (wrapping in $i$), the displacement from rest is smoothed toward the mean of its four grid neighbours (lines 2899-2921):

$$\mathbf d_i = \mathbf p_i - \mathbf r_i\ (\texttt{dispBuf}),\qquad
\mathbf p_i \leftarrow \mathbf r_i + \mathbf d_i + \alpha\Big(\tfrac14\sum_{n\in\{L,R,U,D\}}\mathbf d_n - \mathbf d_i\Big),\quad \alpha = 0.16.$$

The poles ($j=0$, $j=\text{SEG\_U}$) are not smoothed. The smoothing acts on positions only; velocities are not touched.

**Why order independence matters.** All $\mathbf d_n$ are read from the frozen copy `dispBuf`, taken before any vertex is written. That is a Jacobi update. A Gauss-Seidel sweep that wrote `positions` in place would read already-updated neighbours on one side (for example column $i-1$) and not-yet-updated ones on the other (column $i+1$), which introduces a left-to-right bias. The body is mirror symmetric under $i \mapsto \text{SEG\_V}-i$ with $x \mapsto -x$. The Jacobi stencil update treats left and right neighbours identically ($\tfrac14(\mathbf d_L+\mathbf d_R+\dots)$), so it commutes with the mirror map. The sweep order cannot matter, because nothing is overwritten while it is read. This is the v3.4 fix listed in REPO_BOOTSTRAP section 2. The smoke test checks idle-physics mirror error (`mirrorErr(positions) <= 1e-5`) and REVIEW_v3.7 records an idle result of 0 after 120 steps. Pointer input is not symmetric, so the invariant covers the idle and symmetric-input cases only.

**Seam synchronisation.** Column $i=\text{SEG\_V}$ duplicates column $i=0$ (the closing column of the cylindrical UV seam on the posterior spine). Pass 2 updates only columns $0..\text{SEG\_V}-1$ and then copies position **and velocity** of column 0 into column $\text{SEG\_V}$ for each ring. The edge-constraint pass copies position again after every iteration (section 8).

## 8. Edge-length constraint (PR #17, issue #15)

The per-vertex tether bounds displacement but not the stretch of an edge between two vertices with different tethers. After Pass 2, `EDGE_ITERATIONS = 2` Jacobi passes enforce a maximum stretch of `EDGE_MAX_STRETCH = 2.5` times each edge's rest length (lines 1557-1558, 2931-2982). For each horizontal edge (wrapping in $i$) and vertical edge $(a,b)$ with rest length $\ell_0 = \|\mathbf r_b - \mathbf r_a\|$ (edges with $\ell_0 < 10^{-6}$, such as those at the poles, are skipped) and current vector $\mathbf e = \mathbf p_b - \mathbf p_a$, $\ell=\|\mathbf e\|$:

$$\text{if } \ell > 2.5\,\ell_0:\quad \mathbf p_a \mathrel{+}= \mathbf e\,\frac{\ell-2.5\ell_0}{2\ell},\quad
\mathbf p_b \mathrel{-}= \mathbf e\,\frac{\ell-2.5\ell_0}{2\ell}.$$

The corrections are accumulated in `edgeCorrBuf` and applied together after the loop over edges, so the order of edges cannot affect the result and mirror symmetry stays exact. This is the same argument as in section 7. A vertex on several over-stretched edges receives the **sum** of their corrections. Two iterations do not guarantee that every edge ends within the limit, but they bring it close to it.

Reported effect (PR #17; check `scripts/checks/grab-edge-stretch.mjs`): with an extreme synthetic Grab (stiffness 6, force 2, radius 0.55), the maximum edge stretch fell from 3.65x to 2.50x rest length, with 0 edges above the 3x test limit. The same check requires a mirror error below $10^{-5}$.

## 9. Post-smoothing tether re-clamp (PR #16)

The shear blend mixes neighbours' displacements, so a vertex next to a more compliant (longer-tethered) neighbour could end a few percent beyond its own tether $L_i$. The same tether projection is applied again at the end of the step (lines 2984-3003), using the same anchor $\mathbf r'$ and limit $L_i$. The commit message for PR #16 reports the overshoot before the fix as up to about 4 % measured and a bound of about 9 %. After the clamp, the displacement limit holds exactly **at the moment of the clamp**.

Limits:

- The re-clamp runs **after** the edge constraint. It can only move vertices toward their anchors, which usually relaxes stretched edges. It does not re-verify the edge limit.
- The re-clamp does not re-sync the seam column explicitly. Columns 0 and $\text{SEG\_V}$ have identical positions and rest data at that point, so the same arithmetic gives identical results.
- None of Pass 2, the edge constraint or the re-clamp touch velocities (no position-based-dynamics velocity update). They remove displacement but not the momentum behind it.

## 10. Impulse wave and Settle

`applyBiomechPulse()` adds a velocity impulse directly to every vertex with $c_i \ge 0.18$. With $m = 0.52\,F$, $\Delta x = r_x - x_c$ ($x_c$ = chest centre line, `chestOffsetX`·girth) and $\text{wave} = \sin(9\,r_y + 6\,|\Delta x|)$:

$$\Delta v_x = \operatorname{sgn}(\Delta x)\,0.12\,c\,m\,\text{wave},\quad
\Delta v_y = -0.68\,c\,m,\quad
\Delta v_z = 0.35\,c\,m\,(0.5+0.5\,\text{wave}).$$

Since #20 the scalar terms depend on $|\Delta x|$ and the lateral term is odd (zero on the centre line), so the impulse is mirror symmetric at asymmetry 0 and offset 0.

`settleSoftTissue()` places every vertex at the solver's anchor $\mathbf r'$ (same helper as the solver, section 3) and zeroes all velocities, so idle steps afterwards move nothing at any gravity (#21).

## 11. Slider map

| Slider (UI label) | State field | Range / default | Term in the solver |
| :--- | :--- | :--- | :--- |
| Tissue Stiffness (spring gain) | `physics.stiffness` $S$ | 6-90 / 28 | $k_i = 3.8\,S/\max(0.35, c_i)$; also pitch of the touch audio |
| Viscoelastic Damping (ζ) | `physics.damping` $\zeta$ | 0.05-0.85 / 0.24 | velocity decay $e^{-14\zeta\Delta t}$ per step |
| Volume Bulge (Poisson Ratio ν) | `physics.poisson` $\nu$ | 0-0.5 / 0.48 | amplitude of the rim lift $P\,\nu\,0.36\,\rho$ |
| Gravity & Soft-Tissue Sag | `physics.gravity` $G$ | 0-2.5 / 1.0 | anchor shift $(G-1)\,0.022\,c_i$; also droplet gravity and the detach gate |
| Touch Contact Radius | `physics.radius` $R$ | 0.10-0.55 / 0.25 | $w$, $\rho$, cutoff $d^2<2.4R^2$, reticle size $3.6R$ |
| Applied Force / Pressure Gain | `physics.force` $F$ | 0.20-2.00 / 0.65 | factor in $P$ and in the Grab pull; impulse $m = 0.52\,F$; touch audio level |
| Test Impulse Wave (button) | - | - | `applyBiomechPulse()` |
| Settle Tissue (button) | - | - | `settleSoftTissue()` |

Soft-body presets (line 3800 onward) set these six fields together.

## 12. Planned Phase 3 (`v3.8`) cloth reaction & volumetric NeDO mode

> **Planned specification (not yet in `src/`):** See [Theory-Cloth-Simulation](Theory-Cloth-Simulation.md) and [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md).

1. **Two-way cloth reaction forces (`coupling.ts`):** Equal-and-opposite barycentric contact pressure and Coulomb friction forces $-\beta_m\mathbf{F}_c$ from simulated garments scatter into `clothReactionForces` (`VERT_COUNT * 3`), which Pass 1 of `stepSoftBodyPhysics()` adds to compliant tissue (`compliance[idx]`) so tight garments physically support, lift, and compress breast/adipose tissue and illuminate Stress Map (`heatmap`) colors.
2. **Opt-in volumetric tetrahedral NeDO (`volumetricNedoBody.ts`):** Selecting `physics.solverMode = 'nedo-volumetric'` replaces the per-vertex spring-anchor heuristic above with a procedural Kuhn-split radial tetrahedral lattice driven by the `113,574`-parameter NeDO GNN under Stable Neo-Hookean `TetEnergy`, providing a true 3D continuum, physical gravitational body forces (replacing `softAnchorY`), volume-conserving Poisson lateral bulge, and Joint DAT coupling with cloth.

## Where comments or docs say more than the code does

- "Kelvinlet Touch" (archived `singles/v3.7-single/index.html` line 2717, `REPO_BOOTSTRAP` planned `softBodySolver.ts`): the falloff is Gaussian. Removed in [`src/physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts) during Phase 2 S3 (`singles/v3.7-single/index.html` kept for parity).
- "Volume-preserving lateral Poisson bulge" (archived line 2827): the force is along the hit normal, and volume is not tracked. Reworded to `"Outward Poisson rim bulge heuristic along +hitNormal"` in `softBodySolver.ts`.
- "Structural Springs" (archived line 2717): there are no neighbour springs. Removed in `softBodySolver.ts` during S3.
- Slider "ζ": not a classical damping ratio (section 4).
- `subDt` (resolved in `#22` / B4): pre-#22 v3.7 used a single `min(dt, 0.024)` step per frame; `stepSoftBodyPhysics` now divides `dt` into $n = \lceil dt / 0.024 \rceil$ equal substeps as documented in Section 1.
- HUD "kPa": `softBodySolver.ts` documents `peakPressureKPa` as an uncalibrated force metric; user-visible `"kPa"` HUD relabeling in [`src/main.ts`](../../src/main.ts) was deferred out of the zero-behaviour-change Phase 2 swap.

## Sources

- [Sources](Sources.md). The soft-body solver is a heuristic and cites no external source. The only items from REPO_BOOTSTRAP section 3 it touches are the project's own v3.4 symmetry requirement (REPO_BOOTSTRAP section 2) and the bilateral-symmetry approach it describes.
- In-repo: [`src/physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts), [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html), [`docs/REVIEW_v3.7.md`](../REVIEW_v3.7.md), `scripts/checks/grab-edge-stretch.mjs`, `tests/physics/solverChecks.test.ts`, commit messages of PR #16 and PR #17, issue #12.

## Related

- [Theory-XPBD-Soft-Body-Grabbing](Theory-XPBD-Soft-Body-Grabbing.md)
- [Theory-Cloth-Simulation](Theory-Cloth-Simulation.md)
- [Findings-NeDO-Research](Findings-NeDO-Research.md)
- [Theory-Skin-Rendering](Theory-Skin-Rendering.md)
- [Theory-Parametric-Anatomy](Theory-Parametric-Anatomy.md)
- [Findings-Guardrails](Findings-Guardrails.md)
