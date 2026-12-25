# Theory: XPBD Soft-Body Grabbing, Contact & Pressure Representation

**Summary.** This page covers how BioMorph simulates a hand grabbing soft tissue: compliant XPBD tissue over a bone core, unilateral contact with Coulomb friction, and contact pressure read from the solver's multipliers. Two standalone studios implement it. [`singles/v3.7-hand-grab/`](../../singles/v3.7-hand-grab/index.html) (`v3.7-grab`, current) is described in §6. [`singles/v3.6-hand-grab/`](../../singles/v3.6-hand-grab/index.html) (`v3.6-grab`, previous) is kept for comparison.

> **Corrected after the v3.7 audit.** Earlier revisions of this page contained wrong formulas (Rayleigh scaling, the deviatoric constraint, the Winkler peak ratio), material values their cited sources do not support, and claims the v3.6 code does not meet (non-penetration, zero torque measured at zero twist, two-way coupling). The corrections are marked in place; the evidence is in [Findings: hand-grab v3.7](Findings-Hand-Grab-v3.7.md). Sources not checked against the original text are marked *unverified* here and in [Sources](Sources.md#36-soft-body-grabbing-xpbd-contact--pressure-representation-example-2).

---

## 1. Architectural Foundations: Rigid vs. Soft-to-Soft Grasping

### 1.1 Why Rigid Point-Contact Grasping Fails

In rigid-body contact formulations, two convex or tessellated meshes ideally meet at isolated points or short edges. A few contacts give a small support polygon, so a slight misalignment can lose force closure. Jain and Liu (2011) make this argument for physics-based characters and replace the rigid contact by soft contact. *(Earlier revisions quoted contact counts of 2–4, 8 and 20–45+ as their benchmark. Those numbers are unverified and that paper is about character control, not hand grasping.)*

By contrast, when both the tissue substrate and the fingerpads deform under normal indentation:

1. **Conformational Contact-Patch Growth:** Soft fingerpads flatten laterally while the underlying tissue conforms around the phalanges, expanding the contact patch from isolated points into a distributed area across the palm and phalanges. The number of contact *vertices* depends on the mesh, so v3.7 reports contact area in cm² instead.
2. **Distributed Torsional Traction ($\tau_n$):** A finite non-planar contact patch of effective radius $a_{\text{eff}}$ resists twisting around the surface normal via tangential shear stresses distributed at lever arm $r > 0$. Pure point Coulomb bounds ($\|\mathbf{f}_t\| \le \mu f_n$) possess zero torsional lever arm and therefore permit unresisted spin under wrist rotation.
3. **Penalty-Spring Stiffness Trade-Off:** Explicit penalty springs ($\mathbf{f}_n = k_n d\,\hat{\mathbf{n}}$) force an irreconcilable trade-off: high $k_n$ injects artificial kinetic energy and induces violent elastic bounce or numerical explosion at interactive timesteps, whereas soft $k_n$ permits deep finger-through-flesh interpenetration. Substepped compliant XPBD eases this by coupling constraint compliance $\tilde{\alpha} = \alpha / \Delta t_s^2$ to the inverse nodal masses. It does **not** prevent penetration by itself: that depends on what is tested against what, and on the order of the projections (§6.2).

### 1.2 Five-Solver Paradigm Comparison

| Solver Paradigm | Governing Formulation | Contact & Pressure Fidelity | Frame-Budget Suitability ($16.6\text{ ms}$) | Production Role & BioMorph Mapping |
| :--- | :--- | :--- | :--- | :--- |
| **XPBD (Extended Position-Based Dynamics)** | Primal-dual Gauss-Seidel position projection on compliant constraints $U(\mathbf{x}) = \frac{1}{2}\mathbf{C}^T\boldsymbol{\alpha}^{-1}\mathbf{C}$ with $\tilde{\alpha} = \alpha/\Delta t_s^2$ | Stable at large steps in practice, but accuracy depends on convergence (substeps); nodal normal force follows from $\Delta\lambda_n / \Delta t_s^2$ | **Good** (v3.7: about 6–15 ms per frame at `2K–3.3K` vertices on a slow cloud CPU; not measured on phones) | **`v3.6-grab` and `v3.7-grab` runtime solver** |
| **Projective Dynamics (PD) / Quasi-Newton FEM** | Splits nonlinear elastic energy into local element projections + global sparse linear solve $(\mathbf{M}/\Delta t^2 + \mathbf{L})\mathbf{x} = \mathbf{b}$ | High continuum accuracy for fixed topology; requires matrix refactorization on changing contact active sets | **Moderate** (needs prefactored Cholesky or GPU Jacobi; contact stiffness varies per frame) | UE5 Chaos Flesh & offline-to-realtime anatomical rigs |
| **Non-Smooth Newton with NCP Contact** | Solves nonlinear complementarity problem $\phi_{\text{FB}}(g_n, \lambda_n) = 0$ with exact Signorini–Fichera & Coulomb cone | Exact stick–slip transitions and $r$-factor effective mass balance across stiff/soft interfaces | **Moderate–Hard** (`10–30` Newton/PGS sweeps; suited to robotic benchmarks) | Theoretical reference for Signorini/Coulomb & PneuNet/Tomato benchmarks |
| **Material Point Method (MPM)** | Hybrid Eulerian background grid + Lagrangian material particles carrying deformation gradient $\mathbf{F}_p$ | Native topology change, fracture, cutting, and continuum Cauchy stress $\boldsymbol{\sigma}_p$ | **Heavy** (requires GPU compute for grid transfer at interactive rates) | Surgical cutting & large-strain tissue tearing (CRESSim-MPM, SurRoL) |
| **Regularized Kelvinlets & Mass-Spring Lattice** | Closed-form elastic Green's functions or damped Hookean spring-anchor fields | Smooth visual indentation; lacks unilateral collision manifolds and calibrated contact pressure | **Trivial** (`< 0.5 ms`) | **v3.7 main studio** (`src/physics/softBodySolver.ts` anchor heuristic) |

---

## 2. Continuum Material Modeling, Volumetric Discretization & XPBD Elasticity

### 2.1 Boundary Volumetric Tetrahedralization vs. Surface Bone-Tether Core

In production anatomical rigs (e.g., TetGen / UE5 Chaos Flesh), a closed **exterior skin surface** and a rigid **internal skeletal core** are meshed into a watertight volumetric tetrahedral solid spanning the subcutaneous fat, muscle, and fascia. Interior bone-adjacent tetrahedra receive rigid/pinned boundary weights while superficial adipose layers deform freely.

In [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), BioMorph keeps the parametric $(u, v)$ surface grid (`SEG_U = 46`, `SEG_V = 42`, `VERT_COUNT = 2,021` vertices, zero external mesh dependencies) and models the interior skeleton-to-skin depth envelope via two per-vertex fields computed in `evalAnatomySurface`:

- **`tetherWeight[i]` ($\in [0.04, 0.95]$):** High over bony prominences (sternum, vertebral spinous processes, elbow olecranon, patella, anterior tibial shin, iliac crest, poles) and low over plush compliant regions (pectoral/breast volume, abdomen, glutes, biceps/quadriceps bellies, bio-organ).
- **`maxIndent[i]` ($\in [0.02, 0.125]\text{ m}$):** Subcutaneous flesh thickness above the rigid underlying bone core, enforcing a hard unilateral floor along $-\hat{\mathbf{n}}_{\text{rest}, i}$ so fingers compress soft tissue onto bone without ever inverting the mesh.

Full 3D interior Kuhn-split tetrahedral elements (`TetEnergy`) are reserved for the opt-in Phase 3 (`v3.8`) volumetric NeDO solver ([Cloth & NeDO simulation](Theory-Cloth-Simulation.md#34-volumetric-stable-neo-hookean-tetenergy-opt-in-s8)).

### 2.2 Compliant XPBD Formulation

XPBD (Macklin, Müller, & Chentanez, 2016) derives elastic constraint forces from a quadratic compliance potential:

$$U(\mathbf{x}) = \frac{1}{2}\,\mathbf{C}(\mathbf{x})^T \boldsymbol{\alpha}^{-1}\mathbf{C}(\mathbf{x})$$

where $\mathbf{C}(\mathbf{x})$ is the vector of constraint residuals and $\boldsymbol{\alpha} = \operatorname{diag}(\alpha_1, \alpha_2, \dots)$ is the inverse stiffness (compliance) matrix. Dividing compliance by the squared substep duration $\Delta t_s^2$ yields the time-scaled compliance:

$$\tilde{\boldsymbol{\alpha}} = \frac{\boldsymbol{\alpha}}{\Delta t_s^2}$$

At each Gauss-Seidel constraint sweep within substep $s$, the Lagrange multiplier increment $\Delta\lambda$ and vertex position correction $\Delta\mathbf{x}$ are:

$$\Delta \lambda = \frac{-C(\mathbf{x}) - \tilde{\alpha}\,\lambda}{\nabla C(\mathbf{x}) \cdot \mathbf{M}^{-1}\nabla C(\mathbf{x})^T + \tilde{\alpha}}, \qquad \lambda \leftarrow \lambda + \Delta\lambda, \qquad \Delta \mathbf{x} = \mathbf{M}^{-1}\nabla C(\mathbf{x})^T \Delta \lambda$$

Because $\tilde{\alpha}$ scales inversely with $\Delta t_s^2$, the *converged* solution has the **same elastic stiffness** $E$ at any step size, unlike plain PBD. With a fixed, small number of iterations the result still depends on the step: v3.6 varied by about 30 % between display rates. Taking $n$ substeps with one iteration is more accurate than one step with $n$ iterations (Macklin et al. 2019, *Small Steps in Physics Simulation*).

### 2.3 Global Closed-Surface Pressure Volume Constraint

For enclosed pressurized organs or elastomer cavities (such as the `organ` sphere or closed torso manifold), global incompressibility can be expressed via the signed divergence theorem volume constraint over $N_{\text{tri}}$ outward-wound triangles:

$$C_{\text{vol}}(\mathbf{x}) = \frac{1}{6}\sum_{k=1}^{N_{\text{tri}}}\left(\mathbf{x}_{k_1}\times\mathbf{x}_{k_2}\right)\cdot\mathbf{x}_{k_3} - \kappa V_0$$

where $V_0$ is the rest enclosed volume and $\kappa \ge 1$ is an over-pressure inflation factor. In `singles/v3.6-hand-grab/index.html`, outward CCW triangle winding guarantees positive enclosed volume $V_0 > 0$, while local near-incompressibility ($\nu \in [0, 0.5]$) is approximated by a bulge around the contact zone (Section 4.2). It is a visual approximation, not a volume constraint.

### 2.4 Volumetric Neo-Hookean Tetrahedral Constraints & Rayleigh Dissipation

For full 3D tetrahedral elements with rest shape matrix $D_m \in \mathbb{R}^{3\times 3}$, deformation gradient $\mathbf{F} = D_s D_m^{-1}$, and volume ratio $J = \det(\mathbf{F})$, isotropic linear elasticity maps Young's modulus $E$ and Poisson's ratio $\nu$ to Lamé parameters:

$$\mu = \frac{E}{2(1+\nu)}, \qquad \lambda = \frac{E\nu}{(1+\nu)(1-2\nu)}$$

Two points matter for soft tissue, following Macklin & Müller (2021), *A Constraint-based Formulation of Stable Neo-Hookean Materials*, and the XPBD liver simulator of [PMC12283924](https://doi.org/10.1038/s41598-025-11519-4):

1. **Constraint form.** The deviatoric constraint is
   $$C_D = \sqrt{\operatorname{tr}(\mathbf{F}^T\mathbf{F})}$$
   and the hydrostatic one is $C_H = \det(\mathbf{F}) - \gamma$, with $\gamma = 1 + \mu/\lambda$ for rest stability (Smith et al. 2018), or $C_H = \det(\mathbf{F}) - 1$ in PMC12283924. *Correction: this page used to give $C_D = \sqrt{\operatorname{tr}(\mathbf{F}^T\mathbf{F}) - 3}$. Its gradient $\mathbf{F}/C_D$ is singular at rest ($\mathbf{F} = \mathbf{I}$), the opposite of what was claimed.* PMC12283924 translates the energy so that it stays positive. It does not clamp $J \leftarrow \max(J, \varepsilon_J)$, as stated before.
2. **Rayleigh damping.** The damped update is
   $$\Delta \lambda = \frac{-C(\mathbf{x}) - \tilde{\alpha}\lambda - \gamma_d\,\nabla C \cdot (\mathbf{x} - \mathbf{x}_{\text{prev}})}{(1 + \gamma_d)\,\nabla C \cdot \mathbf{M}^{-1}\nabla C^T + \tilde{\alpha}}, \qquad \gamma_d = \frac{\tilde{\alpha}\tilde{\beta}}{\Delta t_s}, \qquad \tilde{\beta} = \Delta t_s^2\,\beta$$
   *Correction: this page used to give $\tilde{\beta} = \beta / \Delta t_s$. $\gamma_d$ must be dimensionless, which only $\Delta t_s^2 \beta$ satisfies.* For a scalar spring it reduces to $\gamma_d = \alpha\beta/\Delta t_s$. v3.7 uses it with $\alpha\beta = 2\zeta/\omega$. The v3.6 "Rayleigh β" slider is a mass-proportional velocity decay, not this term.

### 2.5 Tissue presets are starting points, not calibration

| Preset | v3.6 $E$, $\nu$ | v3.7 $E$, $\nu$ | What the literature supports |
| :--- | :---: | :---: | :--- |
| `default` | 28 kPa, 0.42 | 28 kPa, 0.42 | A chosen value. In-vivo forearm indentation is usually reported lower, around 4.5–13 kPa (secondary source, unverified). |
| `adipose` | 8 kPa, 0.47 | 8 kPa, 0.47 | Plausible order of magnitude. The cited "Hamlyn 2024" source was not found. |
| `muscle` | 60 kPa, 0.40 | 60 kPa, 0.40 | A chosen value. No verified source. |
| `liver` | 14 kPa, 0.47 | **6 kPa, 0.45** | PMC12283924, Table 1: $E$ = 2.20, 5.86, 6.28 and 36.6 kPa; $\nu$ = 0.4597, 0.4523, 0.4505 and 0.4377. The "10–19 kPa" quoted before is not in that table. |
| `silicone` | 120 kPa, 0.47 | 120 kPa, 0.47 | A chosen value. The cited benchmark modulus was not found. |
| `produce` | 18 kPa, 0.44 | 18 kPa, 0.44 | A chosen value. The cited benchmark modulus was not found. |

*Correction: `10.1007/s10237-024-01862-2` was cited as "Layered Human Skin" and as the calibration of three presets. It is Chen, Sun, Liu, Yip and Yick (2024), a multi-component finite-element model of the breast during running. It does not calibrate a skin-and-muscle indentation modulus for arms, thighs or torso.* Do not use any preset for clinical, ergonomic or product decisions.

---

## 3. Dual-Soft-Body Collision Detection & Frictional Contact Mechanics

### 3.1 Four-Scheme Collision Trade-Off

| Collision Scheme | Contact Query | Strengths | Limitations | Where Used |
| :--- | :--- | :--- | :--- | :--- |
| **Primitive Collider Proxies (Capsules / Spheres)** | Exact analytical point-to-segment distance $O(1)$ per proxy | Zero grid discretization artifacts, smooth $C^1$ outward normal $\hat{\mathbf{n}}$, trivial substep endpoint interpolation | Approximates anatomical phalanges and palm cushions as capsules | **`v3.6-grab`** (17 capsules against vertices only) and **`v3.7-grab`** (21 capsules against vertices, edges and triangles) |
| **Grid-Based MPM** | Particle-to-Eulerian background grid transfer | Automatic self-collision and topology-change handling | Grid resolution limits thin membranes; no explicit surface pressure patch | Offline / GPU surgical cutting |
| **Barycentric Mesh-to-Mesh (VT / EE)** | Closest vertex-triangle and edge-edge pairs via BVH | Exact triangle-manifold fidelity for arbitrary garments | Needs continuous collision detection (CCD) / DAT to stop tunneling | **Phase 3 (`v3.8`)** cloth (`Theory-Cloth-Simulation.md`) |
| **Dual Volumetric SDF Maps** | Querying $\Phi_B(\mathbf{T}_B^{-1}\mathbf{x}_A)$ with BVH interval search | Fast $O(1)$ trilinear SDF lookup even for non-convex meshes; smooth normal $\nabla\Phi_B$ | Requires precomputed or deformed SDF updates on both bodies | Not used in BioMorph (source unverified) |

### 3.2 Dual Volumetric Signed Distance Fields & 17 Analytical Hand Capsules

In dual-soft-body SDF collision (attributed to "Liu et al., GMP 2024", *unverified*), body $A$'s vertex $\mathbf{x}_A$ is transformed into body $B$'s local frame via $\mathbf{x}_A^{\text{local}} = \mathbf{T}_B^{-1}\mathbf{x}_A$. Whenever the signed distance falls below skin margin $\epsilon$:

$$d = -\Phi_B(\mathbf{x}_A^{\text{local}}) + \epsilon > 0, \qquad \hat{\mathbf{n}} = \frac{\nabla\Phi_B(\mathbf{x}_A^{\text{local}})}{\|\nabla\Phi_B(\mathbf{x}_A^{\text{local}})\|}$$

an outward separating displacement acts along $\hat{\mathbf{n}}$, using BVH interval pruning to skip distant regions.

In [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), the articulated right hand is represented by **17 analytical capsule SDFs** (`2` palmar/thenar cushions + `15` phalanges across Thumb, Index, Middle, Ring, and Pinky). Across substep $s \in \{0, \dots, N_{\text{sub}}-1\}$, capsule endpoints $(\mathbf{a}_s, \mathbf{b}_s)$ interpolate linearly between `prevA/prevB` and `a/b` at `frac1 = (s + 1) / substeps`, pass an AABB broad-phase check, project each body vertex onto segment $\overline{\mathbf{a}_s\mathbf{b}_s}$ ($t = \operatorname{clamp}((\mathbf{p}-\mathbf{a}_s)\cdot(\mathbf{b}_s-\mathbf{a}_s)/\|\mathbf{b}_s-\mathbf{a}_s\|^2, 0, 1)$), and evaluate penetration depth $d = r_{\text{cap}} - \|\mathbf{p} - \mathbf{c}\|$. An exterior surface-consistency guard checks $\hat{\mathbf{n}}\cdot\hat{\mathbf{n}}_{\text{rest}} > 0.35$ intended to keep vertices from being pushed behind a capsule axis.

*Correction: it does not prevent it. Only vertices are tested, although the grid spacing (0.05 × 0.065 scene units) is wider than a fingertip radius (0.029), so fingers pass between vertices. Measured on v3.6, the skin is penetrated by 11 to 21 mm in all 20 part × pose combinations (see the [findings](Findings-Hand-Grab-v3.7.md)).*

### 3.3 Signorini–Fichera Complementarity, Coulomb Cone & NCP Formulations

Unilateral non-penetration satisfies the **Signorini–Fichera complementarity condition**:

$$0 \le C_n(\mathbf{x}) \perp \lambda_n \ge 0$$

Meaning either a gap exists ($C_n > 0, \lambda_n = 0$) or contact is closed with compressive normal impulse ($\lambda_n > 0, C_n = 0$). In XPBD, dual-soft compliance divides normal penetration by the combined inverse mass and fingerpad compliance $\tilde{\alpha}_{\text{pad}}$:

$$\Delta \lambda_n = \frac{\min\!\big(d \cdot s_{\text{pad}},\ \dots\big)}{w_i + \tilde{\alpha}_{\text{pad}}}, \qquad \mathbf{x}_i \leftarrow \mathbf{x}_i + w_i\,\Delta\lambda_n\,\hat{\mathbf{n}}$$

Tangential friction enforces the **isotropic Coulomb friction cone** $\|\boldsymbol{\lambda}_t\| \le \mu \lambda_n$:

1. Relative displacement over the substep is $\Delta\mathbf{u} = (\mathbf{x}_i - \mathbf{x}_{\text{prev}, i}) - \Delta\mathbf{c}_{\text{cap}}$ (including rotational wrist-twist motion $\boldsymbol{\omega}_{\text{twist}} \times (\mathbf{x}_i - \mathbf{x}_{\text{hit}})$).
2. Decomposing tangential slip $\Delta\mathbf{u}_t = \Delta\mathbf{u} - (\Delta\mathbf{u}\cdot\hat{\mathbf{n}})\hat{\mathbf{n}}$, static sticking tries to cancel $\Delta\mathbf{u}_t$ completely, clamped to the Coulomb cone $\|\Delta\mathbf{x}_t\| \le \mu\,w_i\,\Delta\lambda_n$ (yielding dynamic slip when exceeded).

*In v3.6 this softened projection resolves only about 15 % of the overlap per substep, and the bone envelope runs after it and pushes skin back into the hand.*

**Minimum-Map vs. Fischer–Burmeister NCP (Macklin et al.; theory only, not used by either studio):** In non-smooth Newton contact solvers, complementarity $0 \le a \perp b \ge 0$ is reformulated as a root-finding problem via either the piecewise-linear **Minimum-Map** $\phi_{\min}(a,b) = \min(a, r b)$ or the smoother **Fischer–Burmeister NCP** function:

$$\phi_{\text{FB}}(a, b) = a + r b - \sqrt{a^2 + (r b)^2}$$

where Macklin et al.'s **$r$-factor scaling** normalizes units between gap $a$ (metres) and impulse $b$ using the local effective Delassus compliance $r \approx (\hat{\mathbf{n}}^T \mathbf{M}^{-1}\hat{\mathbf{n}})$ so Newton steps converge rapidly even across extreme soft-tissue-to-rigid-bone stiffness ratios.

### 3.4 Ciocarlie–Lackner–Allen Adaptive Soft-Finger Friction Ellipsoid

Point Coulomb friction ignores the torsional resistance generated when a compliant fingerpad twists around the surface normal. Following **Ciocarlie, Lackner, & Allen**, coupled tangential force $\mathbf{f}_t$ and normal torsional moment $\tau_n$ obey a 3D convex **friction ellipsoid**:

$$\left(\frac{\|\mathbf{f}_t\|}{\mu F_n}\right)^2 + \left(\frac{\tau_n}{\tau_{n,\max}}\right)^2 \le 1, \qquad \tau_{n,\max} = c_{\text{model}} \, \mu \, F_n \, a_{\text{eff}}$$

Here $a_{\text{eff}} = \sqrt{a b}$ is the geometric mean semi-axis of the local contact ellipse of **one** fingertip contact, and the dimensionless integration constant $c_{\text{model}}$ depends on the pressure profile:

- **Hertzian Parabolic Profile:** $c_{\text{Hertz}} = \frac{3\pi}{16} \approx 0.5890$
- **Winkler Elastic Foundation Profile:** $c_{\text{Winkler}} = \frac{8}{15} \approx 0.5333$

When the user rotates the wrist (`wristTwistDeg`), tangential shear across the active contact patch integrates real nodal torque $\tau_n = \sum_i \mathbf{r}_i \times \mathbf{f}_{t,i} \cdot \hat{\mathbf{n}}$ *(correction: in v3.6 the zero at $0^\circ$ is hard-coded for $|\text{twist}| < 0.5^\circ$, and the reading jumps from 0 to 26.6 N·cm between 0.4° and 0.6°)*. Furthermore, the ellipsoid inequality couples linear drag and wrist twist directly into the tangential slip cap:

$$\eta_{\text{ellipsoid}} = \sqrt{\max\!\Big(0,\; 1 - \Big(\frac{\tau_n}{\tau_{n,\max}}\Big)^2\Big)}$$

so twisting near $\tau_{n,\max}$ actively reduces remaining linear friction capacity and triggers coupled rotational–translational slip.

This bound applies to a single fingertip patch. For a whole hand, most of the torque comes from the distance between fingers. v3.6 applies the formula to the total contact area, which has no theoretical basis. v3.7 drops it and sums $\mu F_i r_i$ over the real contacts around the centre of pressure.

---

## 4. Computing, Representing & Visualizing Contact Pressure

### 4.1 Hertzian vs. Winkler Analytical Contact Pressure

| Model | Pressure Distribution $p(r)$ | Peak-to-Mean Ratio | Torque Coefficient $c_{\text{model}}$ | Behavior in `v3.6-grab` |
| :--- | :--- | :---: | :---: | :--- |
| **Hertzian Elastic Half-Space** | $p(r) = p_0 \sqrt{1 - (r/a)^2}$ | $p_0 = 1.5\,\bar{p}$ | $\frac{3\pi}{16} \approx 0.589$ | Nonlinear depth-hardening gain $\operatorname{clamp}(\sqrt{d / (0.35r)}, 0.45, 1.65)$ dividing $\tilde{\alpha}_{\text{contact}}$; higher torsional torque ceiling |
| **Winkler Elastic Column Foundation** | $p(r) = \frac{E}{h}\,\delta(r)$, parabolic under a sphere | $p_0 = 2.0\,\bar{p}$ (*more* peaked than Hertz, not a flatter plateau as stated before) | $\frac{8}{15} \approx 0.533$ | Substrate-thickness gain $\operatorname{clamp}(0.065 / h_{\text{flesh}}, 0.55, 2.40)$ stiffening shallow-bone regions (`maxIndent`), earlier torsional slip onset |

### 4.2 Four Direct Solver Pressure Extraction Channels

1. **XPBD Lagrange Multipliers (`v3.6-grab` primary channel):**
   With masses in kg, $\Delta\lambda_{n,i}^{(s)}$ has units of $\text{kg}\cdot\text{m}$, and the **substep average** of $\Delta\lambda/\Delta t_s^2$ is the normal force:
   $$F_{n,i} = \frac{1}{N_{\text{sub}}}\sum_{s=1}^{N_{\text{sub}}} \frac{\Delta\lambda_{n,i}^{(s)}}{\Delta t_s^2}, \qquad P_i = \frac{F_{n,i}}{A_i}$$
   where $A_i = \max(\text{voronoiArea}[i], A_{\min})$ is the per-vertex tributary area summed from one-third of each incident rest triangle's area—with **posterior spine seam columns ($i_u = 0$ and $i_u = \text{SEG\_U}$) summed together** so seam vertices never report half-area / double-pressure spikes.
   *Correction: in v3.6 the masses are not in kg. A factor `FORCE_CALIB_SCALE = 0.00365`, about one average vertex mass × 0.34, converts to "newtons", and the result changes with substeps and display rate, so v3.6 forces are not calibrated. v3.7 uses real masses ($\rho$ = 1050 kg/m³ × tributary volume) and needs no factor.*
2. **MPM Grid Momentum Impulses:** $\mathbf{f}_g = \Delta \mathbf{p}_g / \Delta t$ mapped back to surface boundary particles gives spatially smooth stress recovery across arbitrary topological cuts.
3. **Continuum Deformation Gradient ($J = \det\mathbf{F}$ & Cauchy Stress $\boldsymbol{\sigma}$):** Volumetric solvers evaluate $\boldsymbol{\sigma} = \frac{1}{J}\mathbf{P}\mathbf{F}^T$ directly from the first Piola–Kirchhoff tensor $\mathbf{P}$ (planned for Phase 3, `volumetricNedoBody.ts`).
4. **Viscoplastic Surface Stress & 3-Ring Graph-Diffusion Poisson Bulge:**
   Local normal strain $\varepsilon_{n,i} = (\mathbf{x}_i - \mathbf{r}_i)\cdot\hat{\mathbf{n}}_{\text{rest}, i}$ drives inward compression telemetry and a **3-ring topological graph-diffusion Poisson bulge** (`bulgeTarget[i]`). Compressed volume $\Delta V = \sum_{d_n < 0} (-d_n)\,A_i$ is diffused outward across immediate mesh neighbor rings of **each** active contact island (rather than a single global point ring), raising a lateral halo proportional to Poisson's ratio $\nu$. The height is clamped, so it does **not** preserve volume.

### 4.3 Four Real-Time Visual, UI & Haptic Channels

| Channel | Implementation in `singles/v3.6-hand-grab/index.html` | Biomechanical Meaning |
| :--- | :--- | :--- |
| **1. Skin Blanching & Strain/kPa Heatmaps** | Three modes (`skin`, `heatmap`, `strain`) rendered in linear color space (`renderer.outputEncoding = THREE.sRGBEncoding` + `.convertSRGBToLinear()`) | `skin` simulates capillary blanching at high kPa + warm halo flush; `heatmap` plots $0\text{–}52\text{ kPa}$ scientific ramp; `strain` contrasts cyan compression vs. amber Poisson bulge |
| **2. 2D UV Pressure Map (STMPL Concept)** | Indexed `(u, v)` per-vertex `pressureSmooth` buffer exportable via `buildSnapshotJSON()` & live sparkline | Analogous to tactile 2D UV pressure maps (STMPL literature), implemented **100% clean-room** over BioMorph's parametric `(u, v)` cylinder (zero SMPL/SMPL-X/STAR assets) |
| **3. kPa Readout** | HUD displays `Peak kPa`, `Total N`, `Contacts`, `Torque N·cm`, `Kinetic Energy mJ`, `RMS Resid mm`, and qualitative labels | *Correction: the "clinical bands" listed here had no source and did not match the code (1.5 / 14 / 32 kPa). v3.7 marks a single reference: capillary closing pressure, about 32 mmHg = 4.3 kPa (textbook value, original not checked)* |
| **4. Tactile Audio & Slip Triggers** | Tone.js procedural tactile thump & slip/release cues (gated gracefully when `Tone` is active) + `IS SLIPPING` badge | Signals Coulomb cone or friction-ellipsoid slip onset in real time |

---

## 5. Two-Way Skeleton-Flesh Coupling & Grasp Control

Purely kinematic hand animation drives rigid phalanx meshes straight through soft tissue regardless of stiffness, causing mesh inversion and unbounded forces ("kinematic crush"). v3.6 approximates coupling in `updateHandPose`. *Correction: it is one-way. The palm and wrist never react, and the finger yield is a heuristic, not a reaction force. Real two-way coupling is in v3.7 (§6.3).*

1. **Velocity-Capped Target Tracking:** Pointer drags and automated demo/proof trajectories smoothly track `handTargetPos` and `handTargetNormal` under frame-rate-independent exponential smoothing (`1 - Math.exp(-k * dt)`) and speed clamping so sudden cursor jumps never inject shock spikes into XPBD.
2. **Accumulated Normal Reaction Load:** Each substep scatters substep-averaged capsule contact force back onto `cap.load` (including the 2 palm capsules!) and `finger.contactLoad`.
3. **Joint Compliance Yield ($\Delta\theta_{\text{yield}}$):** High tissue reaction forces gently push back finger flexion angles (`curl = clamp(g * w - finger.complianceYield, ...)`). This reduces, but does not avoid, fingers entering the tissue.
4. **Fingerpad & Thenar Cushion Flattening:** Active `cap.load` flattens palmar phalanx pads and the palm's thenar cushion along local $-Z$ while bulging laterally in $(X, Y)$, visually representing dual-soft conformity.

---

## 6. The `v3.7-grab` model

The solver (`createGrabSolver`) is a plain numeric block without DOM or Three.js. Positions are in scene units (1 unit = 0.34 m), masses in kg and time in s. A multiplier $\lambda$ gives the force $\lambda / h^2 \cdot 0.34$ in newtons.

### 6.1 Tissue

- Seam-welded nodes on the `evalAnatomySurface` grid: 60 × 54 on desktop, 48 × 42 on touch devices (`?quality=low|high`).
- Each node is tied to bone by a tissue column of depth $H$ (`maxIndent`): a normal spring with stiffness $E/(1-\nu^2) \cdot A/H$ and a shear spring with $G \cdot A/H$, both stiffening with compression and damped with §2.4's $\gamma_d$.
- Skin edges couple the columns. They are softer in compression, because skin buckles.
- Compression stops at 80 % of $H$ (bone).
- The rest shape **is** the 1 G equilibrium. Only the difference from 1 G acts as a load.
- Bulge returns $2\nu$ of the pressed volume around the contact. It remains an approximation.

### 6.2 Contact that cannot be crossed

1. **Exact primitives.** 21 capsules (15 phalanges, 4 metacarpals, thenar, wrist) are tested against skin vertices, edges and triangles, so a finger cannot fall between vertices.
2. **Contact is solved last** in every substep. Nothing can push skin back into the hand afterwards.
3. **What tissue cannot absorb moves the hand.** When the skin rests on bone, the same contact is solved again with the hand as the only free body.
4. **Bone-to-bone pinch.** As a last resort, the layer kept below 80 % yields, without adding velocity.
5. **Drawn = collided.** Finger meshes use the solver's radii and the same joint function (`jointEuler`).

Friction accumulates over the iterations and is projected onto the Coulomb cone $\|\boldsymbol{\lambda}_t\| \le \mu\lambda_n$, using the relative motion of skin and hand.

**Check and undo.** An iterative solver gives no guarantee under violent motion, and once a finger is inside, "outside" is ambiguous. So each 1/120 s tick ends with an exact overlap test, including fingers that cross a triangle without touching its edges. A tick that ends more than 0.05 mm inside is undone and repeated with finer substeps and 60 % of the hand's strength, up to three times, and then dropped. The strength recovers by 1 % per tick. A hand blocked for more than 0.15 s slips off. The wrist also turns at no more than 5 rad/s. Steady grips never trigger any of this.

### 6.3 Force-limited, two-way hand

The hand has nine degrees of freedom (position, twist, five curls) with real inertia. The user moves a *target*. A critically damped servo pulls the hand towards it, limited by an arm force (45 N by default) and a finger torque (0.5 N·m). Contacts push all nine degrees of freedom back.

Two servo details matter for accuracy:

- **Damp the velocity the hand really has.** A fully implicit damper also resists the motion the contact is about to cancel. It weakens the grip by $(1 + h\omega)^2$, so force depends on the substep.
- **Keep the speed limit out of the force path.** If the actuator impulse $\tau h / I$ exceeds the speed limit, the limit silently removes force. The reflected finger inertia is set so that a full-torque substep stays below it.

### 6.4 Time step

The solver runs fixed ticks of 1/120 s from an accumulator, so results are identical at 24, 60 and 144 fps. Below 24 fps it slows down instead of taking larger steps. If the device cannot keep up, the governor lowers substeps from 10 to a minimum of 6; force changes by at most 12 % (tested).

### 6.5 Limits

- Finger pads are rigid capsules. Only the tissue deforms.
- There is no skin self-collision, and no continuum volume: this is a layer on bone, not a tetrahedral solid.
- Hand size is large relative to the body (inherited from v3.6), so the hand presses against an arm rather than wrapping it.
- Pressure is averaged over one ring of vertices. Finer peaks cannot be resolved.
- Forces are physically consistent but **not validated against measurements** on tissue.

### 6.6 Coupling to the main studio mesh

The Hand tool of the main studio runs this solver on every second row and column of the body mesh (42 × 46 columns of the 84 × 92 grid, [`skinPatch.ts`](../../src/physics/handGrab/skinPatch.ts)). The solver cuts its quads along the same diagonals as the mesh, so the mesh is an exact subdivision of the solver's skin.

Let $\mathbf s$ be a mesh vertex placed on the deformed solver skin, and $\mathbf d$ the difference between the rest shape and the solver's rest skin at that vertex. The drawn position is

$$\mathbf x = \mathbf s + w(g)\,\mathbf d,$$

where $g$ is the distance from $\mathbf s$ to the nearest finger, and $w$ is a smoothstep from 0 at 0.03 to 1 at 0.08 scene units (10 to 27 mm). Next to the hand the drawn skin is therefore the skin the solver keeps clear, and away from it the mesh keeps its full detail.

- **Tissue depth** comes from the compliance of each vertex, up to 40 % of the local limb radius.
- **Gravity** uses the same sagged anchors as the other tools, so changing tool does not move the body.
- **Deformation left by another tool** fades out over a fraction of a second.

---

## 7. Implementation mapping

| Feature | Main studio ([`softBodySolver.ts`](../../src/physics/softBodySolver.ts)) | `v3.6-grab` | `v3.7-grab` | Phase 3 (planned) |
| :--- | :--- | :--- | :--- | :--- |
| **Tissue** | Brush tools: per-vertex spring to anchor + Jacobi shear smoothing. Hand tool: as `v3.7-grab` (§6.6) | XPBD edges + bone tether | XPBD tissue columns to bone + skin edges | Tetrahedral Stable Neo-Hookean lattice |
| **Contact** | Gaussian pointer brush; Hand: as `v3.7-grab` | 17 capsules vs. vertices, soft | 21 capsules vs. vertices, edges and triangles, solved last | DAT separating planes |
| **Penetration** | Hand: under 0.05 mm on the drawn mesh | 11–21 mm | 0.00 mm in the test matrix | To be defined |
| **Hand** | Hand tool, arm and leg only | Kinematic, heuristic finger yield | Dynamic, force-limited, two-way | To be defined |
| **Pressure** | Uncalibrated HUD scalar; Hand: as `v3.7-grab` | Scaled by an arbitrary factor | From multipliers in SI units, not validated experimentally | Barycentric reaction stress |
| **Time step** | Substepped; Hand: fixed 1/120 s ticks | Depends on display rate (about 30 %) | Fixed 1/120 s ticks | Fixed |

---

## Sources

- [Sources](Sources.md#36-soft-body-grabbing-xpbd-contact--pressure-representation-example-2), with the verification status of each reference.
- In-repo: [`singles/v3.7-hand-grab/index.html`](../../singles/v3.7-hand-grab/index.html), [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), [v3.7 findings](Findings-Hand-Grab-v3.7.md), [v3.6 findings](Findings-XPBD-Hand-Grab-Review.md).

## Related

- [Soft-body physics](Theory-Soft-Body-Physics.md)
- [Cloth & NeDO simulation](Theory-Cloth-Simulation.md)
- [Parametric anatomy](Theory-Parametric-Anatomy.md)
- [Skin rendering](Theory-Skin-Rendering.md)
- [Guardrails](Findings-Guardrails.md)
