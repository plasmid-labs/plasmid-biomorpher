# Findings: v3.8 NeDO Cloth Review (PR #56)

The `v3.8` review audited PR [#56](https://github.com/plasmid-labs/plasmid-biomorpher/pull/56)
(`feat/phase3-nedo-cloth-v3.8`, head `bfcd589`, based on `2eb03f0`), which claims to implement slices `S0`–`S9` of
[`PHASE3_NEDO_CLOTH_PLAN.md`](../PHASE3_NEDO_CLOTH_PLAN.md) on top of the research recorded in
[NeDO research](Findings-NeDO-Research.md) and the spec in [Cloth & NeDO simulation](Theory-Cloth-Simulation.md).
The checklist and merge recommendation are in [`REVIEW_v3.8_nedo_cloth.md`](../REVIEW_v3.8_nedo_cloth.md).

**Status: open.** This page records defects found, not fixes. Nothing here has been changed in the PR; changes were
requested on it and the rework is planned in [`PHASE3_REWORK_PLAN.md`](../PHASE3_REWORK_PLAN.md).
File paths in backticks refer to the PR head and do not exist on `main` unless linked.

**Summary.** The research is largely accurate where it could be checked against the upstream repository. The integration
layer (state, serialization, OBJ/MTL, Cloth tab, fabric shader) is real and correct, and the no-garment path is unchanged.
The simulation is not what is described: the WebGPU backend never evaluates an energy, the CPU backend does not drape, the
network is not upstream's, the volumetric mode does not use NeDO, and the tests and smoke checks cannot tell.

## How the review was done

Seven reviewers worked in parallel with separate scopes and no shared conclusions, each instructed to execute rather than
read: research fidelity, weights and provenance, garments and CPU solver, WebGPU solver, coupling / moisture / volumetric,
integration / hygiene / docs, and black-box runtime. Evidence classes used below:

- **Executed** — reproduced by a script, test, or browser run on the PR head.
- **Read** — inferred from the source; stated where execution was not possible.
- **Site-verified** — checked on 2026-12-19 against the paper PDF, the live demo bundles and the demo weight assets on
  `zhoujingyu.com`, which was blocked during the first pass and allowed afterwards.

No item remains blocked by network access. Environment limits: headless Chromium with software GL; WebGPU through the SwiftShader adapter, which has no `shader-f16`.
No real GPU was available, so frame times are not representative and the f16 path was not executed.

## What is confirmed correct

- **Upstream facts** (clone of `github.com/zhojyu/nedo`, HEAD `7fdfb8c`): authors, Apache-2.0 code licence,
  `checkpoints/2026-12-05.pt` digest, 113,574 parameters, the 24-tensor offset table, the network architecture, the
  post-DAT history overwrite, `fused.py`, `BodyDAT`, and `stitch_contact_filter_keys` all match the research page.
- **Paper and demo facts** (site-verified): 113,574 parameters; 98-minute training on one RTX 4090; 56 motions and 15
  garments; every benchmark figure quoted from Table 1; the stated limitations; 26 of the 30 WGSL kernel names (the demo
  has since been rebuilt and now has 29 kernels under a new bundle name).
- **The shipped weight asset is byte-identical to the demo's `weights_9d_f16.nedo`**; all four digests in
  `PROVENANCE.md` match the files served by the site.
- **Weight parser** (`src/cloth/nedoWeights.ts`): FP16 decode bit-exact for all 65,536 patterns; 20 corrupt inputs
  rejected; interleave is a true permutation.
- **Garments** (`src/cloth/garments.ts`, `src/cloth/clothBuffers.ts`): all 140 garment × part × fabric combinations are
  manifold, outward CCW, mirror-symmetric to ≤ 6e-8, with valid stitches, a 2-ring exclusion that is a superset of the
  true 2-ring, and no initial vertex penetration (min gap 4.1–16.5 mm).
- **Energy maths** (CPU): the membrane gradient matches a stable neo-Hookean energy by central differences (relative
  1e-7 to 1e-8); bending and stitch gradients match; the solve is stable and bit-deterministic.
- **Tet lattice and stress** (`src/physics/volumetricNedoBody.ts`): 1,848 nodes, 7,056 positive-volume conforming tets,
  Stable Neo-Hookean first Piola stress as in Smith et al. 2018.
- **Default path:** golden trajectories are bit-exact; the 3D viewport with no garment is pixel-identical to
  `singles/v3.7-single/`.
- **Serialization and export:** v3.7 snapshots load to defaults; hostile input is sanitised; multi-mesh OBJ indices are
  valid; no-garment export is byte-identical.
- **Fabric shader:** compiles and links for every garment and fabric; obeys [Guardrails](Findings-Guardrails.md) §6.1
  apart from three unguarded `normalize()` calls.
- **Pre-existing tests were not weakened.** Every edit to an existing test file is a version-string accommodation.
- **Fallbacks:** a missing adapter and `device.lost` both fall back to the CPU solver correctly.

## Open defects (`B-NC1`–`B-NC10`)

### B-NC1: WebGPU backend never computes an energy gradient — blocker
- **Symptom:** On a WebGPU device the garment is inert while the HUD reads "WebGPU NeDO". Same scenario (bralette,
  compression-lycra, fit 0.90): GPU max displacement stays at ~7.6 mm (left over from the CPU warm-up frames); CPU reaches
  154 mm. Every free vertex of an unpinned sheet moves by the same constant vector per step. A UI poke moves the body
  39.8 mm and the cloth 0.2 mm.
- **Root cause:** `src/cloth/webgpu/nedoGpuSolver.ts:932-940` creates seven pipelines (`predict`, `morton-refit`,
  `gnn-embed`, `gnn-block`, `gnn-readout`, `dat-clear`, `dat-truncate`). `SHELL_ELASTICITY_WGSL`, `HINGE_BENDING_WGSL`,
  `STITCH_ENERGY_WGSL` and `GATHER_AND_CONTACT_WGSL` are listed at `:891-903` only for a regex binding count. Readback
  shows `grad`, `diagH0`, `contactPt` and `contactNrm` at exactly zero; the predictor has no gravity term.
- **Also:** `HINGE_BENDING_WGSL` and `STITCH_ENERGY_WGSL` cannot compile (`let meta`, a reserved word, at
  `shaders/energyAndBvhWgsl.ts:218` and `:305`). Shader and pipeline errors are asynchronous and no error scope is used,
  so a failed pipeline would be silent. `Reset Drape` is not uploaded to the GPU. The backend is selected automatically
  for every WebGPU-capable browser (`src/main.ts:543`) with no opt-out.
- **Evidence:** Executed independently by two reviewers on a SwiftShader WebGPU device; source spot-checked.

### B-NC2: The network is not upstream's `LearnedOptimizer`, and the f16 upload is scrambled — blocker
- **Symptom & root cause:** `shaders/nedoGnnWgsl.ts` and `evalNedoGnnReference` differ from `nedo/nn/network.py` (and
  from the PR's own `scripts/train-cleanroom-nedo.py`, which is faithful):

  | Aspect | Upstream | PR runtime |
  | :--- | :--- | :--- |
  | Input features | `soft_clip` of `g/free_rms`, `g_prev/free_rms`, `last_update/exp(log_scale)` | `symlog` of `P⁻¹g`, `g`, `lastUpd/dt` |
  | MLP activation | GELU | SiLU |
  | Direction head | `tanh` | none |
  | Step scale | mean-pooled global controller added to a persistent `log_scale` | per-vertex `softplus · 1e-4` |
  | Iteration | depth 1, called K times with gradient and DAT each time | block applied 3–5 times inside one forward; one DAT per frame |

  A forward pass written from the PyTorch definition and the PR's reference disagree in sign and by up to ~100× on the
  shipped weights. Weights trained for one feature and activation contract carry no meaning under another.
- **f16:** with `shader-f16`, `nedoGpuSolver.ts:913` uploads the on-disk interleaved array, but the WGSL indexes
  row-major; 101,316 of 113,574 elements land in the wrong place. Read plus emulation; not executed on an f16 device.
- **Documentation:** no page discloses any deviation; a source comment says "exact".

### B-NC3: The CPU solver loses gravity and inertia — blocker
- **Symptom:** An unpinned sheet with no contacts falls 0.19 mm in 0.5 s and 0.37 mm in 1 s at the shipped 10 iterations;
  the solver's own damped model gives 768 mm and 2,147 mm. In the app, garments move 1.5–3.4 mm in 5 s. Displacement
  after 1 s is 0.75 mm at 10 iterations, 2.95 at 30, 27.75 at 1,000, and varies with `dt`.
- **Root cause:** `src/cloth/cpu/vbdDatCpuSolver.ts:632-634` iterates from the previous position, not the inertial
  predictor, and each vertex divides its gradient by a block Hessian dominated by elastic stiffness with 0.62
  under-relaxation (`:1063-1067`). All vertices update simultaneously from one frozen state: block-Jacobi, with no
  colouring or Gauss-Seidel, so it is not Vertex Block Descent. A three-line diagnostic warm start from the predictor
  restores −810 mm at 0.5 s.
- **Evidence:** Executed in Node and in the browser.

### B-NC4: DAT and self-collision are nominal; cloth is not penetration-free — major
- **CPU:** self-contact is a vertex–vertex sphere test with a 3.2 mm radius on meshes whose median edge is 42–51 mm; it
  never activates in 4 of 5 garments. There is no vertex–triangle or edge–edge test and no truncation
  (`vbdDatCpuSolver.ts:429-516`). Body contact projects cloth vertices only, so body vertices pass through cloth faces:
  after 300 steps a tight bralette has 116 body vertices outside the cloth (max 9.4 mm), a camisole 208 (max 10.7 mm).
  At rest, both nipples poke through bralette and camisole and a torso compression sleeve shows 148 vertices of skin.
- **GPU:** `shaders/datWgsl.ts:94-105` tests each vertex against per-cluster bounding boxes including its own, so the
  step factor is a constant 0.92. The "BVH" is a flat list with no traversal.
- **Documentation:** README, Home and theory §4 and §6 say "penetration-free" and "VT/EE DAT".

### B-NC5: "Volumetric NeDO" is not NeDO, and is unstable at low Poisson ratio — major
- **Honesty:** `src/physics/volumetricNedoBody.ts` imports no weights, network or DAT. It is a hand-written Jacobi
  block-Newton tet solver. The research page (line 111), plan and README say it re-uses the `NEDW` weights with Joint DAT.
- **Stability:** the code uses the unshifted λ where theory §3.4 documents `λ + μ`. At ν = 0 (the slider minimum) 300
  gravity-only steps end at 45 m displacement and `J` of ±1e9. At ν = 0.05 a poke loses 27 % volume. At ν ≥ 0.35 it is
  robust and volume-preserving.
- **In the app:** the same poke gives 1.9 mm against 30.4 mm in spring mode; Pulse has no effect; switching on shifts the
  body by up to 27.6 mm and the HUD then reads a constant 15.8 mm at rest. The mode toggle does not reset tet state.

### B-NC6: Two-way coupling is unstable for tight fits — major
- **Symptom:** bralette, 300 frames at 60 fps, final displacement / worst per-frame jump: cotton fit 0.95 → 25.4 mm / 3.0 mm;
  lycra fit 0.89 → 58.1 mm / 18.2 mm; the same at 30 fps → 91.0 mm / 38.5 mm. Pressure pins at its clamp of 6.0. In the
  app a poke on a garment gives 78–109 mm of tissue displacement against 36 mm with no garment, and stayed latched for
  3–20 s in two of three runs at the `dt = 0.05` clamp.
- **Root cause:** `src/physics/softBodySolver.ts:211-226` turns the cloth force into a clamped acceleration
  (`min(|F|·120, 24)`) with no settling term; the gain is not derived from contact stiffness.
- **Other paths:** the GPU backend never refreshes the contact arrays, so coupling and wicking run on stale or empty
  data. Volumetric mode point-samples the reaction at lattice nodes and keeps about 8 %.
- **What holds:** the barycentric scatter conserves the bookkeeping force to 1e-7, and with the default cloth state
  coupling does nothing, as intended.

### B-NC7: Weight provenance and licensing are not established — major, owner decision
- **Decision (2026-12-22):** use the export of `checkpoints/2026-12-05.pt` in the public demo only, disclosed, never committed
  and never in a default build, so projects that reuse this code do not receive it. Contract:
  [rework plan](../PHASE3_REWORK_PLAN.md) §2. The defect stays open until that is implemented.
- The shipped `public/assets/nedo_weights_9d_f16.nedw.gz` is a genuine trained network but is **not** the export of
  `checkpoints/2026-12-05.pt` (0 % identical values, correlation 0.93: a different snapshot of the same run).
  `PROVENANCE.md` says so; the plan (line 179) and Sources (line 59) still say otherwise.
- `PROVENANCE.md` calls it a verbatim copy of the demo site's asset. Site-verified: that is true (byte-identical, same
  SHA-256). It is still not reproducible from the repository: no URL or fetch step is recorded, and the only test that
  would check it reads a path under the author agent's home directory, so it skips everywhere else.
- The Apache-2.0 label on that file is assumed from the repository licence. Neither the project page nor the demo
  bundles state a licence for the hosted assets.
- Training-data lineage is undisclosed here. The paper (App. A) says: 56 CMU MoCap sequences from AMASS represented as
  SMPL parameters, garments initialised on posed SMPL bodies, and 15 garment templates (7 from HOOD, 8 from
  ContourCraft). Upstream's README says the same and adds VTO-Dataset. The weights hold no SMPL geometry, but [`AGENTS.md`](../../AGENTS.md) §6.4
  forbids restricted SMPL assets, so shipping them is a policy decision that should be made knowingly.
- `scripts/train-cleanroom-nedo.py` runs, but 60 CPU steps took 12 min 41 s and ended with energy rising; no clean-room
  weights are shipped. The documented gzip digest for the checkpoint export does not reproduce across zlib versions.

### B-NC8: The verification gates cannot detect the defects above — major
- All three tests in `tests/cloth/vbdCpuSolver.test.ts` pass with `step()` replaced by an early return. The drape test
  reads a gap value the solver overwrites itself.
- Mutations that survive the whole cloth suite: gravity sign flipped, gravity ×100, bending off or sign-flipped, friction
  off, self-contact removed, truncation removed, inertia zeroed, velocities zeroed.
- `tests/cloth/nedoGpuSolver.test.ts` uses a mock device whose `getMappedRange` fabricates positions; "valid syntax across
  all 11 stages" checks brace balance.
- `scripts/checks/cloth-drape.mjs` asserts visibility flags, finiteness and non-zero values inside one synchronous
  evaluation; no frame is rendered with a garment and the cloth shader is never compiled by smoke. No WebGPU smoke pass
  exists, though one is feasible with the SwiftShader adapter.
- `npm run parity` fails 0/12 because the harness diffs UI chrome (badge, fifth tab, solver card).
- The Python suite is in no CI workflow; the PR's "10 passed / 4 skipped" means the trainer tests did not run.
- Coupling and volumetric tests have lower bounds only (`> 0.5 mm`), so the unstable results pass.

### B-NC9: Documentation and process — major
- `Theory-Cloth-Simulation.md` was changed from "Planned" to "Implemented" with a 16-line diff. §7 describes Oren-Nayar
  diffuse, Ashikhmin visibility and exact analytical derivatives; the shader uses central differences and other formulas.
  §2, §4 and §6 describe upstream's method, not the code (**B-NC2**, **B-NC4**).
- No findings or review page was added, against the rule to add findings in the same PR as a behaviour change.
- Stale: plan status "Proposed"; Sources rows "Planned"; `Theory-Soft-Body-Physics.md` §12 "not yet in `src/`"; a broken
  anchor into `PROVENANCE.md`; README "complete and live at the site root"; the demo bundle name and four kernel names.
- Unsupported: DAT `γ ∈ {0.75, 0.85}` (upstream default is 0.85; the paper's 0.75 is an unrelated cosine); the baseline
  parameter counts were not found in the paper text.
- Unreproducible figures: the V8 benchmark, "~1–3 ms/step WebGPU", and "500–900 verts in < 2.5 ms" (measured: 418–660
  vertices, 1.8–3.9 ms at 10 iterations and 5.2–13.3 ms at 30, in Node on a shared VM).
- The branch is not mergeable: 9 conflict hunks in 6 files against `main`, plus `singles/` paths and the sixth smoke target.

### B-NC10: Smaller issues — minor
- Fabric wetting is numerically present (max 0.48, mean 0.014) but changes a sampled patch by about 1/255.
- MTL fabric colours come from a hard-coded table unrelated to the rendered fabric colours.
- `cloth.iterations` is not snapped to the slider's choices on import.
- Weight-load failure and CPU fallback are silent (no toast).
- Garment names do not match shapes ("Drape Sheet" is a front-only moulded panel) and any garment is offered on any part.
- `clothLightsFragment.glsl:3,4,12` normalise without a length guard.
- Solver label mismatches between markup, badge and toast; "kPa" values in cloth and volumetric readouts are unitless.
- Per-frame bind-group allocation and an unbounded submit backlog on the GPU path.

## Lessons

- **A passing suite proved liveness, not behaviour.** 488 green tests and a green smoke run coexisted with two solvers that
  do not simulate. Every solver needs at least one test that a no-op fails: free fall, settle, and an independently
  measured gap.
- **"Verified" needs a reference.** `evalNedoGnnReference` was compared with itself. A port of a published network needs a
  fixture exported from the original implementation.
- **Mock devices hide dead pipelines.** The WebGPU path was never executed by its author; a SwiftShader WebGPU smoke pass
  would have shown seven pipelines and a frozen garment at once.
- **Do not flip a spec page to "Implemented" by editing its banner.** Rewrite theory pages from the code, and mark
  deviations from the cited source.
- **Record how a binary was obtained** (URL, date, command, digest) at the time it is added.

## Related

- [`REVIEW_v3.8_nedo_cloth.md`](../REVIEW_v3.8_nedo_cloth.md) — checklist, gate results and recommendation
- [`PHASE3_REWORK_PLAN.md`](../PHASE3_REWORK_PLAN.md) — slice-by-slice plan to resolve B-NC1–B-NC10
- [NeDO research](Findings-NeDO-Research.md)
- [Cloth & NeDO simulation](Theory-Cloth-Simulation.md)
- [Guardrails](Findings-Guardrails.md)
- [Sources](Sources.md)
