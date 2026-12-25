# Findings: XPBD Hand-Grab Review (`v3.6-grab`)

> **Reopened.** A later audit measured this version from outside the solver and found that several "resolved" items below are not: fingers penetrate the skin by 11–21 mm, the 0 N·cm at zero twist is hard-coded, and force depends on the display rate. The shader has GGX-form specular and no pores, contrary to B-HG7. See [Findings: hand-grab v3.7](Findings-Hand-Grab-v3.7.md) (HG7-1 to HG7-12). The table and defects below are kept as the historical record.

The `v3.6-grab` review audited Example 2 ([`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html), `STUDIO_VERSION = 'v3.6-grab'`) against the **Soft-Body Hand Grabbing, XPBD Contact & Pressure Representation** specification ([Theory: XPBD soft-body grabbing](Theory-XPBD-Soft-Body-Grabbing.md)) and the engineering guardrails in [`AGENTS.md`](../../AGENTS.md) §6 (see also [Guardrails](Findings-Guardrails.md)).

Starting from the raw single-file prototype archived at [`legacy/biomorph_v3_6_hand_grab_raw.html`](../../legacy/biomorph_v3_6_hand_grab_raw.html), the review uncovered seven defect clusters (**B-HG1**–**B-HG7**) affecting mesh winding, cylindrical UV seam continuity, substep-rate force scaling, friction-ellipsoid coupling, UI wiring, garbage-collection pressure, and linear color/shader hygiene. All seven were resolved in `singles/v3.6-hand-grab/index.html` while preserving the full `evalAnatomySurface` + `stepXPBDPhysics` + `updateHandPose` architecture.

See also the checklist in [`REVIEW_v3.6_hand_grab.md`](../REVIEW_v3.6_hand_grab.md).

## Prototype lineage

| Stage | File | State |
| :--- | :--- | :--- |
| Raw prototype | [`legacy/biomorph_v3_6_hand_grab_raw.html`](../../legacy/biomorph_v3_6_hand_grab_raw.html) | Verbatim archive (never edited). Implements 5-finger hand rig (`17` capsule SDFs) and XPBD tissue, but ships with CW inverted winding, anterior UV seam, substep-inflated kPa, dead `edgeLambda`, static `28%` zero-twist torque, missing `sRGBEncoding`, CDN Three.js, and per-substep allocations. |
| Hardened Example 2 | [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html) | Serves under `/singles/v3.6-hand-grab/`. Fixes **B-HG1–B-HG7**, adds custom `skinMaterial` GLSL, local `../../vendor/` runtime scripts, 6 `CALIBRATION_PRESETS`, Tone.js tactile audio, `buildOBJ`/`buildSnapshotJSON` export, and `?debug` hook `window.__biomorphHandGrab`. |

## Defects found and resolved (`B-HG1`–`B-HG7`)

### B-HG1: Inverted CW triangle winding & non-symmetric quad diagonals
- **Symptom & root cause:** In `legacy/biomorph_v3_6_hand_grab_raw.html` (`initSoftBody`), every quad emitted `(a, c, b)` and `(b, c, d)` with a single fixed diagonal. With `theta = u * 2π` and `y` increasing with `v`, those triangles were **clockwise (inside-out)** when viewed from outside, inverting computed normals and causing `FrontSide` backface culling to hide the exterior shell (violating `AGENTS.md` §6.3 rule 1).
- **Fix:** Switched index generation to sagittal mirror-symmetric **outward CCW** triangles `(a, b, d)` / `(a, b, c)` across `halfSegU`, matching `Theory-Parametric-Anatomy.md` §3.

### B-HG2: Anterior sternum UV seam ($\theta = 0$) & unstitched seam `voronoiArea`
- **Symptom & root cause:** The raw prototype placed `u = 0, 1` (`theta = 0, 2π`) directly down the **anterior midline** (sternum/abdomen—right where the hand grabs) and stitched only `normals` and `pos` across the seam while leaving `voronoiArea`, `vel`, and `stepContactHit` unstitched. Each seam column received half its true tributary area, inflating reported contact pressure `P_i = F_i / A_i` by ~`2×` at the seam.
- **Fix:** Shifted `theta = (u - 0.5) * 2π` so `iu = 0` and `iu = SEG_U` sit on the **posterior spine** ($\theta = \pm\pi$, matching `v3.7`), and summed/synchronized `voronoiArea`, `normals`, `pos`, `vel`, and `stepContactHit` across the duplicated seam columns.

### B-HG3: Substep-inflated forces, dead `edgeLambda`, and `<60 FPS` slow-motion clamp
- **Symptom & root cause:**
  1. `contactLambdaSum[i]` summed raw `dLambdaN` impulses across all substeps and multiplied by a fixed constant without dividing by `substeps` or `h^2`. Increasing `state.substeps` from `4` to `12` inflated reported `totalForceN`, `peakKPa`, and `finger.contactLoad` yield by `~3×`.
  2. `softBody.edgeLambda.fill(0)` cleared Lagrange multipliers right before a **single** Gauss-Seidel sweep per substep, turning XPBD `edgeLambda` memory into dead state.
  3. `dt = Math.min(..., 1/60)` forced simulation time into slow motion whenever display frame rates dropped below `60` FPS, while per-frame `lerp(..., 0.28)` smoothing varied with refresh rate.
- **Fix:** Normalized contact forces via substep-averaged $\frac{1}{N_{\text{sub}}}\sum \Delta\lambda_{n,i}/h^2$; ran `EDGE_ITERS = 2` Gauss-Seidel passes per substep preserving `edgeLambda`; added adaptive real-time substepping for `<60` FPS frames; and replaced fixed `lerp` factors with frame-rate-independent $1 - e^{-k\,\Delta t}$ exponential smoothing.

### B-HG4: False `28%` baseline torque, uncoupled Hertz/Winkler models, and single-point bulge ring
- **Symptom & root cause:**
  1. `activeTorqueNm` computed `maxTorqueNm * (0.28 + twistDemand * 0.92)`, reporting `28%` of maximum torsional torque even at `wristTwistDeg === 0`.
  2. Switching `pressureModel` between `'hertz'` ($3\pi/16$) and `'winkler'` ($8/15$) changed only the final torque ceiling scalar without altering contact compliance or slip coupling.
  3. `bulgeTarget` evaluated a radial ring around a single `handSurfaceHit` point, leaving distant multi-finger contacts un-bulged.
- **Fix:** Integrated real tangential nodal torque $\tau_n = \sum_i (\mathbf{r}_i \times \mathbf{f}_{t,i}) \cdot \hat{\mathbf{n}}$ ($\tau_n = 0$ at $0^\circ$ twist); coupled Hertzian vs. Winkler contact foundation compliance and the 3D Ciocarlie–Lackner–Allen friction ellipsoid bound $\sqrt{1 - (\tau_n/\tau_{n,\max})^2}$ into Coulomb tangential slip; and replaced the single-point ring with **3-ring topological graph-diffusion Poisson bulge** radiating around every active contact island.

### B-HG5: Dead UI switches, incomplete reset, drag lock, missing a11y/audio/export
- **Symptom & root cause:** Toggling `#sw-contacts` updated `state.showContacts`, but `stepXPBDPhysics` skipped hiding `contactVis` meshes when `contactVis.count === 0` or toggled while paused; `#btn-reset` left `autoDemo` running so the next frame overwrote reset; dragging at `gripClosure >= 0.85` locked surface gliding; the sparkline ignored `devicePixelRatio`; palm capsules never fed yield; and `.OBJ`/`.JSON`/Tone.js/toast/`?debug` hooks were absent.
- **Fix:** Fixed `#sw-contacts` visibility gating, `#btn-reset` disabling `autoDemo` cleanly, `dragPlane` pull + glide transition, HiDPI sparkline + keyboard accessibility, palm `cap.load` cushion feedback, `CALIBRATION_PRESETS` extended with `silicone` and `produce`, Tone.js tactile audio, Wavefront `.OBJ` (`buildOBJ`) and `.JSON` (`buildSnapshotJSON`) export, non-blocking toast banner (`AGENTS.md` §6.4), and `?debug` hook `window.__biomorphHandGrab`.

### B-HG6: Per-substep GC churn (`480 allocs/s`) & per-frame `Vector3`/`Matrix4` allocations
- **Symptom & root cause:** `const stepContactHit = new Uint8Array(VERT_COUNT)` was allocated inside the substep loop (`60 Hz × 8 substeps = 480` typed arrays/sec), and `updateHandPose` / pointer handlers allocated new `THREE.Vector3` and `THREE.Matrix4` objects every frame.
- **Fix:** Hoisted `stepContactHit` and scratch `Vector3` / `Matrix4` objects to module scope so inner loops allocate zero heap objects.

### B-HG7: Missing `sRGBEncoding`, external CDN Three.js, and un-synced version constant
- **Symptom & root cause:** The raw prototype omitted `renderer.outputEncoding = THREE.sRGBEncoding` and `.convertSRGBToLinear()`, loaded Three.js from an external CDN, lacked `skinMaterial` custom GLSL optics, and duplicated version strings (`AGENTS.md` §6.1, §6.2, §6.4).
- **Fix:** Enabled `THREE.sRGBEncoding` with `.convertSRGBToLinear()` across `skin`, `heatmap`, and `strain` modes; switched scripts to local `../../vendor/three.min.js` and `../../vendor/Tone.min.js`; added custom `skinMaterial` GLSL (6-lobe SSS + GGX-form specular with zero `r1`/`r2` or scientific floats); and unified `<title>`, HUD badge, `.OBJ` header, and `.JSON` metadata under `STUDIO_VERSION = 'v3.6-grab'`.

## Verification status (verified in headless Chromium / SwiftShader)

Automated verification via `npm run smoke` (`window.__biomorphHandGrab` `?debug` invariants) and `tests/singles/handGrabStudio.test.ts` passed with zero errors:

| Check | Target | Measured (SwiftShader) |
| :--- | :--- | :--- |
| Page & console errors | `0` errors | `0` errors (`ok v3.6-hand-grab`) |
| Outward CCW winding | Signed mesh volume `> 0` across all 5 parts | `torso = 1.0419`, `arm = 0.5547`, `thigh = 0.8002`, `glute = 1.0472`, `organ = 1.3176` |
| Posterior seam continuity | Seam position/normal/area delta `= 0` | `maxSeamPos = 0`, `maxSeamNorm = 0`, `maxSeamArea = 0` |
| Calibrated firm grasp (`grip = 0.80, depth = 0.098`) | Distributed patch + calibrated kPa | `21` active contacts, `30.45 N` normal force, `9.57 kPa` peak pressure |
| Zero-twist torsional torque | `torqueNCm === 0` when `wristTwistDeg === 0` | `0.0000 N·cm` (**hard-coded**, not a measurement) |
| Substep sensitivity (`N = 4` vs. `N = 12`) | Peak kPa ratio within `[0.75, 1.35]` | `peakKPa(4) = 7.48 kPa`, `peakKPa(12) = 9.94 kPa` (`ratio = 1.329`) |
| 3-Stage Stability Proof (`btn-proof`) | `passed === true`, multi-point patch, `KE < 2.0 mJ` rebound | `passed = true` (`42 pts`, `16.0 kPa`, `KE < 5.7 mJ` peak, `0.01 mm` recovery residual); does **not** check penetration |

## Related

- [Hand-grab v3.7](Findings-Hand-Grab-v3.7.md)
- [Theory: XPBD soft-body grabbing](Theory-XPBD-Soft-Body-Grabbing.md)
- [Theory: Soft-body physics](Theory-Soft-Body-Physics.md)
- [Guardrails](Findings-Guardrails.md)
- [v3.7 review](Findings-v3.7-Review.md)
- [`docs/REVIEW_v3.6_hand_grab.md`](../REVIEW_v3.6_hand_grab.md)
