# Theory: XPBD Soft-Body Grabbing, Contact & Pressure Representation

**Summary.** Rigid point-contact grasping fails on compliant anatomy because rigid bodies neither expand their contact patch under normal load nor sustain distributed torsional traction against wrist twist. Example 2 ([`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), `STUDIO_VERSION = 'v3.6-grab'`) demonstrates a self-contained **Extended Position-Based Dynamics (XPBD)** soft-tissue and articulated 5-finger soft-pad grasping studio. It combines substepped compliant structural/shear constraints and anatomical bone-depth pinning (`evalAnatomySurface`, `stepXPBDPhysics`), 17 substep-interpolated analytical capsule Signed Distance Fields (`handRig.capsules`), Signorini–Fichera unilateral contact with isotropic Coulomb friction cone projection, coupled Hertzian ($3\pi/16$) / Winkler ($8/15$) Ciocarlie–Lackner–Allen friction ellipsoid bounds, two-way finger-joint compliance yield (`updateHandPose`), and real-time physical pressure extraction $P_i = F_{n,i} / A_i$ in kPa from substep-averaged Lagrange multipliers divided by stitched tributary areas (`voronoiArea`).

This page covers the theoretical specification synthesized from the BioMorph soft-body & pressure corpus ([Sources](Sources.md#36-soft-body-grabbing-xpbd-contact--pressure-representation-example-2)), documents exact equations and material tables, and maps honestly what `singles/v3.6-hand-grab/index.html` implements versus [`src/physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts) (`v3.7`) and the planned Phase 3 volumetric tetrahedral NeDO mode ([Cloth & NeDO simulation](Theory-Cloth-Simulation.md)).

---

## 1. Architectural Foundations: Rigid vs. Soft-to-Soft Grasping

### 1.1 Why Rigid Point-Contact Grasping Fails

In rigid-body contact formulations, two convex or tessellated meshes ideally meet at isolated point contacts or minimal edge manifolds. Empirical soft-contact character-control benchmarks (Georgia Tech) show that rigid grasping fluctuates erratically between **$2\text{–}4$ discrete point contacts**—spiking transiently to $\sim 8$ vertices immediately prior to slip and catastrophic grip loss—because any slight orientation mismatch drops support polygons below force closure.

By contrast, when both the tissue substrate and the fingerpads deform under normal indentation:

1. **Conformational Contact-Patch Growth:** Soft fingerpads flatten laterally while the underlying tissue conforms around the phalanges, expanding the contact patch from isolated points into **$20\text{–}45+$ active distributed contact vertices** across the palm, thenar eminence, thumb, and distal phalanges.
2. **Distributed Torsional Traction ($\tau_n$):** A finite non-planar contact patch of effective radius $a_{\text{eff}}$ resists twisting around the surface normal via tangential shear stresses distributed at lever arm $r > 0$. Pure point Coulomb bounds ($\|\mathbf{f}_t\| \le \mu f_n$) possess zero torsional lever arm and therefore permit unresisted spin under wrist rotation.
3. **Penalty-Spring Stiffness Trade-Off:** Explicit penalty springs ($\mathbf{f}_n = k_n d\,\hat{\mathbf{n}}$) force an irreconcilable trade-off: high $k_n$ injects artificial kinetic energy and induces violent elastic bounce or numerical explosion at interactive timesteps, whereas soft $k_n$ permits deep finger-through-flesh interpenetration. Substepped compliant XPBD resolves this by coupling constraint compliance $\tilde{\alpha} = \alpha / \Delta t_s^2$ directly to inverse nodal masses and projecting contact impulses unilaterally without energy injection.

### 1.2 Five-Solver Paradigm Comparison

| Solver Paradigm | Governing Formulation | Contact & Pressure Fidelity | Frame-Budget Suitability ($16.6\text{ ms}$) | Production Role & BioMorph Mapping |
| :--- | :--- | :--- | :--- | :--- |
| **XPBD (Extended Position-Based Dynamics)** | Primal-dual Gauss-Seidel position projection on compliant constraints $U(\mathbf{x}) = \frac{1}{2}\mathbf{C}^T\boldsymbol{\alpha}^{-1}\mathbf{C}$ with $\tilde{\alpha} = \alpha/\Delta t_s^2$ | Unconditional stability; extracts nodal normal force directly from $\Delta\lambda_n / \Delta t_s^2$ | **Excellent** (`4–12` substeps on `2K–5K` verts in `< 3 ms` JS CPU) | **Example 2 (`v3.6-grab`) runtime solver** (`stepXPBDPhysics`) |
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

Because $\tilde{\alpha}$ scales inversely with $\Delta t_s^2$, changing the substep count or frame rate converges to the **same physical elastic stiffness** $E$, avoiding the substep-dependent stiffening inherent to unextended PBD.

### 2.3 Global Closed-Surface Pressure Volume Constraint

For enclosed pressurized organs or elastomer cavities (such as the `organ` sphere or closed torso manifold), global incompressibility can be expressed via the signed divergence theorem volume constraint over $N_{\text{tri}}$ outward-wound triangles:

$$C_{\text{vol}}(\mathbf{x}) = \frac{1}{6}\sum_{k=1}^{N_{\text{tri}}}\left(\mathbf{x}_{k_1}\times\mathbf{x}_{k_2}\right)\cdot\mathbf{x}_{k_3} - \kappa V_0$$

where $V_0$ is the rest enclosed volume and $\kappa \ge 1$ is an over-pressure inflation factor. In `singles/v3.6-hand-grab/index.html`, outward CCW triangle winding guarantees positive enclosed volume $V_0 > 0$, while local near-incompressibility ($\nu \in [0, 0.5]$) is captured through measured inward compressed volume and a 3-ring graph-diffusion Poisson bulge halo around the contact zone (Section 4.2).

### 2.4 Volumetric Neo-Hookean Tetrahedral Constraints & Rayleigh Dissipation

For full 3D tetrahedral elements with rest shape matrix $D_m \in \mathbb{R}^{3\times 3}$, deformation gradient $\mathbf{F} = D_s D_m^{-1}$, and volume ratio $J = \det(\mathbf{F})$, isotropic linear elasticity maps Young's modulus $E$ and Poisson's ratio $\nu$ to Lamé parameters:

$$\mu = \frac{E}{2(1+\nu)}, \qquad \lambda = \frac{E\nu}{(1+\nu)(1-2\nu)}$$

Two key refinements from **Small Step XPBD FEM** (Macklin et al.) and the **Real-Time XPBD Virtual Liver Simulator** (`PMC12283924`) stabilize soft biological tissues under extreme pinch and twist:

1. **Square-Root Energy Formulation (Small Step XPBD FEM):**
   Traditional XPBD solves separate quadratic potentials $U = \frac{1}{2}\alpha^{-1}C^2$ for deviatoric shear $C_D = \sqrt{\operatorname{tr}(\mathbf{F}^T\mathbf{F}) - 3}$ and hydrostatic volume $C_H = J - \gamma$ (where $\gamma = 1 + \mu/\lambda$). Expressing constraints directly as square roots of the Neo-Hookean strain energy densities ensures $\nabla C_D$ and $\nabla C_H$ remain well-conditioned at rest ($\mathbf{F} = \mathbf{I}$) and prevents element collapse under deep compression. In `PMC12283924`, shifting the hydrostatic equilibrium term into the positive half-space ($J \leftarrow \max(J, \varepsilon_J)$ with positive rest offset) prevents inversion singularities during surgical retraction.
2. **Rayleigh Dissipation Parameterization ($\beta$ vs. Uniform $\gamma$ Damping):**
   Per-constraint XPBD Rayleigh damping augments the numerator with $\tilde{\beta}\,\nabla C \cdot (\mathbf{x} - \mathbf{x}_{\text{prev}})$ where $\tilde{\beta} = \beta / \Delta t_s$:
   $$\Delta \lambda = \frac{-C(\mathbf{x}) - \tilde{\alpha}\lambda - \gamma_{\text{damp}}\,\nabla C \cdot (\mathbf{x} - \mathbf{x}_{\text{prev}})}{(1 + \gamma_{\text{damp}})\,\nabla C \cdot \mathbf{M}^{-1}\nabla C^T + \tilde{\alpha}}, \qquad \gamma_{\text{damp}} = \frac{\tilde{\alpha}\tilde{\beta}}{\Delta t_s}$$
   Using distinct $\beta$ values across deviatoric and hydrostatic constraints can cause high-tension shear modes to "melt" or artificially soften during fast grasps; applying a **uniform $\gamma$ damping factor** (paired with explicit exponential Rayleigh velocity decay $e^{-18\zeta h}$ in `stepXPBDPhysics`) yields critically damped viscoelastic rebound without high-tension creep.

### 2.5 Empirical Soft-Tissue & Elastomer Parameters (`CALIBRATION_PRESETS`)

| Biological / Synthetic Material | Literature Source | Measured $E$ (kPa) | Poisson $\nu$ | Biomechanical Role | `v3.6-grab` Preset (`CALIBRATION_PRESETS`) |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Default Anatomical Skin + Subcutis** | Layered Human Skin (`s10237-024-01862-2`) composite | $28\text{ kPa}$ (composite) | $0.42$ | Balanced dermis-over-adipose baseline for torso & limbs | `default` (`stiffnessKPa: 28`, `poisson: 0.42`, `damping: 0.38`, `padCompliance: 0.55`, `frictionMu: 0.75`, `substeps: 8`) |
| **Subcutaneous Adipose Tissue** | Hamlyn Symposium 2024; `s10237-024-01862-2` | $4\text{–}15\text{ kPa}$ | $0.45\text{–}0.48$ | High-compliance breast/belly fat pad with broad lateral bulge | `adipose` (`stiffnessKPa: 8`, `poisson: 0.47`, `damping: 0.42`, `padCompliance: 0.62`, `frictionMu: 0.72`, `substeps: 8`) |
| **Contracted Skeletal Muscle** | Layered Anatomical FEM (`s10237-024-01862-2`) | $50\text{–}75\text{ kPa}$ | $0.38\text{–}0.42$ | Stiffer myofibrillar belly with crisp elastic rebound | `muscle` (`stiffnessKPa: 60`, `poisson: 0.40`, `damping: 0.34`, `padCompliance: 0.48`, `frictionMu: 0.82`, `substeps: 8`) |
| **Human Liver Parenchyma** | Real-Time XPBD Liver (`PMC12283924`) | $10\text{–}19\text{ kPa}$ | $0.45\text{–}0.49$ | Fragile, low-friction, near-incompressible visceral organ benchmark | `liver` (`stiffnessKPa: 14`, `poisson: 0.47`, `damping: 0.45`, `padCompliance: 0.65`, `frictionMu: 0.55`, `substeps: 8`) |
| **Silicone Rubber (PneuNet Gripper)** | Macklin et al. NCP Contact Benchmark | $120\text{–}220\text{ kPa}$ (scaled) | $0.47$ | High-friction elastomer fingerpad & gripper benchmark | `silicone` (`stiffnessKPa: 120`, `poisson: 0.47`, `damping: 0.30`, `padCompliance: 0.40`, `frictionMu: 0.80`, `substeps: 8`) |
| **Deformable Tomato Produce** | Macklin et al. Soft-Grip Benchmark | $15\text{–}45\text{ kPa}$ | $0.44$ | Pressurized thin-skin viscoelastic orb benchmark for grip-slip testing | `produce` (`stiffnessKPa: 18`, `poisson: 0.44`, `damping: 0.40`, `padCompliance: 0.55`, `frictionMu: 0.50`, `substeps: 8`) |

*(Note: Literature also reports Cooper's suspensory ligaments at $\sim 1\text{–}5\text{ MPa}$ tension and stratum corneum / dermis epidermis layers up to $0.1\text{–}2\text{ MPa}$ in-plane; `v3.6-grab` calibrates macroscopic bulk indentation stiffness $E \in [4, 140]\text{ kPa}$ scaled through `edgeCompliance` and `baseTetherCompliance`.)*

---

## 3. Dual-Soft-Body Collision Detection & Frictional Contact Mechanics

### 3.1 Four-Scheme Collision Trade-Off

| Collision Scheme | Contact Query | Strengths | Limitations | Where Used |
| :--- | :--- | :--- | :--- | :--- |
| **Primitive Collider Proxies (Capsules / Spheres)** | Exact analytical point-to-segment distance $O(1)$ per proxy | Zero grid discretization artifacts, smooth $C^1$ outward normal $\hat{\mathbf{n}}$, trivial substep endpoint interpolation | Approximates anatomical phalanges and palm cushions as capsules | **`v3.6-grab`** (`17` capsules in `handRig.capsules`) |
| **Grid-Based MPM** | Particle-to-Eulerian background grid transfer | Automatic self-collision and topology-change handling | Grid resolution limits thin membranes; no explicit surface pressure patch | Offline / GPU surgical cutting |
| **Barycentric Mesh-to-Mesh (VT / EE)** | Closest vertex-triangle and edge-edge pairs via BVH | Exact triangle-manifold fidelity for arbitrary garments | Needs continuous collision detection (CCD) / DAT to stop tunneling | **Phase 3 (`v3.8`)** cloth (`Theory-Cloth-Simulation.md`) |
| **Dual Volumetric SDF Maps** | Querying $\Phi_B(\mathbf{T}_B^{-1}\mathbf{x}_A)$ with BVH interval search | Fast $O(1)$ trilinear SDF lookup even for non-convex meshes; smooth normal $\nabla\Phi_B$ | Requires precomputed or deformed SDF updates on both bodies | Liu et al. (GMP 2024) dual-soft theory |

### 3.2 Dual Volumetric Signed Distance Fields & 17 Analytical Hand Capsules

In dual-soft-body SDF collision (Liu et al., *Graphical Models / GMP 2024*), body $A$'s vertex $\mathbf{x}_A$ is transformed into body $B$'s local frame via $\mathbf{x}_A^{\text{local}} = \mathbf{T}_B^{-1}\mathbf{x}_A$. Whenever the signed distance falls below skin margin $\epsilon$:

$$d = -\Phi_B(\mathbf{x}_A^{\text{local}}) + \epsilon > 0, \qquad \hat{\mathbf{n}} = \frac{\nabla\Phi_B(\mathbf{x}_A^{\text{local}})}{\|\nabla\Phi_B(\mathbf{x}_A^{\text{local}})\|}$$

an outward separating displacement acts along $\hat{\mathbf{n}}$, using BVH interval pruning to skip distant regions.

In [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), the articulated right hand is represented by **17 analytical capsule SDFs** (`2` palmar/thenar cushions + `15` phalanges across Thumb, Index, Middle, Ring, and Pinky). Across substep $s \in \{0, \dots, N_{\text{sub}}-1\}$, capsule endpoints $(\mathbf{a}_s, \mathbf{b}_s)$ interpolate linearly between `prevA/prevB` and `a/b` at `frac1 = (s + 1) / substeps`, pass an AABB broad-phase check, project each body vertex onto segment $\overline{\mathbf{a}_s\mathbf{b}_s}$ ($t = \operatorname{clamp}((\mathbf{p}-\mathbf{a}_s)\cdot(\mathbf{b}_s-\mathbf{a}_s)/\|\mathbf{b}_s-\mathbf{a}_s\|^2, 0, 1)$), and evaluate penetration depth $d = r_{\text{cap}} - \|\mathbf{p} - \mathbf{c}\|$. An exterior surface-consistency guard checks $\hat{\mathbf{n}}\cdot\hat{\mathbf{n}}_{\text{rest}} > 0.35$ so rapid deep presses never push skin vertices behind a capsule axis.

### 3.3 Signorini–Fichera Complementarity, Coulomb Cone & NCP Formulations

Unilateral non-penetration satisfies the **Signorini–Fichera complementarity condition**:

$$0 \le C_n(\mathbf{x}) \perp \lambda_n \ge 0$$

Meaning either a gap exists ($C_n > 0, \lambda_n = 0$) or contact is closed with compressive normal impulse ($\lambda_n > 0, C_n = 0$). In XPBD, dual-soft compliance divides normal penetration by the combined inverse mass and fingerpad compliance $\tilde{\alpha}_{\text{pad}}$:

$$\Delta \lambda_n = \frac{\min\!\big(d \cdot s_{\text{pad}},\ \dots\big)}{w_i + \tilde{\alpha}_{\text{pad}}}, \qquad \mathbf{x}_i \leftarrow \mathbf{x}_i + w_i\,\Delta\lambda_n\,\hat{\mathbf{n}}$$

Tangential friction enforces the **isotropic Coulomb friction cone** $\|\boldsymbol{\lambda}_t\| \le \mu \lambda_n$:

1. Relative displacement over the substep is $\Delta\mathbf{u} = (\mathbf{x}_i - \mathbf{x}_{\text{prev}, i}) - \Delta\mathbf{c}_{\text{cap}}$ (including rotational wrist-twist motion $\boldsymbol{\omega}_{\text{twist}} \times (\mathbf{x}_i - \mathbf{x}_{\text{hit}})$).
2. Decomposing tangential slip $\Delta\mathbf{u}_t = \Delta\mathbf{u} - (\Delta\mathbf{u}\cdot\hat{\mathbf{n}})\hat{\mathbf{n}}$, static sticking tries to cancel $\Delta\mathbf{u}_t$ completely, clamped to the Coulomb cone $\|\Delta\mathbf{x}_t\| \le \mu\,w_i\,\Delta\lambda_n$ (yielding dynamic slip when exceeded).

**Minimum-Map vs. Fischer–Burmeister NCP (Macklin et al.):** In non-smooth Newton contact solvers, complementarity $0 \le a \perp b \ge 0$ is reformulated as a root-finding problem via either the piecewise-linear **Minimum-Map** $\phi_{\min}(a,b) = \min(a, r b)$ or the smoother **Fischer–Burmeister NCP** function:

$$\phi_{\text{FB}}(a, b) = a + r b - \sqrt{a^2 + (r b)^2}$$

where Macklin et al.'s **$r$-factor scaling** normalizes units between gap $a$ (metres) and impulse $b$ using the local effective Delassus compliance $r \approx (\hat{\mathbf{n}}^T \mathbf{M}^{-1}\hat{\mathbf{n}})$ so Newton steps converge rapidly even across extreme soft-tissue-to-rigid-bone stiffness ratios.

### 3.4 Ciocarlie–Lackner–Allen Adaptive Soft-Finger Friction Ellipsoid

Point Coulomb friction ignores the torsional resistance generated when a compliant fingerpad twists around the surface normal. Following **Ciocarlie, Lackner, & Allen**, coupled tangential force $\mathbf{f}_t$ and normal torsional moment $\tau_n$ obey a 3D convex **friction ellipsoid**:

$$\left(\frac{\|\mathbf{f}_t\|}{\mu F_n}\right)^2 + \left(\frac{\tau_n}{\tau_{n,\max}}\right)^2 \le 1, \qquad \tau_{n,\max} = c_{\text{model}} \, \mu \, F_n \, a_{\text{eff}}$$

Here $a_{\text{eff}} = \sqrt{a b}$ is the geometric mean semi-axis of the local contact ellipse computed from a quadratic surface fit of relative principal curvatures $(R', R'')$, and the dimensionless integration constant $c_{\text{model}}$ depends on the pressure profile:

- **Hertzian Parabolic Profile:** $c_{\text{Hertz}} = \frac{3\pi}{16} \approx 0.5890$
- **Winkler Elastic Foundation Profile:** $c_{\text{Winkler}} = \frac{8}{15} \approx 0.5333$

When the user rotates the wrist (`wristTwistDeg`), tangential shear across the active contact patch integrates real nodal torque $\tau_n = \sum_i \mathbf{r}_i \times \mathbf{f}_{t,i} \cdot \hat{\mathbf{n}}$ (zero at $0^\circ$ twist, unlike static proxies). Furthermore, the ellipsoid inequality couples linear drag and wrist twist directly into the tangential slip cap:

$$\eta_{\text{ellipsoid}} = \sqrt{\max\!\Big(0,\; 1 - \Big(\frac{\tau_n}{\tau_{n,\max}}\Big)^2\Big)}$$

so twisting near $\tau_{n,\max}$ actively reduces remaining linear friction capacity and triggers coupled rotational–translational grip slip!

---

## 4. Computing, Representing & Visualizing Contact Pressure

### 4.1 Hertzian vs. Winkler Analytical Contact Pressure

| Model | Pressure Distribution $p(r)$ | Peak-to-Mean Ratio | Torque Coefficient $c_{\text{model}}$ | Behavior in `v3.6-grab` |
| :--- | :--- | :---: | :---: | :--- |
| **Hertzian Elastic Half-Space** | $p(r) = p_0 \sqrt{1 - (r/a)^2}$ | $p_0 = 1.5\,\bar{p}$ | $\frac{3\pi}{16} \approx 0.589$ | Nonlinear depth-hardening gain $\operatorname{clamp}(\sqrt{d / (0.35r)}, 0.45, 1.65)$ dividing $\tilde{\alpha}_{\text{contact}}$; higher torsional torque ceiling |
| **Winkler Elastic Column Foundation** | $p(r) = \frac{E}{h}\,\delta(r)$ | Flatter distributed plateau | $\frac{8}{15} \approx 0.533$ | Substrate-thickness gain $\operatorname{clamp}(0.065 / h_{\text{flesh}}, 0.55, 2.40)$ stiffening shallow-bone regions (`maxIndent`), earlier torsional slip onset |

### 4.2 Four Direct Solver Pressure Extraction Channels

1. **XPBD Lagrange Multipliers (`v3.6-grab` primary channel):**
   Because XPBD impulses $\Delta\lambda_{n,i}^{(s)}$ have units of $\text{kg}\cdot\text{m}$ when scaled by substep time squared, **substep-averaging** gives physical normal force invariant to substep count $N_{\text{sub}}$:
   $$F_{n,i} = \frac{1}{N_{\text{sub}}}\sum_{s=1}^{N_{\text{sub}}} \frac{\Delta\lambda_{n,i}^{(s)}}{\Delta t_s^2}, \qquad P_i = \frac{F_{n,i}}{A_i}$$
   where $A_i = \max(\text{voronoiArea}[i], A_{\min})$ is the per-vertex tributary area summed from one-third of each incident rest triangle's area—with **posterior spine seam columns ($i_u = 0$ and $i_u = \text{SEG\_U}$) summed together** so seam vertices never report half-area / double-pressure spikes.
2. **MPM Grid Momentum Impulses:** $\mathbf{f}_g = \Delta \mathbf{p}_g / \Delta t$ mapped back to surface boundary particles gives spatially smooth stress recovery across arbitrary topological cuts.
3. **Continuum Deformation Gradient ($J = \det\mathbf{F}$ & Cauchy Stress $\boldsymbol{\sigma}$):** Volumetric solvers evaluate $\boldsymbol{\sigma} = \frac{1}{J}\mathbf{P}\mathbf{F}^T$ directly from the first Piola–Kirchhoff tensor $\mathbf{P}$ (used in Phase 3 `volumetricNedoBody.ts`).
4. **Viscoplastic Surface Stress & 3-Ring Graph-Diffusion Poisson Bulge:**
   Local normal strain $\varepsilon_{n,i} = (\mathbf{x}_i - \mathbf{r}_i)\cdot\hat{\mathbf{n}}_{\text{rest}, i}$ drives inward compression telemetry and a **3-ring topological graph-diffusion Poisson bulge** (`bulgeTarget[i]`). Compressed volume $\Delta V = \sum_{d_n < 0} (-d_n)\,A_i$ is diffused outward across immediate mesh neighbor rings of **each** active contact island (rather than a single global point ring), raising a bounded, energy-neutral lateral halo proportional to Poisson's ratio $\nu$.

### 4.3 Four Real-Time Visual, UI & Haptic Channels

| Channel | Implementation in `singles/v3.6-hand-grab/index.html` | Biomechanical Meaning |
| :--- | :--- | :--- |
| **1. Skin Blanching & Strain/kPa Heatmaps** | Three modes (`skin`, `heatmap`, `strain`) rendered in linear color space (`renderer.outputEncoding = THREE.sRGBEncoding` + `.convertSRGBToLinear()`) | `skin` simulates capillary blanching at high kPa + warm halo flush; `heatmap` plots $0\text{–}52\text{ kPa}$ scientific ramp; `strain` contrasts cyan compression vs. amber Poisson bulge |
| **2. 2D UV Pressure Map (STMPL Concept)** | Indexed `(u, v)` per-vertex `pressureSmooth` buffer exportable via `buildSnapshotJSON()` & live sparkline | Analogous to tactile 2D UV pressure maps (STMPL literature), implemented **100% clean-room** over BioMorph's parametric `(u, v)` cylinder (zero SMPL/SMPL-X/STAR assets) |
| **3. Quantitative kPa Readout & Clinical Safety Bands** | HUD displays `Peak kPa`, `Total N`, `Contacts`, `Torque N·cm`, `Kinetic Energy mJ`, `RMS Resid mm`, and clinical tissue bands (`< 15 kPa` gentle touch, `15–35 kPa` firm grasp, `> 40 kPa` clinical/surgical retraction caution) | Enables calibrated ergonomic vs. surgical retraction comparison across `CALIBRATION_PRESETS` |
| **4. Tactile Audio & Slip Triggers** | Tone.js procedural tactile thump & slip/release cues (gated gracefully when `Tone` is active) + `IS SLIPPING` badge | Signals Coulomb cone or friction-ellipsoid slip onset in real time |

---

## 5. Two-Way Skeleton-Flesh Coupling & Grasp Control

Purely kinematic hand animation drives rigid phalanx meshes straight through soft tissue regardless of stiffness, causing mesh inversion and unbounded forces ("kinematic crush"). `singles/v3.6-hand-grab/index.html` implements bidirectional coupling in `updateHandPose`:

1. **Velocity-Capped Target Tracking:** Pointer drags and automated demo/proof trajectories smoothly track `handTargetPos` and `handTargetNormal` under frame-rate-independent exponential smoothing (`1 - Math.exp(-k * dt)`) and speed clamping so sudden cursor jumps never inject shock spikes into XPBD.
2. **Accumulated Normal Reaction Load:** Each substep scatters substep-averaged capsule contact force back onto `cap.load` (including the 2 palm capsules!) and `finger.contactLoad`.
3. **Joint Compliance Yield ($\Delta\theta_{\text{yield}}$):** High tissue reaction forces gently push back finger flexion angles (`curl = clamp(g * w - finger.complianceYield, ...)`), allowing fingers to cradle compliant tissue naturally rather than stabbing through bone cores.
4. **Fingerpad & Thenar Cushion Flattening:** Active `cap.load` flattens palmar phalanx pads and the palm's thenar cushion along local $-Z$ while bulging laterally in $(X, Y)$, visually representing dual-soft conformity.

---

## 6. Implementation Mapping & Honest Boundaries (`v3.6-grab` vs. `src/` vs. Phase 3)

| Feature | `v3.7` Main Studio ([`src/physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts)) | Example 2 (`singles/v3.6-hand-grab/index.html`) | Planned Phase 3 (`v3.8`, [`PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md)) |
| :--- | :--- | :--- | :--- |
| **Tissue Continuum** | Independent per-vertex spring-to-anchor + Jacobi shear smoothing (`#22` substepped) | Substepped XPBD structural + diagonal shear edges (`EDGE_ITERS = 2`, persistent `edgeLambda`) + bone-tether depth floor (`maxIndent`) | Full 3D interior Kuhn-split tetrahedral lattice under Stable Neo-Hookean `TetEnergy` (`volumetricNedoBody.ts`) |
| **Touch / Contact** | Single Gaussian pointer force brush (not a Kelvinlet) | 17 substep-interpolated analytical hand capsule SDFs + Signorini–Fichera normal projection + Coulomb cone + Ciocarlie friction ellipsoid | JointBody DAT separating-plane collision (`VT`/`EE`) between garments and body |
| **Pressure Output** | Uncalibrated HUD scalar (`maxForce * 0.42`) | Physical $P_i = \frac{1}{N_{\text{sub}}}\sum \Delta\lambda_{n,i}/(h^2 A_i)$ in kPa over seam-stitched `voronoiArea` | Barycentric cloth-to-body reaction stress `clothReactionForces` |
| **Poisson Bulge** | Outward rim lift along `+hitNormal` | 3-ring topological graph-diffusion volume-preserving halo around active contact islands | True 3D continuum volume conservation via $J = \det\mathbf{F}$ |
| **Shading & Color** | 6-lobe multipole SSS + Kelemen/Szirmay-Kalos + Voronoi pores (`three@0.128.0`) | Custom `onBeforeCompile` `skinMaterial` + `sRGBEncoding` + linear-converted vertex colors (`skin` blanching / `heatmap` / `strain`) | Unchanged `skinMaterial` + separate `clothMaterial` with Charlie sheen & wet translucency |

---

## Sources

- [Sources](Sources.md) (§3.6: BioMorph NotebookLM Soft-Body Corpus `https://notebooklm.link.google/IjraOVN2YF5r`; Macklin, Müller, & Chentanez 2016 XPBD; Small Step XPBD FEM & Rayleigh damping; `PMC12283924` XPBD Liver; Macklin et al. Non-Smooth Newton NCP; Liu et al. GMP 2024 Dual Volumetric SDF; Ciocarlie, Lackner, & Allen Adaptive Friction Ellipsoid; Georgia Tech soft-contact; UE5 Chaos Flesh; `s10237-024-01862-2`; Hamlyn 2024 Adipose; CRESSim-MPM / SurRoL / STMPL).
- In-repo: [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), [`docs/REVIEW_v3.6_hand_grab.md`](../REVIEW_v3.6_hand_grab.md), [`docs/wiki/Findings-XPBD-Hand-Grab-Review.md`](Findings-XPBD-Hand-Grab-Review.md).

## Related

- [Soft-body physics](Theory-Soft-Body-Physics.md)
- [Cloth & NeDO simulation](Theory-Cloth-Simulation.md)
- [Parametric anatomy](Theory-Parametric-Anatomy.md)
- [Skin rendering](Theory-Skin-Rendering.md)
- [Guardrails](Findings-Guardrails.md)
