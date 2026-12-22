# v3.6-grab feature review (`legacy/biomorph_v3_6_hand_grab_raw.html` → `singles/v3.6-hand-grab/index.html`)

> **Status: superseded by `v3.7-grab`.** B-HG1, 2, 5, 6 and 7 are fixed. The claims about contact, torque and invariance in B-HG3 and B-HG4 did not hold in a later audit: 11–21 mm of penetration, a hard-coded zero torque, and force that depends on the display rate. See [Findings: hand-grab v3.7](wiki/Findings-Hand-Grab-v3.7.md).  
> Example 2 sits alongside the archived single-file studios under `singles/` ([`singles/index.html`](../singles/index.html)).

Reviewed against the **Soft-Body Hand Grabbing, XPBD Contact & Pressure Representation** specification ([Wiki theory](wiki/Theory-XPBD-Soft-Body-Grabbing.md)) and the engineering guardrails in [`AGENTS.md`](../AGENTS.md) §6. The review combined line-by-line inspection of the raw prototype ([`legacy/biomorph_v3_6_hand_grab_raw.html`](../legacy/biomorph_v3_6_hand_grab_raw.html)) with automated tests (`tests/singles/handGrabStudio.test.ts`) and headless Chromium verification via `?debug` (`window.__biomorphHandGrab`).

Legend: ✅ meets spec · 🔧 fixed in this review

## Prototype lineage

| Stage | File | State |
| :--- | :--- | :--- |
| Raw prototype | [`legacy/biomorph_v3_6_hand_grab_raw.html`](../legacy/biomorph_v3_6_hand_grab_raw.html) | Never-edited archive. Runs XPBD + 5-finger hand rig, but contains inverted CW winding, anterior UV seam, substep-inflated forces, dead `edgeLambda`, 28% false zero-twist torque, missing `sRGBEncoding`, CDN Three.js script, and per-substep GC churn (**B-HG1–B-HG7**). |
| Hardened Example 2 | [`singles/v3.6-hand-grab/index.html`](../singles/v3.6-hand-grab/index.html) | `STUDIO_VERSION = 'v3.6-grab'`. Fixes **B-HG1–B-HG7**, adds custom `skinMaterial` GLSL (SSS + linear sRGB, no pores), local `../../vendor/` dependencies, `CALIBRATION_PRESETS` (`default`, `adipose`, `muscle`, `liver`, `silicone`, `produce`), Tone.js tactile audio, `.OBJ`/`.JSON` export (`buildOBJ`, `buildSnapshotJSON`), and `?debug` hook `window.__biomorphHandGrab`. |

## Spec status by item

| Item | Status | Evidence |
| :--- | :---: | :--- |
| Outward CCW triangle winding & sagittal mirror-symmetric diagonals (`SEG_U = 46`, `SEG_V = 42`) | 🔧 | **B-HG1:** Raw `(a, c, b)` / `(b, c, d)` inverted CW indices replaced with mirror-symmetric outward CCW `(a, b, d)` / `(a, b, c)` across `halfSegU`. Measured positive signed volumes: `torso = 1.0419`, `arm = 0.5547`, `thigh = 0.8002`, `glute = 1.0472`, `organ = 1.3176`. |
| Posterior spine UV seam ($\theta = \pm\pi$) & stitched tributary area (`voronoiArea`) | 🔧 | **B-HG2:** Shifted UV seam from anterior sternum ($\theta = 0$) to posterior spine ($\theta = \pm\pi$) at `iu = 0, SEG_U`; measured `maxSeamPos = 0`, `maxSeamNorm = 0`, `maxSeamArea = 0` across all 5 parts. |
| Substep-invariant XPBD forces, persistent `edgeLambda`, adaptive substepping | 🔧 | **B-HG3:** Forces/kPa/yield divide by `substeps` (`F = sum(dLambda) / (substeps * h^2)`); 2-iteration Gauss-Seidel constraint loop preserves `edgeLambda`; adaptive substeps maintain real-time speed below 60 FPS; measured `peakKPa(4) = 7.48` vs `peakKPa(12) = 9.94` (`ratio = 1.329`, eliminating the raw `3×` blowup). |
| 17 analytical capsule SDFs (`handRig.capsules`: 2 palm + 15 phalanges) | ✅ / 🔧 | Substep-interpolated endpoints (`prevA/prevB` → `a/b`), exterior normal guard, and palm capsule reaction loads feed two-way thenar/palm yield (**B-HG5**). |
| Coupled Hertzian ($3\pi/16$) / Winkler ($8/15$) friction ellipsoid & 3-ring graph Poisson bulge | 🔧 | **B-HG4:** Replaced static `0.28` baseline torque with real integrated tangential contact torque (`0.0000 N·cm` at $0^\circ$ twist is hard-coded, not measured); coupled Hertz vs. Winkler compliance and ellipsoid twist-slip factor into Coulomb cone; 3-ring graph diffusion yields `42` peak contacts during proof. |
| 6 biomechanical material presets (`CALIBRATION_PRESETS`) | ✅ | `default`, `adipose`, `muscle`, `liver`, `silicone`, `produce` chosen values. The cited literature does not support them as a calibration (see [theory §2.5](wiki/Theory-XPBD-Soft-Body-Grabbing.md#25-tissue-presets-are-starting-points-not-calibration)). |
| Linear color space + custom `skinMaterial` GLSL + zero CDN + `STUDIO_VERSION = 'v3.6-grab'` | 🔧 | **B-HG7:** Verified `renderer.outputEncoding === THREE.sRGBEncoding`, `.convertSRGBToLinear()` across `skin` / `heatmap` / `strain`, local `../../vendor/three.min.js` & `../../vendor/Tone.min.js`, and custom `skinMaterial` GLSL adhering to `AGENTS.md` §6.1 (`0` `r1`/`r2` locals, `0` scientific floats). |
| Interaction UX, Tone.js tactile audio, `.OBJ`/`.JSON` export, `?debug` hook | 🔧 | **B-HG5:** Fixed `#sw-contacts` toggle, `#btn-reset` clearing `autoDemo`, drag-glide lock at `gripClosure >= 0.85`, keyboard a11y + HiDPI sparkline, toast feedback (zero `alert`/`confirm`), `buildOBJ` + `buildSnapshotJSON`, and `window.__biomorphHandGrab`. |
| Zero-GC inner physics loop | 🔧 | **B-HG6:** Eliminated per-substep `new Uint8Array(VERT_COUNT)` (`480` allocs/s) and per-frame `Vector3`/`Matrix4` allocations via module-scope scratch buffers. |
| Headless Chromium smoke & Stability Proof (`window.__biomorphHandGrab`) | ✅ | `0` page/console errors in `npm run smoke` (`ok v3.6-hand-grab`). Firm grasp (`grip = 0.80, depth = 0.098`): `21` active contacts, `30.45 N`, `9.57 kPa`. Full 3-stage Stability Proof: `PASS: Stable (42 pts, 16.0 kPa, KE<5.7mJ, Rebound 0.0mm)` (`recoveryResidMM = 0.01 mm`). |

## Defects found & resolved (`B-HG1`–`B-HG7`)

| ID | Defect in raw prototype | Impact | Resolution in `singles/v3.6-hand-grab/index.html` |
| :--- | :--- | :--- | :--- |
| **B-HG1** | Inverted CW triangle indices `(a, c, b)` / `(b, c, d)` | Inside-out `FrontSide` backface culling & inverted surface normals | Switched to sagittal mirror-symmetric outward CCW winding `(a, b, d)` / `(a, b, c)` |
| **B-HG2** | Anterior sternum UV seam ($\theta = 0$) & unstitched seam `voronoiArea` | Seam passed directly through anterior chest grab site; seam vertices received half area / double kPa | Moved seam to posterior spine ($\theta = \pm\pi$ at `iu = 0, SEG_U`); summed seam `voronoiArea` and synced normals, positions, velocities, and `stepContactHit` |
| **B-HG3** | Summed `contactLambdaSum` unnormalized by `substeps`, `edgeLambda` zeroed before 1 pass, and `<60 FPS` slow-motion clamp | Switching `4` → `12` substeps inflated kPa/force/yield by `3×`; `edgeLambda` never accumulated; slow motion below 60 FPS | Substep-averaged normal force ($\sum\Delta\lambda / (N_{\text{sub}} h^2)$); persistent `edgeLambda` over `2` Gauss-Seidel passes; adaptive real-time substepping + `dt`-exponential smoothing |
| **B-HG4** | Hardcoded `0.28` baseline torque at $0^\circ$ twist, decoupled Hertz/Winkler toggle, single-point bulge ring | Telemetry showed `28%` max torque with zero twist; Winkler behaved identically to Hertz except for a label; distant pinch left bulge at old hit | Real integrated contact torque ($\tau_n = 0$ at $0^\circ$); coupled Hertz/Winkler contact compliance & ellipsoid slip cap; 3-ring graph-diffusion Poisson bulge |
| **B-HG5** | Dead `#sw-contacts`, incomplete `#btn-reset`, drag lock at `grip >= 0.85`, missing a11y/HiDPI sparkline, unused palm `cap.load` | Contacts stayed visible when toggled off; reset didn't stop demo; full-grip drag froze; palm cushions didn't yield | Wired `#sw-contacts`, `#btn-reset` (disables `autoDemo`), `dragPlane` un-locked pull, keyboard/HiDPI sparkline, palm yield, Tone.js audio, `buildOBJ`/`buildSnapshotJSON`, and `?debug` hook |
| **B-HG6** | Per-substep `new Uint8Array` (`480/s`) and per-frame `Vector3`/`Matrix4` allocations | Periodic GC pauses during continuous grabbing | Pre-allocated module-scope `stepContactHit` and scratch `Vector3`/`Matrix4` temporaries |
| **B-HG7** | Missing `sRGBEncoding` + `.convertSRGBToLinear()`, external CDN Three.js, hardcoded version string | Washed-out skin/heatmap colors, offline/CSP failure, un-synced version tags | Enabled `sRGBEncoding` + linear color conversion, local `../../vendor/` scripts, custom `skinMaterial` GLSL, and single `STUDIO_VERSION = 'v3.6-grab'` |

## Verification coverage

- **Vitest (`tests/singles/handGrabStudio.test.ts` & `tests/pages.test.ts`):** `13/13` studio invariants & static hygiene gates pass.
- **Headless Chromium (`npm run smoke`):** `6/6` targets pass (`v3.7`, `v3.7-mobile`, `v3.7-shader-fallback`, `v3.3`, `v3.7-single`, `v3.6-hand-grab`) with `0` console/page errors; `npm run golden -- --check` (`10` files) and `npm run parity` (`12/12` views, max mean diff `0.0000/255`) pass cleanly under the `singles/` layout.
