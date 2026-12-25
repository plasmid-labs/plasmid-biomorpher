# Findings: Hard-Won Bug Guardrails

This page turns the rules in [`AGENTS.md`](../../AGENTS.md) §6 into a reference: for each rule, the symptom that was
seen, the root cause, and the rule to follow. Where the sources don't record a symptom, the table says "not recorded"
rather than guessing. The final section adds lessons from the v3.7 review and PRs #2–#17 that are not yet in AGENTS.md.

## Shaders and GLSL

| # | Guardrail | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| 1 | No GLSL locals named `r1` / `r2` | Compile fails with `'0.8' : syntax error` | r128 `#define r1 0.8` in `cube_uv_reflection_fragment` is never `#undef`'d | Prefix custom locals (`skinTanU`, `skinGradR1`, …) |
| 2 | No scientific float literals | Not recorded | Some WebGL2/ANGLE drivers mis-lex tiny exponentials in injected chunks | Write `0.0000001`, not `1e-7` |
| 3 | `.sheen` is a Color or null in r128 | `TypeError: … callable @@iterator` | A number was passed where `THREE.Color` was expected | Keep vellus sheen in the custom shader (`uVellusSheen`) |
| 4 | Real scene lights; clamp and guard | NaN pixels from unclamped `pow` / `normalize` | Zero bases and zero-length vectors | Read `directionalLights[li]` in `lights_fragment_end`; never double-multiply `diffuseColor` with `uHasCustomTex == 1`; clamp `pow` bases ≥ 0.0001; guard `normalize` |
| 5 | No 2×2 bump aliasing | Visible 2×2 mosaic on the skin | `dFdx`/`dFdy` of high-frequency Voronoi height | Central-difference UV derivatives `(hU1 − hU0)/(2·epsU)` projected onto `skinTanU`/`skinTanV` |
| 6 | Seamless cylindrical UV filtering | Vertical LOD strip at the seam | Non-periodic seam handling and `fwidth` | Seam at θ = π; wrap `dUvX.x`/`dUvY.x` to [−0.5, 0.5]; periodic Voronoi hash; `fwidth` via `(cos 2πu, sin 2πu)/(2π)` |

## Colour space

| # | Guardrail | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| 7 | Convert sRGB vertex colours to linear | Washed-out skin tones | Double gamma with `outputEncoding = sRGB` | `.convertSRGBToLinear()` before writing `geometry.attributes.color` |
| 8 | `clearcoat = 0` on dry skin | Not recorded | Clearcoat flattens dry-skin shading | Couple reflectance to `uSebumSpec` and `localWetFilm`; the stock fallback also keeps 0 (PR #4) |

## Mesh topology and symmetry

| # | Guardrail | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| 9 | Outward CCW winding; watertight poles | Body looks like a hollow shell | Inverted winding culled by `FrontSide` | Verify winding; keep `capFactor` closures; `stitchSeamNormals()` after `computeVertexNormals()` |
| 10 | Continuous breast profile | Horizontal cut seam | `if (eta >= 0)` upper/lower split | One smooth transition `t_lower = 0.5 − 0.5·tanh(1.65·v_norm)` |
| 11 | Landmarks wider than vertex spacing | Nipple / umbilicus alias or vanish | Radius below `Δθ = 2π / SEG_V` | Keep fine landmarks wider than one column |
| 12 | No grid warping or hard-cutoff normal smoothing | Side ridges, pinched quads | Warped (u, θ) grid; `zVal < 0.02` smoothing | Don't do either |

## Code hygiene, licensing and UX

| # | Guardrail | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| 13 | No placeholder comments | v3.7 WIP rendered an empty viewport | 9 `// ... existing code ...` placeholders | Never commit partial diffs |
| 14 | One of each core declaration | Duplicated shader and droplet blocks in the WIP | Copy-paste during prototyping | Exactly one `skinMaterial`, `dropletInstanced`, `updateBioFluids`, export handler |
| 15 | Single `STUDIO_VERSION` | Not recorded | Not recorded | One constant feeds `<title>`, HUD badge, `.OBJ` header and `.JSON` snapshots |
| 16 | Permissive licence, CC0 assets only | n/a | n/a | Apache-2.0/MIT code; CC0-1.0 human assets with provenance; never MakeHuman AGPL code or SMPL/SMPL-X/STAR assets. See [Sources](Sources.md#licensing-boundary). |
| 17 | No `alert` / `confirm` | Not recorded | Blocking dialogs | Route feedback through the in-app toast |

## Newer lessons (v3.7 review and PRs #2–#17)

| # | Lesson | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| N1 | Clamp both `sin` and `cos` near zero (PR #2) | Up to 1.6 mm pectoral L/R asymmetry | `cos(3π/2)` and `cos(5π/2)` differ in sign at ~1e-16; gate `cosT > 0.0` | `Math.abs(x) < 1e-12 ? 0 : x` for both |
| N2 | Re-clamp the tether after shear smoothing (PR #16) | ≤ 4 % past max strain at extremes (~9 % bound) | Smoothing ran after the per-vertex tether | Re-apply the tether after smoothing |
| N3 | Constrain edge length (PR #17, #15) | Extreme Grab stretched edges 5.7–8.0×, visible tearing | Per-vertex tethers don't bound neighbour edges | Two symmetric passes to ≤ 2.5× rest; check asserts ≤ 3× |
| N4 | Announce any shader fallback (PR #4) | A silent fallback would hide a broken shader | The skin program can fail to compile or link on some GPUs | Fall back only on a real failure; toast + **STD SKIN** badge + console warning; re-check when new program variants compile |
| N5 | Order-independent updates keep symmetry (PRs #2, #17) | Asymmetry depending on visit order | In-place updates read already-changed neighbours | Accumulate into a scratch buffer, apply together, re-sync the seam column |
| N6 | Upload the wet-trail texture when it changes (PR #2) | Idle trails froze on screen | Upload only on painting frames | Upload on evaporation-only frames too |
| N7 | A control that cannot act must say so (PR #14) | Silent sliders (#6–#11, #13) | No check whether the control could act | Disable, hint or toast; add a check that the control acts or is disabled |

## Phase 2 lessons (PRs #23–#52)

| # | Lesson | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| P1 | Software red-channel buffer for wet-trail evaporation | Trails stalled at `red = 18` under Chrome 159 Skia RGBA8 | 8-bit 2D canvas low-alpha `fillRect` compositing quantization | Maintain a `256×256` `Uint8Array` with `Math.floor(v * retain)` and sync via `ImageData` (`src/fluids/wetTrailCanvas.ts`) |
| P2 | Deterministic virtual clock + queued rAF for visual parity | Wall-clock drift caused `#hud-fps` mismatches in screenshot diffs | Real `performance.now()` and rAF polling in `waitForFunction` | Override `Performance.prototype.now` + queue rAF (`__stepDeterministicFrame`) and poll `waitForFunction` with `{ polling: 50 }` (`scripts/parity-diff.mjs`) |
| P3 | Pure-module DOM boundary in `src/` | Harder unit testing and hidden global coupling | Mixing DOM/Three.js globals inside math/physics/fluid modules | Keep `core/`, `state/`, `anatomy/`, `physics/softBodySolver.ts`, `fluids/`, `io/`, and `audio/` free of `window.`/`document.`; enforce via `tests/src-hygiene.test.ts` |

## Hand-grab lessons (v3.7-grab)

| # | Lesson | Symptom | Root cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| G1 | Solve contact last | Skin pushed back into the fingers | The bone envelope ran after contact | Nothing may move skin after the contact pass; what is left moves the hand |
| G2 | Test edges and triangles, not only vertices | Fingers pass between vertices | Vertex spacing is wider than a fingertip | Use exact capsule–triangle distance |
| G3 | Measure with code the solver does not share | "Passing" tests with 21 mm of penetration | Tests read the solver's own telemetry | Use an independent metric, plus a control case that must fail |
| G4 | Never hard-code a reading a test checks | A perfect 0.0000 N·cm | Ternary returning 0 under 0.5° | Test continuity around the value too |
| G5 | Fixed ticks | Force changed by 30 % with the display rate | Substep length tied to frame time | Accumulator with a constant step |
| G6 | Keep dampers and speed limits out of static force | Grip force doubled from 6 to 20 substeps | Implicit damper and speed limit absorbed actuator force | Compare static force across substeps at maximum actuator effort |
| G7 | Pick against the rest shape | The hand digs in under a still pointer | Rays hit the dent they created | Raycast an undeformed copy |
| G8 | Draw what collides | Visible palm and wrist cross the body | Visual and collision shapes differ | One set of radii and one joint function |

## Phase 3 design guardrails (planned NeDO cloth & WebGPU)

| # | Guardrail | Failure Mode Avoided | Root Cause | Rule |
| :--- | :--- | :--- | :--- | :--- |
| P3-1 | `<= 8` storage buffers per WGSL stage | Pipeline creation fails on compliant WebGPU adapters | WebGPU default `maxStorageBuffersPerShaderStage = 8` | Split passes or pack structs (matching upstream `nn_encode_norm1` `7` bindings, `nn_block_and_heads` `6` bindings) |
| P3-2 | Overwrite `history.last_update` after DAT | Cloth locks rigidly at body or self-contact boundaries | Raw neural proposal points into blocked normal direction | Always set `history.last_update = proposal - current` using the DAT-truncated step so the next iteration slides tangentially |
| P3-3 | Optional `shader-f16` + announced CPU fallback | Silent breakage on WebGL-only browsers, Safari/iOS, or SwiftShader CI | `navigator.gpu` or `shader-f16` unavailable across environments | Detect `adapter.features.has('shader-f16')` (`f32` fallback), route missing WebGPU to `VbdDatCpuSolver`, and announce active backend in `#hud-cloth-backend` + toast |
| P3-4 | Double-buffered async `mapAsync` readback | Main-thread WebGL frame stalls | Synchronous GPU fence waits every frame | Ping-pong two staging buffers (`GPUMapMode.READ`) so WebGL renders frame $N-1$ while WebGPU computes frame $N$ |
| P3-5 | Seam exclusion in 2-ring collision filter | Stitched panel edges fight self-contact and lock/explode | Barycentric stitch rows `(i, j, k, r)` cross panel boundaries | Run `stitch_contact_filter_keys` (welding `r in {0, 1}` and inserting `0 < r < 1` T-junctions); verify positive rest triangle areas and tet Jacobians |
| P3-6 | Analytical fabric derivatives & separate material | `2×2` bump aliasing, r128 `.sheen` crash, or breaking single `skinMaterial` | `dFdx(h)` noise derivatives; r128 `.sheen` expects `Color`; `pages.test.ts` enforces 1 `skinMaterial` | Keep `clothMaterial` separate from `skinMaterial`, use analytical `(dHdu, dHdv)` weave/knit derivatives, and implement Charlie sheen in custom GLSL |

See also: [Findings: Slider audit](Findings-Slider-Audit.md), [Findings: v3.7 review](Findings-v3.7-Review.md), [Findings: Phase 2 parity](Findings-Phase2-Parity.md), [Findings: NeDO research](Findings-NeDO-Research.md), [Theory: Cloth & NeDO simulation](Theory-Cloth-Simulation.md).
