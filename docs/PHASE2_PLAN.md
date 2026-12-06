# Phase 2 plan: modular TypeScript port of v3.7

Goal (from [`REPO_BOOTSTRAP.md`](REPO_BOOTSTRAP.md) §4–5): split the single-file v3.7 studio (`index.html`, ~4.3k lines,
one inline module script) into the `src/` layout, with **zero behaviour change**, strict TypeScript, and unit tests,
while the live site keeps working the whole time.

## Strategy: build beside, prove parity, then swap

1. The modular app is built as a **second page at `/next/`** (`next/index.html` → `src/main.ts`). The single-file
   v3.7 stays at the site root until parity is proven.
2. **Golden fixtures** are recorded once from the current single-file app (through the `?debug` hook) and every slice
   must reproduce them: rest-pose buffers per part and setting, physics trajectories, fluid steps with a seeded RNG,
   OBJ/MTL/JSON output.
3. The modular app exposes the **same `window.__biomorph` debug API**, so every existing `scripts/checks/*.mjs` and the
   smoke invariants run unchanged against `/next/?debug`.
4. **Swap** when `/next/` passes the full smoke suite plus a screenshot diff against v3.7. Then `/next/` becomes the
   root, and the single-file build is kept as a live archive at `/v3.7-single/` alongside `/v3.3/`.

Three.js: the modular app imports `three@0.128.0` from npm (bundled by Vite) instead of the global `vendor/three.min.js`.
The pinned version is unchanged, so r128 guardrails still apply. Upgrading Three.js stays a Milestone 2 item.

## Code map (source of the split)

Line numbers refer to `index.html` at the time of planning (after PR #17).

| # | Subsystem | Lines | Target module(s) |
|---|---|---|---|
| 0 | Boot / env detection (`setBoot`, `lowPowerDevice`) | 723–751 | `src/main.ts` |
| 1 | State, `STUDIO_VERSION`, labels | 753–844 | `src/state/studioState.ts`, `src/state/labels.ts` |
| 2 | Math helpers, toast | 845–875 | `src/core/math.ts`, `src/ui/toast.ts` |
| 3 | Tone.js tactile audio | 874–928 | `src/audio/tactileAudio.ts` |
| 4 | Renderer, scene, lights, env map, orbit camera | 929–1043 | `src/rendering/sceneSetup.ts`, `src/rendering/cameraOrbit.ts` |
| 5 | Procedural skin textures | 1044–1190 | `src/rendering/proceduralMaps.ts` |
| 6 | Wet-trail canvas | 1191–1213 | `src/fluids/wetTrailCanvas.ts` |
| 7 | Skin uniforms, material, GLSL injection (7 hooks) | 1214–1543 | `src/rendering/skinShader.ts`, `src/shaders/*.glsl` (`?raw` imports) |
| 8 | Mesh topology and buffers | 1544–1608 | `src/anatomy/meshBuffers.ts` |
| 9 | `evaluateAnatomy` | 1609–2016 | `src/anatomy/evaluator.ts`, `torso.ts`, `limbsAndHead.ts` |
| 10 | Seam normals, vertex colours, `rebuildMorphology` | 2017–2151 | `src/anatomy/normals.ts`, `vertexColors.ts`, `morphology.ts` |
| 11 | Fluids: droplets, sampler, hydrodynamics, appearance | 2152–2716 | `src/fluids/surfaceSampler.ts`, `hydrodynamics.ts`, `fluidAppearance.ts` |
| 12 | Soft-body solver | 2717–3014 | `src/physics/softBodySolver.ts` |
| 13 | Pointer, touch, orbit input | 3015–3168 | `src/physics/interaction.ts`, `src/rendering/cameraOrbit.ts` |
| 14 | UI sync, texture presets, view mode | 3169–3402 | `src/ui/sync.ts`, `src/rendering/texturePresets.ts` |
| 15 | Settings, shelf, OBJ/MTL, image import | 3403–3822 | `src/io/stateSerializer.ts`, `objExporter.ts`, `src/state/storage.ts`, `src/ui/snapshotsShelf.ts` |
| 16–18 | Control bindings, presets, file inputs | 3823–4155 | `src/ui/sidebar.ts` |
| 19–20 | Framing, resize, shader fallback | 4156–4260 | `src/rendering/framing.ts`, `src/rendering/skinShader.ts` |
| 21–22 | Debug hook, animate loop | 4262–4295 | `src/debugHook.ts`, `src/main.ts` |

### Coupling to untangle
- **`state`** is written from fluids, UI, I/O and presets. Make it a typed store with explicit `set`/`patch` functions and
  a `changed` notification. No module mutates fields directly outside the store.
- **Skin material ↔ fluids:** `updateFluidAppearance` writes material and uniforms. Invert this so fluids export
  plain values (`wetness`, `fluidType`, trail texture) and `skinShader.ts` applies them. Fluids never import rendering.
- **`orbitState`** is written by input, reset, framing and settings. It belongs to `cameraOrbit.ts`, with methods.
- **`interaction`** is written by input and read by the solver, which writes peak values for the HUD. Pass it into
  `step()` as input and return peaks as output.
- **Shared typed-array buffers:** one `MeshBuffers` object created in `meshBuffers.ts` and passed explicitly.
- **Nondeterminism:** `Math.random` in fluids becomes an injected RNG (seeded in tests).

## Slices, owners and gates

"Owner" is the model that implements the slice in an isolated worktree. I review every diff, integrate it, and run
the expensive gates (full smoke, screenshot diff) once per slice.

| Slice | Scope | Owner | Depends on | Gate (must pass to merge) |
|---|---|---|---|---|
| **S0 Golden fixtures** ✅ | `scripts/golden.mjs` records fixtures from the single-file app through `?debug` into `tests/fixtures/` (compact JSON + Float32 base64) | Haiku | — | Fixtures deterministic across 2 runs |
| **S1 Core and state** ✅ | `core/math.ts`, `state/studioState.ts` (types, defaults, `STUDIO_VERSION`, store), `state/labels.ts`, `state/presets.ts` | Haiku | — | Strict typecheck; unit tests for helpers and defaults equal to v3.7 `captureSettings()` |
| **S2 Anatomy** ✅ | `meshBuffers`, `evaluator` + per-part files, `normals`, `vertexColors`, `morphology`, all pure on `MeshBuffers` | Sonnet | S1 | Golden rest pose for 5 parts × gender {0, .5, 1} × age {26, 75} within 1e-6; mirror error < 1e-5; outward winding; no NaN |
| **S3 Physics** ✅ | `softBodySolver.step(buffers, params, interactionIn) → peaks`, tether, Jacobi, edge constraint, re-clamp | Sonnet | S2 | Golden trajectories (idle, pulse, poke, extreme-physics poke, poke at dt 1/25) within 1e-5; port of `grab-edge-stretch` as a unit test |
| **S4 Fluids** ✅ | `surfaceSampler`, `hydrodynamics` (seeded RNG), `wetTrailCanvas` (an `OffscreenCanvas`-or-array backend for tests) | Sonnet | S2 | Golden 240-step droplet states; seam continuity test; evaporation reaches 0 |
| **S5 I/O** ✅ | `stateSerializer` (capture/apply/validate), `objExporter` + MTL, shelf storage | Haiku | S1, S2 | Byte-identical OBJ/MTL/JSON against golden for the default and one non-default profile |
| **S6 Rendering** ✅ | `sceneSetup`, `cameraOrbit`, `proceduralMaps`, `skinShader` with GLSL in `src/shaders/`, `framing`, announced fallback | Sonnet | S1 | `/next/` renders; shader compiles (smoke `checkFullShader`); GLSL guardrail tests extended to `src/shaders/*.glsl` |
| **S7 UI, audio, input, main** ✅ | Copy the v3.7 markup into `next/index.html`; `ui/sidebar`, `sync`, `toast`, `snapshotsShelf`, `audio/tactileAudio`, `physics/interaction`, `debugHook`, `main` loop | Sonnet | S2–S6 | Full smoke suite and all `scripts/checks/*` pass on `/next/?debug` (smoke runs both pages) |
| **S8 Parity and swap** ✅ | Screenshot diff `/` vs `/next/` (desktop + iPhone, 4 tabs, 3 parts); swap pages; update README, AGENTS, wiki | Opus (me) | S7 | Mean pixel diff below threshold, no new console errors; sign-off from you before the swap PR merges |

Parallelism: S0 and S1 first. Then S2, S5 and S6 together. Then S3 and S4 together. Then S7, then S8. Each slice is
one PR, so you can review and merge per slice.

Status: Complete — S0 (`#24`), S1 (`#29`), S2 (`#36`), S5 (`#37`), S6 (`#38`), S3 (`#43`), S4 (`#44`), S7 (`#48`), and S8 (`#52`, closing `#49`–`#51`: root swap + `/v3.7-single/` & `/v3.3/` live HTML archives + docs/wiki) merged. Verification passed: `12/12` screenshot parity views (`scripts/parity-diff.mjs`, max mean diff `0.0014/255`, max tile diff `0.0520/255`), `scripts/smoke.mjs` `5/5` pages (`v3.7`, `v3.7-mobile`, `v3.7-shader-fallback`, `v3.3`, `v3.7-single`), `npm run typecheck`, `npm run build`, and `331/331` tests across `24` test files. See [`docs/wiki/Findings-Phase2-Parity.md`](wiki/Findings-Phase2-Parity.md).

## Rules for every slice (added to agent prompts)
- Port, don't redesign. Formulas, constants and evaluation order stay identical. Any intentional change needs its
  own PR.
- AGENTS.md §6 guardrails apply unchanged to `.ts` and `.glsl` files. The `tests/pages.test.ts` hygiene gates are
  extended to `src/**`.
- `strict: true`. No `any` without a comment saying why.
- Pure modules take explicit inputs: no DOM, `window` or `document` outside `src/ui`, `src/main.ts` and
  `src/rendering`.
- Each slice adds its tests under `tests/`. Fixtures are only ever regenerated by S0 or an explicit "update golden"
  PR.

## Cost control
- Haiku for mechanical extraction backed by golden tests (S0, S1, S5). Sonnet where correctness needs judgement:
  physics, shader injection, UI wiring (S2–S4, S6, S7). Opus only for review, integration and the swap.
- Agent prompts carry the code map row, the exact gate, and the files to touch, so agents don't re-read the whole app.
- One full smoke run per slice, run by me after integration, never in parallel with other headless jobs. The slider
  audit showed that parallel headless Chromium runs kill each other on this 4-core sandbox.

## Decisions (approved)
1. After the swap, both previous single-file HTML builds remain published as live archives at `/v3.7-single/` (`v3.7-single/index.html`) and `/v3.3/` (`v3.3/index.html`), alongside the verbatim prototypes in `legacy/`.
2. The S8 screenshot-diff threshold is a mean absolute diff of at most 1.5/255 per channel, with no single tile above
   6/255.
3. Suspected bugs B1–B4 (issues #19–#22) are fixed **before** S0, so the golden fixtures record the corrected
   behaviour.
