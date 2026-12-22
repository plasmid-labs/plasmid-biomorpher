# v3.8 feature review (PR #56 — Phase 3 NeDO cloth, `feat/phase3-nedo-cloth-v3.8`)

> **Status: open — changes requested on PR #56; do not merge as submitted.** Ten defect clusters (**B-NC1–B-NC10**) are open; nothing was fixed in this review. The way forward is in [`PHASE3_REWORK_PLAN.md`](PHASE3_REWORK_PLAN.md).
> The state/IO/UI/shader integration is sound and the default no-garment path is unchanged, but the two cloth solvers, the
> volumetric mode and the weight provenance do not match what the PR, the plan and the wiki claim.

Reviewed: PR [#56](https://github.com/plasmid-labs/plasmid-biomorpher/pull/56) at head `bfcd589` (9 commits, 66 files,
+14,956 / −195, based on `2eb03f0`), against the slice plan [`PHASE3_NEDO_CLOTH_PLAN.md`](PHASE3_NEDO_CLOTH_PLAN.md),
the research record [Findings: NeDO research](wiki/Findings-NeDO-Research.md), the spec
[Theory: Cloth & NeDO simulation](wiki/Theory-Cloth-Simulation.md) and the guardrails in [`AGENTS.md`](../AGENTS.md) §6.
Paths in backticks without a link exist only on the PR branch. Details, measurements and reproduction notes for every
defect are in [Findings: v3.8 NeDO cloth review](wiki/Findings-v3.8-NeDO-Cloth-Review.md).

**Method.** Seven independent reviewers, one per scope (research fidelity, weights/provenance, garments + CPU solver,
WebGPU solver, coupling/moisture/volumetric, integration/hygiene/docs, black-box runtime), each working by execution
first: ad-hoc Vitest and Node scripts, finite-difference and mutation checks, a clone of upstream `github.com/zhojyu/nedo`
(HEAD `7fdfb8c`) and `newton-physics/newton`, and Playwright on the built `dist/` in headless Chromium — including a real
WebGPU device via the SwiftShader adapter. The headline blockers were found independently by two or more reviewers and
spot-checked in the source by the lead.

Legend: ✅ meets spec / claim holds · ⚠️ partial, deviation or decision needed · ❌ does not meet spec / claim is false

## Verification gates re-run on the PR head

| Gate | PR claim | Measured | Status |
| :--- | :--- | :--- | :---: |
| `npm run typecheck` | PASS | PASS, 0 errors | ✅ |
| `npm test` | 34 files, 488/488 | 34 files, 488/488 | ✅ |
| `npm run golden -- --check` | 10 files | `golden check ok: 10 files (all byte-identical)` | ✅ |
| `npm run build` | PASS | PASS (`main` chunk 810 kB, 227 kB gzip) | ✅ |
| `npm run smoke` | 5/5 | 5/5 — but the cloth check asserts liveness only (**B-NC8**) | ⚠️ |
| `npm run parity` | not listed | **FAIL 0/12** on the PR head; `main` is 12/12 at `0.0000`. Cause is UI chrome only (version badge, 5th tab, solver card); the 3D viewport is pixel-identical (**B-NC8**) | ❌ |
| `python3 -m unittest tests/scripts/test_nedo_weights.py` | 14 run / 10 pass / 4 skipped | No torch: 9 pass / 5 skipped. With torch: 13 pass / 1 skipped. The PR's 10/4 means the trainer tests never ran for the author (**B-NC7**) | ⚠️ |
| Mergeability | — | `mergeable: false`; 9 conflict hunks in 6 files against `main` (`singles/` regroup, 6th smoke target) (**B-NC9**) | ❌ |

## Research record ([Findings: NeDO research](wiki/Findings-NeDO-Research.md), merged in #54)

| Item | Status | Evidence |
| :--- | :---: | :--- |
| Paper identity, authors, dates; code licence Apache-2.0 | ✅ | Upstream `README`, `LICENSE` |
| `checkpoints/2026-12-05.pt` digest `2be06733…`, 462,235 B | ✅ | Downloaded and hashed |
| 113,574 parameters, 24-tensor offset table, `NEDW` v1/v2 sizes | ✅ | Re-exported the checkpoint with the PR's own exporter; raw v2 SHA `edbb78aa…` reproduces |
| Architecture (9-D `soft_clip` features, `free_rms`, `MeanGraphBlock`, GELU, tanh direction head, pooled scale controller) | ✅ | `nedo/nn/network.py` |
| History overwritten with the DAT-truncated step | ✅ | `nedo/solver/solver.py:241-245` |
| `fused.py`, `BodyDAT` / `JointBody`, `stitch_contact_filter_keys` | ✅ | Matches source; `JointBody` text is now incomplete (upstream added `deformable_body.py` on 2026-12-14) |
| Training time "98 minutes" | ✅ / ⚠️ | Matches the paper (§5, App. A); upstream README has since been updated to 48 min 47 s |
| Benchmark table (Two layers / Breaking) | ✅ | Paper Table 1 and App. Table: every cited figure matches (`1343.35`, `4284.11`, `294.18`/`2.28`, GIPC `0.28`, NeDO `64.98`/`28.40`/`21.55`, 45.4K / 27.4K tris). The paper prints "Failed", not `NaN`, and names the scene "Breakdancing" |
| Stated limitations | ✅ | Paper "Limitations": collision detection and truncation dominate runtime (collision detection 53.5 %). The paper adds one the page omits: when truncation blocks the prescribed body motion, the body departs from its animation |
| Baseline parameter counts (HOOD `5.15M`, ContourCraft `8.52M`, SENC `5.78M`, ClothTransformer `140.9M`) | ⚠️ | Not found in the paper's extracted text (may be in a figure); unconfirmed |
| DAT relaxation `γ ∈ {0.75, 0.85}` (theory §4, plan) | ⚠️ | Upstream default is `0.85`. The only `0.75` in the paper is the cosine between the NeDO update and a PCG step, not a DAT ratio |
| Browser demo: WGSL kernel names, BVH figures, bundle name | ✅ / ⚠️ | Live demo bundle has 29 `@compute` kernels; 26 of the 30 names on the page are present, `dat_init_predictor`, `nn_csr_mean`, `nn_scale_head`, `nn_propose_dat_init` are not (the demo was rebuilt: `solver.BYezQ_kR.js` is now 404, current is `solver.Cfgt_1tK.js`). `2,336` appears; the `262,144`-entry pool does not. The demo uses GELU and `tanh`, as upstream |
| Demo weight assets `weights_9d_f16.nedo` / `weights_9d.nedo` | ✅ | Downloaded from `zhoujingyu.com/_astro/`: all four digests in `PROVENANCE.md` match and the shipped asset is **byte-identical** to the demo's f16 file (0 of 113,574 values differ) |
| V8 CPU benchmark (`602.25` / `1,487.47 ms`) and "~1–3 ms/step WebGPU" | ⚠️ | No script in the repository reproduces these numbers |

## Slice status

| Slice | Claim in PR / plan | Status | Evidence |
| :--- | :--- | :---: | :--- |
| **S0** weights, parser, export/train scripts | Apache-2.0 `NEDW` v2 asset, clean-room trainer | ⚠️ | Parser is correct and fuzz-robust (bit-exact FP16 for all 65,536 patterns, 20 corrupt inputs rejected); scripts are genuine; the file is a real trained network. Provenance and training-data lineage are not established or disclosed (**B-NC7**) |
| **S1** `ClothState`, serializer, multi-mesh OBJ/MTL | Backward compatible, default parity preserved | ✅ | v3.7 snapshots load to defaults, hostile input sanitised, OBJ indices valid for all 7 garments, no-garment export byte-identical. Minor: MTL colours, `iterations` snapping (**B-NC10**) |
| **S2** procedural garments | 7 garments × 5 parts × 4 fabrics, symmetric, stitched, 2-ring exclusion | ✅ / ⚠️ | All 140 combinations build manifold, outward-wound, mirror-symmetric, vertex-penetration-free. Five garments share one tube template; names do not match shapes; no per-part gating (**B-NC10**) |
| **S3** CPU "VBD + DAT" solver | Vertex Block Descent, VT/edge DAT, penetration-free, `< 2.5 ms` | ❌ | Energy gradients are correct (finite-difference verified stable neo-Hookean). The iteration is damped block-Jacobi that loses gravity and inertia; there is no VT/EE test or truncation (**B-NC3**, **B-NC4**) |
| **S4** WebGPU NeDO solver | 11-stage WGSL pipeline, 113,574-param `LearnedOptimizer`, BVH, DAT | ❌ | 7 pipelines run; the 4 energy/contact kernels are never compiled (2 cannot compile). The cloth is inert on GPU. The network is not the upstream one (**B-NC1**, **B-NC2**, **B-NC4**) |
| **S5** two-way tissue coupling | Equal-and-opposite reaction, bit-exact when no garment | ⚠️ | Bit-exact default path confirmed; scatter conserves force. Unstable and frame-rate dependent for tight fits; dead on the GPU backend (**B-NC6**) |
| **S6** moisture wicking | Wet trail → friction, mass, darkening, translucency | ⚠️ | Model matches the docs, bounded, frame-rate independent on CPU. Not visible on screen; absent on GPU (**B-NC10**) |
| **S6** fabric shader | Linear-space weave/knit PBR, §6.1 guardrails | ✅ / ⚠️ | Compiles and links for every garment and fabric on desktop and iPhone 13 emulation; no `r1`/`r2`, no scientific floats, real scene lights. Three unguarded `normalize()`; theory §7 describes a different shader (**B-NC9**, **B-NC10**) |
| **S7** Cloth tab, HUD, audio, hooks | All controls wired | ✅ | No dead controls; 5-tab bar fits on mobile; state ↔ DOM sync both ways |
| **S8** volumetric soft tissue | Tetrahedral Stable Neo-Hookean re-using the `NEDW` weights with Joint DAT | ❌ | Lattice and stress formula are correct, but it uses no weights, network or DAT; diverges at ν = 0 (**B-NC5**) |
| **S9** smoke checks, wiki/docs sync | Cloth smoke check, docs updated | ❌ | Smoke check passes with a cloth that never moves; no findings page; theory page flipped to "Implemented" with a 16-line diff (**B-NC8**, **B-NC9**) |

## Guardrails ([`AGENTS.md`](../AGENTS.md) §6)

| Item | Status | Evidence |
| :--- | :---: | :--- |
| §6.1 no GLSL `r1`/`r2`, no scientific floats, no `dFdx` pore/weave normals, real scene lights, no numeric `.sheen` | ✅ | Read + compiled in Chromium |
| §6.1.4 clamp `pow` bases, guard `normalize()` | ⚠️ | `pow` bases clamped; `clothLightsFragment.glsl:3,4,12` normalise without a length guard |
| §6.2 sRGB → linear for vertex colours | ✅ | Body and cloth heatmaps and fabric colours converted |
| §6.3 outward CCW winding, symmetry | ✅ | All 140 garment builds |
| §6.4 single `STUDIO_VERSION`, no `alert`/`confirm`, no placeholders, no CDN, no duplicate declarations | ✅ | `v3.8` reaches title, HUD, OBJ, MTL, JSON |
| §6.4 strict clean-room licensing (no restricted SMPL assets) | ⚠️ | Decided 2026-12-22: accepted for the public demo only, disclosed and decoupled ([rework plan](PHASE3_REWORK_PLAN.md) §2). Finding: the shipped weights were trained upstream on SMPL / HOOD / ContourCraft / VTO data and this is not disclosed (**B-NC7**) |
| Pre-existing tests not weakened | ✅ | Every edit to an existing test is a version-string accommodation; no new allow-list entries |
| "Update the theory page and add findings in the same PR" | ❌ | **B-NC9** |

## Open defects (`B-NC1`–`B-NC10`)

| ID | Severity | Defect | Verified |
| :--- | :---: | :--- | :--- |
| **B-NC1** | blocker | WebGPU backend has no physics: shell, hinge, stitch and gather/contact kernels are never compiled or dispatched, two of them use the reserved word `meta`; the garment is frozen while the HUD reads "WebGPU NeDO"; the backend is auto-selected with no opt-out | Executed on a WebGPU device (SwiftShader) by two reviewers; source spot-checked |
| **B-NC2** | blocker | The "exact `LearnedOptimizer`" is a different network run on upstream-trained weights (SiLU for GELU, different input features, no tanh, per-vertex softplus scale, block applied 3–5 times); on `shader-f16` devices weights are uploaded interleaved but indexed row-major | Read against upstream; numeric comparison executed; f16 by reading + emulation |
| **B-NC3** | blocker | CPU solver is damped block-Jacobi started from the previous position: a free sheet falls 0.19 mm in 0.5 s (model: 768 mm); results depend on iteration count and `dt`; it is not VBD | Executed (Node and browser) |
| **B-NC4** | major | "DAT" and self-collision are nominal on both backends; body contact is cloth-vertex only, so skin pokes up to ~10 mm through cloth faces; "penetration-free" is false | Executed |
| **B-NC5** | major | "Volumetric NeDO" uses no NeDO; diverges at Poisson = 0 (slider allows it); collapses at low ν; near-rigid in the app; Pulse is a no-op; HUD displacement offset | Executed |
| **B-NC6** | major | Two-way coupling does not settle for `fitScale ≤ 0.95`, is frame-rate dependent, can latch after a poke; volumetric mode samples ~8 % of the reaction | Executed |
| **B-NC7** | major | Weight provenance: the asset is not the repository checkpoint, the "verbatim demo asset" claim is true but not reproducible from the repository, the demo site states no licence for it, training-data lineage (AMASS / SMPL, HOOD, ContourCraft) is undisclosed, a test hard-codes the author's private path | Executed |
| **B-NC8** | major | Verification does not detect any of the above: solver tests pass with `step()` as a no-op, 9 mutations survive, GPU tests use a mock device, smoke asserts liveness, parity fails, Python tests are not in CI | Executed |
| **B-NC9** | major | Documentation and process: theory declared "Implemented" while describing unimplemented maths, no findings page, stale plan / Sources / anchors, unreproducible figures, branch not mergeable | Executed + read |
| **B-NC10** | minor | Cluster of smaller issues: invisible wetting, MTL colours, `iterations` snapping, silent fallbacks, garment naming and gating, unguarded `normalize()`, label mismatches, `Reset Drape` ignored on GPU | Executed + read |

## Recommendation

1. **Do not merge PR #56 as submitted.** The feature it is named for does not run: on WebGPU the cloth is inert, on CPU it
   does not drape, and neither path uses a faithful NeDO network.
2. **Decide the weight question first (B-NC7)** *(decided 2026-12-22, see the rework plan §1–§2: repository checkpoint, demo only, not committed)* — it is a licensing and policy call, not an engineering one. The lowest-risk
   option is to ship the export of the git-pinned `checkpoints/2026-12-05.pt` (reproducible, published under Apache-2.0; the effect of the training-data licences is unresolved)
   and record the upstream training data in [`PROVENANCE.md`](PROVENANCE.md), or ship no weights until a clean-room set exists.
3. **Split the PR.** S1, S2, S7 and the fabric shader can land after a rebase onto `main` with honest labels. S3 needs the
   predictor warm-start and real contact before it is called a solver. S4 and S8 should be off by default or removed until
   they are real.
4. **Fix the gates before the code (B-NC8)**, so the next iteration cannot pass with a no-op: free-fall and settle tests,
   an independent penetration measure, a PyTorch-exported fixture for the network, a WebGPU smoke pass, and a parity
   harness that diffs the canvas only.
5. **Site verification is done** (2026-12-19, once `zhoujingyu.com` was allowed); results are in the research table
   above. Still open: the baseline parameter counts, and the licence of the demo asset, which the site does not state.
