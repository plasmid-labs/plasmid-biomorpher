# Phase 3 rework plan — resolving the v3.8 review (`B-NC1`–`B-NC10`)

**Status: ready to start, on hold by the owner. All decisions (D1–D4) taken 2026-12-22; no code written. Next action: R0.** Written 2026-12-19 as a handoff: a new session or another agent should be able to resume from
this file alone. It replaces "merge PR #56" as the route to Phase 3.

## 0. Read this first

| What | Where |
| :--- | :--- |
| The work under review | PR [#56](https://github.com/plasmid-labs/plasmid-biomorpher/pull/56), branch `feat/phase3-nedo-cloth-v3.8`, head `bfcd589`, based on `2eb03f0`. Changes requested; **not mergeable** (9 conflict hunks against `main`) |
| Why it was rejected | [`REVIEW_v3.8_nedo_cloth.md`](REVIEW_v3.8_nedo_cloth.md) (checklist) and [Findings: v3.8 NeDO cloth review](wiki/Findings-v3.8-NeDO-Cloth-Review.md) (evidence per defect) |
| Original intent | [`PHASE3_NEDO_CLOTH_PLAN.md`](PHASE3_NEDO_CLOTH_PLAN.md), [Findings: NeDO research](wiki/Findings-NeDO-Research.md), [Theory: Cloth & NeDO simulation](wiki/Theory-Cloth-Simulation.md) |
| Rules | [`AGENTS.md`](../AGENTS.md), especially §6 |
| Upstream reference | `github.com/zhojyu/nedo` (reviewed at `7fdfb8c`): `nedo/nn/network.py`, `nedo/solver/solver.py`, `nedo/collision/dat.py`. Paper: `zhoujingyu.com/nedo.pdf` |

`main` contains none of the cloth code: every `src/cloth/` path and `scripts/export-nedo-weights.py` /
`scripts/train-cleanroom-nedo.py` below exists only on the PR branch (`git show bfcd589:<path>`).

The review's scratch scripts were not kept. Every gate below is specified precisely enough to rewrite.

**Working rule for the whole rework:** a slice is done when its gate fails on the old code and passes on the new code.
Write the gate first. Do not edit `legacy/`, `singles/v3.3/`, `singles/v3.7-single/` or `tests/fixtures/golden/`.

## 1. Decisions (owner, 2026-12-22)

| # | Question | Decision | Consequence |
| :--- | :--- | :--- | :--- |
| **D1** | Which weights (**B-NC7**) | The export of `checkpoints/2026-12-05.pt` from the Apache-2.0 repository, not the demo-site asset in PR #56 | R4 fetches and exports it at demo build time (§2) |
| **D2** | Is a network trained on SMPL / AMASS / HOOD / ContourCraft / VTO data acceptable under `AGENTS.md` §6.4? | **Yes, for the public demo only, disclosed and decoupled.** Other projects reuse this code, so they must be able to take it without taking the weights | The decoupling contract in §2 is a gate, not a guideline |
| **D3** | Scope of v3.8 | CPU cloth + WebGPU. Volumetric mode is deferred to v3.9 | R4 in scope; R5 out, and its code stays out of the v3.8 tree |
| **D4** | Keep the name "NeDO" where the upstream network does not run? | No, rename | See the naming rule below |

**Naming rule (D4).** "NeDO" may name only the learned-optimizer module, its weights, and the backend label while that
network is actually running. Everything else is "cloth", "CPU cloth" or "GPU cloth". On the PR branch this affects at
least the page title, version-badge tooltip, "NeDO Cloth Mechanics" heading, "active NeDO garment mesh" export label, and
(v3.9) `VolumetricNedoBodySolver` / `'nedo-volumetric'` → "Volumetric Neo-Hookean".

**D2 facts.** Upstream `README.md` "Training Data" at `7fdfb8c`: 15 garments from HOOD and ContourCraft, 56 motion
sequences from VTO-Dataset, and the SMPL body model; the paper traces the motions to CMU MoCap in AMASS. The authors
publish the weights under Apache-2.0. The AMASS dataset licence (`nghorbani/amass`, `LICENSE.txt`) limits use to
non-commercial purposes and prohibits training neural networks "for commercial use of any kind"; it does not say whether
trained weights count as the dataset. The SMPL model licence page was not reachable and is unverified. The weights hold no
body or garment geometry. So: fine to disclose and use in this open demo; unresolved for a commercial product, which is
why a downstream project must not receive them by default.

## 2. Decoupling contract (from D2)

**Principle: cloning, building, testing or importing this repository never delivers the upstream-trained weights. Only the
deployed demo does, through one explicit opt-in step.**

| Layer | Location | May depend on | Weights? |
| :--- | :--- | :--- | :--- |
| Cloth core: garments, buffers, CPU solver, coupling, moisture, engine | `src/cloth/` | anatomy, core, state | No, and no import from the two layers below it |
| GPU cloth: device, energy, contact, truncation | `src/cloth/webgpu/` | cloth core | No. Receives a step-proposal module through an interface |
| Learned optimizer: `NEDW` parser, network WGSL, TypeScript reference | `src/cloth/nedo/` | GPU cloth interface | Code only. Weights are a required argument; no default URL |
| Demo wiring | `src/demo/nedoWeightPack.ts`, imported only by `src/main.ts` | all of the above | The only file that knows the asset URL |
| Demo weight pack | `public/demo-weights/` (gitignored) | — | Generated, never committed |

Rules:

1. **Not in git.** `scripts/fetch-demo-weights.mjs` (`npm run demo:weights`) downloads the checkpoint from a pinned upstream
   commit, verifies it, runs `export-nedo-weights.py`, verifies the result, and writes the pack plus a `MODEL_CARD.md`.
   It is never a `pre*` or `post*` npm hook.
   - Source: `raw.githubusercontent.com/zhojyu/nedo/7fdfb8c074c44d8257089f992e37cb431ed58933/checkpoints/2026-12-05.pt`,
     SHA-256 `2be06733c735120e89ad008b1a79e216290a3026db9b83d5cb6389e06b3c498f`.
   - Output: `NEDW` v2 **raw** SHA-256 `edbb78aa6be93b410d028f13adeade8d353923379e07c5ca124eb5f485ff5942`. Check the raw
     bytes, not the gzip: gzip digests differ across zlib versions.
   - Feasibility confirmed 2026-12-22: that URL plus the PR's exporter, without PyTorch, gives exactly these digests.
2. **Only the deploy opts in.** In `pages.yml`, run `demo:weights` only for the `main` deployment. Pull-request builds run
   without the pack, so the decoupled build is tested on every PR. If the download fails, deploy without the pack and
   warn; if a digest mismatches, fail.
3. **No pack is a supported state.** Vite sets a build-time flag from the pack's presence, so a build without it issues no
   request and logs no 404. The studio then uses CPU cloth and says so in the HUD.
4. **Lazy.** Request the weights only when a garment is active and the GPU backend is chosen. PR #56 calls
   `createNedoGpuSolver()` on every page load (`src/main.ts:543`).
5. **Disclosed.** `MODEL_CARD.md` is published next to the weights and linked from the Cloth tab and
   [`PROVENANCE.md`](PROVENANCE.md): source commit, digests, Apache-2.0 notice and attribution, the training data listed
   under D2, and "demo use; review the training-data licences before reusing in a commercial product".
6. **Replaceable.** Any `NEDW` file with the same architecture works, including a future clean-room set from
   `scripts/train-cleanroom-nedo.py` (not converged so far; not required for v3.8).
7. **Tests carry no upstream weights.** Network fixtures use seeded synthetic weights (R0).

Enforced by: an import-boundary and URL check in `tests/src-hygiene.test.ts`; a check that no `*.nedw*`, `*.nedo` or `*.pt`
is tracked by git; a check that a default `npm run build` leaves none in `dist/`; smoke runs with and without the pack.

**Never merge or cherry-pick PR #56's commits that add `public/assets/nedo_weights_9d_f16.nedw.gz`:** the file would stay in
this repository's history even if deleted later. The PR branch itself still holds it; deleting that branch after R1 is the
owner's call.

## 3. Branch strategy

1. Create the integration branch `feat/phase3-rework` from current `main`. `main` deploys to the public site, so slices do
   not go to `main` directly.
2. Bring PR #56 over by path (`git checkout bfcd589 -- <paths>`), never by merging or by cherry-picking whole commits.
   Expect overlaps in `AGENTS.md`, `README.md`, `docs/wiki/Home.md`, `docs/wiki/Sources.md`, `docs/PROVENANCE.md`,
   `scripts/smoke.mjs`, `tests/src-hygiene.test.ts`, `tests/state/studioState.test.ts`; keep `main`'s `singles/` layout
   and its `v3.6-hand-grab` smoke target.
3. One PR per slice into `feat/phase3-rework`, each green on `npm run typecheck`, `npm test`,
   `npm run golden -- --check`, `npm run build`, `npm run smoke`, `npm run parity` (12/12).
   A gate for a defect not fixed yet is committed as an expected failure (`it.fails`, or a known-failure list in the smoke
   script) tagged with its **B-NC** id. The slice that fixes it removes the marker. An expected failure that starts passing
   must break the run.
4. Merge the integration branch to `main` once, after R4 and R6. Releasing CPU cloth earlier, after R3, is possible if the
   owner asks for it.
5. Close PR #56 once R1 has landed, linking the new PRs.

## 4. Slices

Order: R0 → R1 → R2 → R3 → R4 → R6. R4's network module can be built in parallel after R1, but its drape comparison needs
R2. R5 belongs to v3.9.

### R0 — Gates that a no-op cannot pass (**B-NC8**)
No fixes. Import the PR's solver files and `scripts/export-nedo-weights.py` unchanged (not wired into `src/main.ts`, without the weight asset) so the new gates
have something to fail against, and commit those gates as expected failures.

- **CPU solver** (`tests/cloth/`):
  - Free fall: unpinned `drape-sheet`, body out of reach, 0.5 s at `dt = 1/60` → mean drop within 15 % of the solver's
    own damped-gravity model (review measured 0.19 mm against 768 mm).
  - `dt` consistency: 1 s simulated at `dt` 1/120, 1/60, 1/30 → final max displacement within 20 % of each other.
  - Iteration convergence: displacement at 10 and at 30 iterations within 20 %.
  - Settle: tight bralette reaches < 0.2 mm per 0.5 s within 5 s simulated.
  - Independent penetration: brute-force signed distance of every cloth vertex **and** of every body vertex against
    cloth triangles; no value read from solver diagnostics.
  - One test per force term that flips when the term is removed (gravity sign, bending, friction, stitch, inertia).
- **Network**: a fixture exported from upstream PyTorch (`network.py` at `7fdfb8c`) with **seeded synthetic weights**, a
  fixed small graph and input, and expected outputs; the TypeScript reference must match to 1e-5. The generator script is
  committed. This tests the architecture without the upstream weights. A second comparison with the real pack runs only
  where `demo:weights` has been run.
- **Decoupling**: the checks listed at the end of §2. The import-boundary and URL check starts as an expected failure
  (**B-NC7**), because the imported files break it (`NEDO_DEFAULT_ASSET_URL`; `clothEngine.ts` importing `NedoGpuSolver`);
  R1 fixes the engine and R4 the rest. The git and `dist/` checks pass from the start.
- **WGSL**: compile every shader module with a real validator in CI; assert the list of created pipelines equals the
  list of declared stages.
- **Smoke** (`scripts/smoke.mjs`, `scripts/checks/cloth-drape.mjs`): a cloth target that enables a garment, renders
  frames, asserts the cloth program linked, asserts displacement and a penetration bound; a WebGPU pass using
  `--enable-unsafe-webgpu --enable-features=Vulkan,WebGPU --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader`
  (the review obtained a working device this way).
- **Parity** (`scripts/parity-diff.mjs`): diff the 3D viewport only, or mask HUD and sidebar, so intended UI changes do
  not fail it. The review confirmed the viewport is pixel-identical.
- **CI** (`pages.yml` currently runs only typecheck, test and build): add `golden -- --check` and `smoke`; run `parity` in CI
  too if the runner's rendering is stable, otherwise record the local result in each PR.
- **Python**: add the torch-free subset of `tests/scripts/test_nedo_weights.py` to CI; replace the hard-coded
  `/home/antigravity/...` path with an environment variable. These tests, `nedoWeights.test.ts` and
  `nedoGpuSolver.test.ts` read the PR's committed asset: switch them to a synthetic `NEDW` file.

Done when: every gate fails against PR #56's solvers for the reason the review gives, is marked as an expected failure with
its **B-NC** id, and the overall run is green; the git and `dist/` decoupling checks pass outright.

### R1 — Land the sound parts, honestly labelled (S1, S2, S6-render, S7; **B-NC9**, **B-NC10**)
- Port by path (§3): state, serializer, OBJ/MTL, garments, cloth buffers, fabric shader, Cloth tab.
  Leave out `volumetricNedoBody.ts`, the `solverMode` state field, its serializer branch and its sidebar buttons (D3), and
  the weight asset (D2). Snapshots carrying `solverMode` must load without error.
- Apply the layer layout of §2 and the naming rule of §1.
- `PROVENANCE.md`: replace the PR's "shipped weight payload" text with the §2 pack description; state the training-data
  lineage. The PR's plan and Sources texts, which name `2026-12-05.pt` as the source, become correct under D1.
- Fixes: MTL `Kd` from `FABRIC_PHYSICAL_PARAMS[fabric].defaultHex`; snap `iterations` to `CLOTH_ITERATION_CHOICES`;
  guard `normalize()` in `clothLightsFragment.glsl:3,4,12`; gate garments per body part; rename garments whose shape
  does not match; unify solver labels; toast on CPU fallback.
- Docs: rewrite `Theory-Cloth-Simulation.md` from the code (§7 especially); mark every unimplemented part "planned";
  drop "penetration-free" and "complete and live"; fix the `PROVENANCE.md` anchor; correct DAT `γ` to upstream's 0.85.
- Ship with the cloth solver behind an "experimental" label until R2 lands, with no GPU backend wired yet.

Done when: all six commands pass; `git grep -n "penetration-free"` in `README.md` and `docs/wiki/Home.md` is empty.

### R2 — A CPU cloth solver that drapes (**B-NC3**, **B-NC4**)
- Warm-start each step from the inertial + gravity predictor (`src/cloth/cpu/vbdDatCpuSolver.ts:632-634`); the review's three-line
  diagnostic (`pos = xTilde − g·dt²` before iterating) restored free fall.
- Replace the synchronous update with coloured Gauss-Seidel sweeps (real VBD), or keep Jacobi and rename it everywhere.
- Contact: add body-vertex vs cloth-triangle contact; reject contacts beyond a few contact radii; clamp push-out;
  either implement vertex–triangle and edge–edge self-contact with step truncation or document "no self-collision".
- If the final method is not VBD, or has no DAT, rename the class, file and HUD label.
- Tight fits: build garments outside the skin with reduced rest lengths, not scaled geometry.
- Measure and record ms/step per garment with hardware noted; correct the "500–900 verts, < 2.5 ms" claim.

Done when: R0's CPU gates pass with their expected-failure markers removed; in the browser a `drape-sheet` visibly falls and rests; no skin through cloth at rest on
torso bralette, camisole and compression sleeve.

### R3 — Stable two-way coupling (**B-NC6**)
- Derive the reaction gain from contact stiffness and tissue spring; low-pass it; cap indentation at the cloth–skin gap;
  sub-step the coupled system when `dt > 1/30` (`src/physics/softBodySolver.ts:211-226`, `src/cloth/coupling.ts:88` on the PR branch).
- Express `clothPressure` in kPa (force over vertex area) with `exp(-k·dt)` decay.

Done when: bralette at fit 0.86–1.00, cotton and lycra, 300 frames at 30, 60 and 120 fps settles (< 0.2 mm per frame over
the last 60 frames) with final displacement within 20 % across frame rates; a poke on a garment recovers within 5 s.

### R4 — WebGPU backend, in scope per D3 (**B-NC1**, **B-NC2**, **B-NC4**)
- Build the demo weight pack and its wiring exactly as §2 specifies.
- Split `nedoGpuSolver.ts` into GPU cloth (`src/cloth/webgpu/`) and the learned optimizer (`src/cloth/nedo/`).
- Port `network.py` literally: `soft_clip` features over `free_rms`, GELU, `tanh` direction head, mean-pooled scale
  controller with persistent `log_scale`, one block, K outer iterations each followed by DAT, history set to the
  truncated step.
- Compile and dispatch the energy, gather and contact stages; rename `meta` (`src/cloth/webgpu/shaders/energyAndBvhWgsl.ts:218,305`); fix the
  f16 upload to match the shader's indexing (`src/cloth/webgpu/nedoGpuSolver.ts:913`).
- Use `createComputePipelineAsync` with error scopes and return `null` on any error; re-upload state on reset; refresh
  contact arrays for coupling and moisture; make the HUD report what is on screen; add a CPU override (`?cloth=cpu`);
  toast on weight-load failure and fall back to CPU cloth.

Done when: the synthetic-weight PyTorch fixture matches on GPU output; smoke passes with and without the pack; GPU and CPU agree on a 120-step drape within a stated tolerance in
the WebGPU smoke pass; the backend stays opt-in until verified on real
hardware with `shader-f16`, which the CI software adapter cannot stand in for: the owner or a tester has to run it.

### R5 — Volumetric mode, deferred to v3.9 per D3 (**B-NC5**)
- Rename per D4. Apply the `λ + μ` shift from theory §3.4, or clamp ν ≥ 0.3; reset tet state on mode switch; measure HUD
  displacement from the volumetric rest state; route Pulse into tet velocities; scatter cloth reaction with bilinear
  weights. Remove every claim of `NEDW` re-use and Joint DAT unless implemented.

Done when: a ν sweep over the slider's full range stays finite for 300 steps with volume change < 5 %; a default poke
gives displacement within a factor of 3 of spring mode.

### R6 — Close out
- Bump `STUDIO_VERSION` and `package.json` to 3.8.
- Update `AGENTS.md` (state table, test counts), `README.md`, `Home.md`, `Sources.md`, `PHASE3_NEDO_CLOTH_PLAN.md` status.
- Mark each **B-NC** item except **B-NC5** (v3.9) 🔧 in `REVIEW_v3.8_nedo_cloth.md` with the measured evidence and set its status to closed.
- Still unverified from the research page: baseline parameter counts (`5.15M`, `8.52M`, `5.78M`, `140.9M`) and the V8
  benchmark; either add a script that reproduces the benchmark or remove the numbers.

## 5. Progress log

| Date | Slice | State | Notes |
| :--- | :--- | :--- | :--- |
| 2026-12-19 | — | Plan written | Review complete; changes requested on PR #56; D1–D4 pending |
| 2026-12-22 | — | Decisions | D1 = (b) repository checkpoint, D3 = (b) CPU + WebGPU, D4 = rename. D2 open: owner asked for an explanation |
| 2026-12-22 | — | Plan revised | D2 = accept for the demo, decoupled. Added §2 contract and expected-failure workflow; corrected paths, R0/R1 contradictions and CI coverage. Weight regeneration verified. Implementation on hold until the owner resumes |
