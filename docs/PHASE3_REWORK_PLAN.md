# Phase 3 rework plan — resolving the v3.8 review (`B-NC1`–`B-NC10`)

**Status: not started; D1, D3 and D4 decided 2026-12-22, D2 open.** Written 2026-12-19 as a handoff: a new session or another agent should be able to resume from
this file alone. It replaces "merge PR #56" as the route to Phase 3.

## 0. Read this first

| What | Where |
| :--- | :--- |
| The work under review | PR [#56](https://github.com/plasmid-labs/plasmid-biomorpher/pull/56), branch `feat/phase3-nedo-cloth-v3.8`, head `bfcd589`, based on `2eb03f0`. Changes requested; **not mergeable** (9 conflict hunks against `main`) |
| Why it was rejected | [`REVIEW_v3.8_nedo_cloth.md`](REVIEW_v3.8_nedo_cloth.md) (checklist) and [Findings: v3.8 NeDO cloth review](wiki/Findings-v3.8-NeDO-Cloth-Review.md) (evidence per defect) |
| Original intent | [`PHASE3_NEDO_CLOTH_PLAN.md`](PHASE3_NEDO_CLOTH_PLAN.md), [Findings: NeDO research](wiki/Findings-NeDO-Research.md), [Theory: Cloth & NeDO simulation](wiki/Theory-Cloth-Simulation.md) |
| Rules | [`AGENTS.md`](../AGENTS.md), especially §6 |
| Upstream reference | `github.com/zhojyu/nedo` (reviewed at `7fdfb8c`): `nedo/nn/network.py`, `nedo/solver/solver.py`, `nedo/collision/dat.py`. Paper: `zhoujingyu.com/nedo.pdf` |

The review's scratch scripts were not kept. Every gate below is specified precisely enough to rewrite.

**Working rule for the whole rework:** a slice is done when its gate fails on the old code and passes on the new code.
Write the gate first. Do not edit `legacy/`, `singles/v3.3/`, `singles/v3.7-single/` or `tests/fixtures/golden/`.

## 1. Decisions the owner must make before code (blocks R1)

| # | Decision | Options | Reviewer's recommendation | Owner's answer |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | Which weights ship (**B-NC7**) | (a) the demo asset in the PR — byte-identical to `zhoujingyu.com/_astro/weights_9d_f16.*.nedo`, licence not stated by the site; (b) the export of `checkpoints/2026-12-05.pt` from the Apache-2.0 repository — reproducible with `scripts/export-nedo-weights.py`, raw SHA-256 `edbb78aa…`; (c) no weights until a clean-room set exists | (b) | **(b)**, 2026-12-22, conditional on D2 |
| **D2** | Is a network trained upstream on AMASS / SMPL-parameterised bodies and HOOD / ContourCraft garments acceptable under `AGENTS.md` §6.4? The weights contain no mesh geometry | accept and disclose in `PROVENANCE.md` / forbid and ship CPU-only | Owner's call; if accepted, disclose | **Open** — see the note below |
| **D3** | Scope of v3.8 | (a) CPU cloth only, GPU and volumetric deferred to v3.9; (b) CPU + GPU; (c) everything in the original plan | (a) | **(b)**, 2026-12-22: R4 is in v3.8; R5 (volumetric) is deferred to v3.9 |
| **D4** | Keep the name "NeDO" on anything that does not run the upstream network? | rename / keep | Rename: "Volumetric Neo-Hookean" for S8; "CPU cloth" for the fallback | **Rename**, 2026-12-22. "NeDO" is allowed only on the GPU backend, once it passes the PyTorch fixture (R4) |

**D2 facts** (upstream `README.md` "Training Data" at `7fdfb8c`): the checkpoint was trained on 15 garments from HOOD
and ContourCraft, 56 motion sequences from VTO-Dataset, and the SMPL body model; the paper traces the motions to CMU
MoCap in AMASS. The authors publish the weights under Apache-2.0. The AMASS dataset licence (`nghorbani/amass`,
`LICENSE.txt`) limits use to non-commercial purposes and prohibits training neural networks "for commercial use of any
kind"; it does not say whether trained weights count as the dataset. The SMPL model licence page itself was not
reachable and is unverified.

**D2 interacts with D1 and D3.** If the answer is "forbid", D1(b) cannot ship and R4 has no network to run until
clean-room weights exist (`scripts/train-cleanroom-nedo.py`, not converged so far); R4 would then need a clean-room
training slice first, or a GPU port of the CPU solver, which D4 says may not be called NeDO.

## 2. Branch strategy

1. Start `feat/phase3-rework` from current `main`.
2. Bring PR #56 over by slice with `git cherry-pick` / path checkout from `bfcd589`, not by merging the branch. Expect
   conflicts in `AGENTS.md`, `README.md`, `docs/wiki/Home.md`, `scripts/smoke.mjs`, `tests/src-hygiene.test.ts`,
   `tests/state/studioState.test.ts`; `main` moved the single-file studios under `singles/` and added the
   `v3.6-hand-grab` smoke target.
3. One PR per slice below, each green on: `npm run typecheck`, `npm test`, `npm run golden -- --check`, `npm run build`,
   `npm run smoke` (6 targets), `npm run parity` (12/12).
4. Close PR #56 once R1 has landed, linking the new PRs.

## 3. Slices

Order matters: R0 makes the failures visible, R1 lands what is already good, R2 makes cloth actually simulate.
R4 is in scope and R5 is deferred to v3.9 (D3); R6 closes v3.8.

### R0 — Gates that a no-op cannot pass (**B-NC8**)
No product code. Add tests and checks that **fail** against `bfcd589`.

- **CPU solver** (`tests/cloth/`):
  - Free fall: unpinned `drape-sheet`, body out of reach, 0.5 s at `dt = 1/60` → mean drop within 15 % of the solver's
    own damped-gravity model (review measured 0.19 mm against 768 mm).
  - `dt` consistency: 1 s simulated at `dt` 1/120, 1/60, 1/30 → final max displacement within 20 % of each other.
  - Iteration convergence: displacement at 10 and at 30 iterations within 20 %.
  - Settle: tight bralette reaches < 0.2 mm per 0.5 s within 5 s simulated.
  - Independent penetration: brute-force signed distance of every cloth vertex **and** of every body vertex against
    cloth triangles; no value read from solver diagnostics.
  - One test per force term that flips when the term is removed (gravity sign, bending, friction, stitch, inertia).
- **Network** (needs D1): a fixture exported from upstream PyTorch (`network.py`, the chosen weights, a fixed small
  graph and input) with expected outputs; the TypeScript reference must match to 1e-5.
- **WGSL**: compile every shader module with a real validator in CI; assert the list of created pipelines equals the
  list of declared stages.
- **Smoke** (`scripts/smoke.mjs`, `scripts/checks/cloth-drape.mjs`): a cloth target that enables a garment, renders
  frames, asserts the cloth program linked, asserts displacement and a penetration bound; a WebGPU pass using
  `--enable-unsafe-webgpu --enable-features=Vulkan,WebGPU --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader`
  (the review obtained a working device this way).
- **Parity** (`scripts/parity-diff.mjs`): diff the 3D viewport only, or mask HUD and sidebar, so intended UI changes do
  not fail it. The review confirmed the viewport is pixel-identical.
- **Python**: add the torch-free subset of `tests/scripts/test_nedo_weights.py` to CI; replace the hard-coded
  `/home/antigravity/...` path with an environment variable.

Done when: the new gates are red on a branch containing PR #56's solvers and green on stubs only where expected.

### R1 — Land the sound parts, honestly labelled (S1, S2, S6-render, S7; **B-NC9**, **B-NC10**)
- Rebase onto `main`; port state, serializer, OBJ/MTL, garments, cloth buffers, fabric shader, Cloth tab.
- Apply D1/D2 to the asset and `PROVENANCE.md`: record URL, retrieval date, command and digest; state the training-data
  lineage; correct plan line 179 and Sources line 59.
- Fixes: MTL `Kd` from `FABRIC_PHYSICAL_PARAMS[fabric].defaultHex`; snap `iterations` to `CLOTH_ITERATION_CHOICES`;
  guard `normalize()` in `clothLightsFragment.glsl:3,4,12`; gate garments per body part; rename garments whose shape
  does not match; unify solver labels; toast on CPU fallback and on weight-load failure.
- Docs: rewrite `Theory-Cloth-Simulation.md` from the code (§7 especially); mark every unimplemented part "planned";
  drop "penetration-free" and "complete and live"; fix the `PROVENANCE.md` anchor; correct DAT `γ` to upstream's 0.85.
- Ship with the cloth solver behind an "experimental" label until R2 lands, GPU backend not auto-selected.

Done when: all six gates pass; `git grep -n "penetration-free"` in `README.md` and `docs/wiki/Home.md` is empty.

### R2 — A CPU cloth solver that drapes (**B-NC3**, **B-NC4**)
- Warm-start each step from the inertial + gravity predictor (`vbdDatCpuSolver.ts:632-634`); the review's three-line
  diagnostic (`pos = xTilde − g·dt²` before iterating) restored free fall.
- Replace the synchronous update with coloured Gauss-Seidel sweeps (real VBD), or keep Jacobi and rename it everywhere.
- Contact: add body-vertex vs cloth-triangle contact; reject contacts beyond a few contact radii; clamp push-out;
  either implement vertex–triangle and edge–edge self-contact with step truncation or document "no self-collision".
- Tight fits: build garments outside the skin with reduced rest lengths, not scaled geometry.
- Measure and record ms/step per garment with hardware noted; correct the "500–900 verts, < 2.5 ms" claim.

Done when: R0's CPU gates pass; in the browser a `drape-sheet` visibly falls and rests; no skin through cloth at rest on
torso bralette, camisole and compression sleeve.

### R3 — Stable two-way coupling (**B-NC6**)
- Derive the reaction gain from contact stiffness and tissue spring; low-pass it; cap indentation at the cloth–skin gap;
  sub-step the coupled system when `dt > 1/30` (`softBodySolver.ts:211-226`, `coupling.ts:88`).
- Express `clothPressure` in kPa (force over vertex area) with `exp(-k·dt)` decay.

Done when: bralette at fit 0.86–1.00, cotton and lycra, 300 frames at 30, 60 and 120 fps settles (< 0.2 mm per frame over
the last 60 frames) with final displacement within 20 % across frame rates; a poke on a garment recovers within 5 s.

### R4 — WebGPU backend, in scope per D3 (needs D2) (**B-NC1**, **B-NC2**, **B-NC4**)
- Port `network.py` literally: `soft_clip` features over `free_rms`, GELU, `tanh` direction head, mean-pooled scale
  controller with persistent `log_scale`, one block, K outer iterations each followed by DAT, history set to the
  truncated step.
- Compile and dispatch the energy, gather and contact stages; rename `meta` (`energyAndBvhWgsl.ts:218,305`); fix the
  f16 upload to match the shader's indexing (`nedoGpuSolver.ts:913`).
- Use `createComputePipelineAsync` with error scopes and return `null` on any error; re-upload state on reset; refresh
  contact arrays for coupling and moisture; make the HUD report what is on screen; add a CPU override (`?cloth=cpu`).

Done when: the PyTorch fixture matches on GPU output; GPU and CPU agree on a 120-step drape within a stated tolerance in
the WebGPU smoke pass; the backend is opt-in until verified on real hardware with `shader-f16`.

### R5 — Volumetric mode, deferred to v3.9 per D3 (**B-NC5**)
- Rename per D4. Apply the `λ + μ` shift from theory §3.4, or clamp ν ≥ 0.3; reset tet state on mode switch; measure HUD
  displacement from the volumetric rest state; route Pulse into tet velocities; scatter cloth reaction with bilinear
  weights. Remove every claim of `NEDW` re-use and Joint DAT unless implemented.

Done when: a ν sweep over the slider's full range stays finite for 300 steps with volume change < 5 %; a default poke
gives displacement within a factor of 3 of spring mode.

### R6 — Close out
- Update `AGENTS.md` (state table, test counts), `README.md`, `Home.md`, `Sources.md`, `PHASE3_NEDO_CLOTH_PLAN.md` status.
- Mark each **B-NC** item 🔧 in `REVIEW_v3.8_nedo_cloth.md` with the measured evidence and set its status to closed.
- Still unverified from the research page: baseline parameter counts (`5.15M`, `8.52M`, `5.78M`, `140.9M`) and the V8
  benchmark; either add a script that reproduces the benchmark or remove the numbers.

## 4. Progress log

| Date | Slice | State | Notes |
| :--- | :--- | :--- | :--- |
| 2026-12-19 | — | Plan written | Review complete; changes requested on PR #56; D1–D4 pending |
| 2026-12-22 | — | Decisions | D1 = (b) repository checkpoint, D3 = (b) CPU + WebGPU, D4 = rename. D2 open: owner asked for an explanation |
