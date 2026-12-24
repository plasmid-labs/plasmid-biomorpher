# Findings: Phase 2 Modular Port & Parity

**Summary.** [Phase 2](../PHASE2_PLAN.md) split the ~4,300-line single-file v3.7 studio into strict TypeScript and GLSL modules under `src/` with **zero behaviour change**, verified parity against deterministic golden fixtures and a 12-view Desktop + iPhone 13 screenshot diff, and swapped the modular studio onto the site root (`/`). The standalone single-file HTML builds are grouped under `singles/` (`singles/index.html`, `/singles/v3.7-single/`, `/singles/v3.3/`, and Example 2 `/singles/v3.6-hand-grab/`) with compatibility redirects at `/v3.7-single/`, `/v3.3/`, and `/v3.7/` alongside `legacy/`.

## Deployed routes & build pipeline

| Route | Source | Runtime packaging | Status |
| :--- | :--- | :--- | :--- |
| `/` | [`index.html`](../../index.html) + [`src/main.ts`](../../src/main.ts) | Modular TypeScript + GLSL (`three@0.128.0` bundled by Vite, Tailwind compiled at build time, Tone.js loaded locally from `./vendor/Tone.min.js`) | Live default v3.7 studio |
| `/singles/` | [`singles/index.html`](../../singles/index.html) | Standalone single-file HTML studio index | Gallery index |
| `/singles/v3.7-single/` | [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html) | Previous single-file v3.7 studio (`../../vendor/three.min.js`, `../../vendor/Tone.min.js`, compiled Tailwind CSS) | Live single-file HTML archive (parity baseline) |
| `/singles/v3.3/` | [`singles/v3.3/index.html`](../../singles/v3.3/index.html) | Previous stable v3.3 baseline (`../../vendor/three.min.js`, `../../vendor/Tone.min.js`, compiled Tailwind CSS) | Live archive |
| `/singles/v3.7-hand-grab/` | [`singles/v3.7-hand-grab/index.html`](../../singles/v3.7-hand-grab/index.html) | Revised hand-grabbing studio (`v3.7-grab`), added after Phase 2 | Live |
| `/singles/v3.6-hand-grab/` | [`singles/v3.6-hand-grab/index.html`](../../singles/v3.6-hand-grab/index.html) | Example 2 (`v3.6-grab`) XPBD + 5-finger hand-grabbing studio (`../../vendor/three.min.js`, `../../vendor/Tone.min.js`) | Live Example 2 |
| `/v3.7/`, `/v3.7-single/`, `/v3.3/` | [`vite.config.ts`](../../vite.config.ts) (`legacyRedirectsPlugin`) | Build-time meta-refresh redirects to `/` and `/singles/` | Compatibility redirects |

## Slice & PR history on `main`

| Slice | PR | Scope |
| :--- | :---: | :--- |
| **S0 Golden fixtures** | `#24` | [`scripts/golden.mjs`](../../scripts/golden.mjs) captures deterministic rest poses, physics trajectories, 240-step fluid states, and OBJ/MTL/JSON outputs under `tests/fixtures/golden/`. |
| **S1 Core & state** | `#29` | [`core/math.ts`](../../src/core/math.ts), [`state/studioState.ts`](../../src/state/studioState.ts) (`STUDIO_VERSION`, defaults, typed store), `state/labels.ts`, `state/presets.ts`. |
| **S2 Anatomy** | `#36` | `meshBuffers.ts`, `evaluator.ts`, `torso.ts`, `limbsAndHead.ts`, `normals.ts`, `vertexColors.ts`, `morphology.ts`. |
| **S5 I/O** | `#37` | [`io/stateSerializer.ts`](../../src/io/stateSerializer.ts), [`io/objExporter.ts`](../../src/io/objExporter.ts), `state/storage.ts`. |
| **S6 Rendering** | `#38` | `sceneSetup.ts`, [`cameraOrbit.ts`](../../src/rendering/cameraOrbit.ts), `proceduralMaps.ts`, [`skinShader.ts`](../../src/rendering/skinShader.ts), `texturePresets.ts`, `framing.ts`, and 7 `?raw` GLSL chunks under `src/shaders/`. |
| **S3 Physics** | `#43` | [`physics/softBodySolver.ts`](../../src/physics/softBodySolver.ts): substepped viscoelastic solver, symmetric Jacobi shear/edge passes, pulse, gravity-anchor settle. |
| **S4 Bio-fluids** | `#44` | [`fluids/surfaceSampler.ts`](../../src/fluids/surfaceSampler.ts), [`fluids/fluidAppearance.ts`](../../src/fluids/fluidAppearance.ts), [`fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts), [`fluids/hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts). |
| **S7 Integration** | `#48` | Studio UI (`ui/sidebar.ts`, `ui/sync.ts`, `ui/snapshotsShelf.ts`, `ui/toast.ts`), `audio/tactileAudio.ts`, [`physics/interaction.ts`](../../src/physics/interaction.ts), [`debugHook.ts`](../../src/debugHook.ts), [`main.ts`](../../src/main.ts), and `/next/` verification harness. |
| **S8 Parity & swap** | `#52` (`#49`–`#51`) | `#49` [`scripts/parity-diff.mjs`](../../scripts/parity-diff.mjs) 12-view screenshot harness; `#50` root swap + `/singles/v3.7-single/` retention + test/smoke gate updates; `#51` documentation and wiki updates (this page). |

## Modular architecture & untangled boundaries

Phase 2 preserved exact formulas and evaluation order while enforcing strict boundaries checked statically by [`tests/src-hygiene.test.ts`](../../tests/src-hygiene.test.ts), [`tests/pages.test.ts`](../../tests/pages.test.ts), and [`tests/ui/studioMarkup.test.ts`](../../tests/ui/studioMarkup.test.ts):

- **Pure typed-array and math subsystems:** `core/`, `state/`, `anatomy/`, `physics/softBodySolver.ts`, `fluids/`, `io/`, and `audio/` take explicit inputs (`MeshBuffers`, state slices, options structs) and contain zero `document.` or `window.` references. DOM access is isolated to `src/ui/`, `src/rendering/`, `src/main.ts`, and `src/debugHook.ts`.
- **Single shared `MeshBuffers` contract:** [`src/anatomy/meshBuffers.ts`](../../src/anatomy/meshBuffers.ts) allocates one set of `Float32Array` / `Int8Array` / `Uint16Array` buffers (`VERT_COUNT = 7905`, `SEG_U = 92`, `SEG_V = 84`) passed explicitly through anatomy, physics, fluids, I/O, and Three.js geometry bindings.
- **Typed store:** [`createStudioStore()`](../../src/state/studioState.ts) centralises state via `get()`, `set()`, `patch()`, and subscriber listeners; no subsystem mutates store objects in place.
- **Decoupled fluid appearance:** [`fluidAppearance.ts`](../../src/fluids/fluidAppearance.ts) computes a plain `FluidAppearanceDescriptor` (`skinRoughness`, `clearcoat`, `clearcoatRoughness`, `dropletColorHex`, `trailColorHex`, `clearTrails`, `hudSubtitle`) so `fluids/` never imports `rendering/`. [`skinShader.ts`](../../src/rendering/skinShader.ts) applies those values to the single `skinMaterial`.
- **Injected RNG (`RngFn`) & `WetTrailContext2D`:** [`hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts) accepts an injected `RngFn` (`createMulberry32` in unit tests, `Math.random` at runtime) for deterministic replay, and [`wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) separates the red-channel evaporation buffer from optional 2D canvas callbacks.
- **Injected interaction & owned camera state:** [`cameraOrbit.ts`](../../src/rendering/cameraOrbit.ts) encapsulates `OrbitState`; [`interaction.ts`](../../src/physics/interaction.ts) binds to an injected `InteractionPointerTarget` and passes `SoftBodyInteractionInput` into `stepSoftBodyPhysics()`, which returns `{ peakDispMm, peakPressureKPa }`.
- **Static hygiene & DOM markup gates:** `src-hygiene.test.ts` enforces zero placeholders, a single `STUDIO_VERSION` across `src/`, `index.html`, and `singles/v3.7-single/index.html`, zero `alert()`/`confirm()` calls, zero GLSL `r1`/`r2` variables, no scientific float literals in `src/shaders/*.glsl`, no unexplained `any`, and the DOM boundary. `studioMarkup.test.ts` asserts every element `id`, `data-*` attribute, and `[data-fem-only]` marker matches `singles/v3.7-single/index.html`.

## Golden-fixture parity (`S0` → `S2`/`S3`/`S4`/`S5`)

| Subsystem | Test suite | Golden coverage & verified invariants |
| :--- | :--- | :--- |
| **Anatomy** (`S2`) | [`tests/anatomy/golden.test.ts`](../../tests/anatomy/golden.test.ts) | All `30` configs in [`anatomy.json`](../../tests/fixtures/golden/anatomy.json) (`5` parts × `3` genders `{0, 0.5, 1}` × `2` ages `{26, 75}`) match bit-exact `Float32Array` SHA-256 and stride-7 samples, plus `3` full base64 `restPos` buffers byte-for-byte; L/R mirror error `< 1e-5`, positive signed volume (outward CCW winding), identical seam columns `i = 0` and `i = SEG_V`, and zero `NaN`s. |
| **Physics** (`S3`) | [`tests/physics/golden.test.ts`](../../tests/physics/golden.test.ts), [`tests/physics/solverChecks.test.ts`](../../tests/physics/solverChecks.test.ts) | All `5` trajectories in [`physics.json`](../../tests/fixtures/golden/physics.json) (`idle`, `pulse`, `poke`, `poke-extreme`, `poke-dt25`) match bit-exact `Float32Array` SHA-256 and `< 1e-5` position error; regression checks pass for `#15` (edge stretch ≤ `3.0×`), `#20` (mirror-symmetric pulse), `#21` (gravity-anchor settle `< 0.01 mm`), and `#22` (60 fps vs. 25 fps substep consistency). |
| **Bio-fluids** (`S4`) | [`tests/fluids/golden.test.ts`](../../tests/fluids/golden.test.ts), [`tests/fluids/surfaceSampler.test.ts`](../../tests/fluids/surfaceSampler.test.ts) | 240-step `sweat` trajectory (`0.6` secretion, `0.5` wetness) in [`fluids.json`](../../tests/fixtures/golden/fluids.json) matches all `132` active droplets (`detached` exact; `u`, `v`, `vu`, `vv`, `mass` within `< 1e-5`), seam continuity across `v = 0 / 1`, and clean evaporation to `0` at droplet density `0` (`#19` / B1). |
| **I/O** (`S5`) | [`tests/io/stateSerializer.test.ts`](../../tests/io/stateSerializer.test.ts), [`tests/io/objExporter.test.ts`](../../tests/io/objExporter.test.ts), [`tests/io/objFullParity.test.ts`](../../tests/io/objFullParity.test.ts) | Byte-identical JSON (`default` and `profile`), `.mtl` material definitions, and full Wavefront `.obj` SHA-256 (`default` and `profile`), plus rest-pose vs. deformed `vn` separation (`computeRestNormals`), `BioMorph_Dermis` / `BioMorph_Areola` groups, `# BIOMORPH_META`, and merged `BioMorph_BioFluid` (`BioMorph_Droplets` + `BioMorph_Rivulets`) export. |

### Wet-trail software buffer (`Uint8Array` + `ImageData`)

In [`wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) and [`main.ts`](../../src/main.ts), wet trails are maintained in an in-memory `256×256` `Uint8Array` red-channel buffer with explicit multiplicative decay (`Math.floor(current * retain)`) and synced into the 2D `<canvas>` texture via `ImageData` (`putImageData`) on paint/evaporation/clear events. Unlike repeated low-alpha black `fillRect` compositing over an 8-bit Skia canvas (which stalled at `red = 18` under Chrome 159 Skia RGBA8 quantization), the software red-channel buffer decays cleanly all the way to `0` while driving the exact same `THREE.CanvasTexture` (`uFluidTrailMap`) in the skin shader.

## 12-view screenshot parity (`S8a`)

[`scripts/parity-diff.mjs`](../../scripts/parity-diff.mjs) compares `singles/v3.7-single/?debug` (baseline **A**) against `/?debug` (candidate **B**) in headless Chromium (SwiftShader) under a deterministic virtual `performance.now()` clock and queued `requestAnimationFrame` (`dt = 1/60` per frame). Thresholds (`PHASE2_PLAN.md` Decision #2): mean absolute RGB diff `<= 1.5/255`, max `64×64` tile mean diff `<= 6.0/255`, and `0` page/console/request errors on both sides.

| Device | View | Mean abs diff (`/255`) | Max `64×64` tile diff (`/255`) | Status |
| :--- | :--- | :---: | :---: | :---: |
| `desktop` (`1400×900`) | `tab-anatomy-torso` | `0.0000` | `0.0000` | PASS |
| `desktop` (`1400×900`) | `tab-physics` | `0.0000` | `0.0000` | PASS |
| `desktop` (`1400×900`) | `tab-fluids` | `0.0000` | `0.0000` | PASS |
| `desktop` (`1400×900`) | `tab-textures` | `0.0000` | `0.0000` | PASS |
| `desktop` (`1400×900`) | `part-arm` | `0.0000` | `0.0000` | PASS |
| `desktop` (`1400×900`) | `part-head` | `0.0000` | `0.0000` | PASS |
| `iphone13` (`1170×1992`) | `tab-anatomy-torso` | `0.0000` | `0.0000` | PASS |
| `iphone13` (`1170×1992`) | `tab-physics` | `0.0000` | `0.0000` | PASS |
| `iphone13` (`1170×1992`) | `tab-fluids` | `0.0000` | `0.0000` | PASS |
| `iphone13` (`1170×1992`) | `tab-textures` | `0.0014` | `0.0520` | PASS |
| `iphone13` (`1170×1992`) | `part-arm` | `0.0000` | `0.0008` | PASS |
| `iphone13` (`1170×1992`) | `part-head` | `0.0000` | `0.0000` | PASS |

Errors reported: `0` on `singles/v3.7-single/?debug`, `0` on `/?debug`.

## Swap verification gates (`S8b`)

- **`npm run typecheck`**: passed (`tsc --noEmit` with `strict: true`).
- **`npm test`**: `24` test files, `331` tests passed.
- **`npm run build`**: passed (builds `/`, `/singles/`, `/singles/v3.7-single/`, `/singles/v3.3/`, `/singles/v3.6-hand-grab/`, and compatibility redirects into `dist/`).
- **`npm run smoke`** ([`scripts/smoke.mjs`](../../scripts/smoke.mjs)): `5/5` targets passed (`v3.7`, `v3.7-mobile`, `v3.7-shader-fallback`, `v3.3`, `v3.7-single`), including all `?debug` invariants, `scripts/checks/*.mjs`, iPhone 13 full shader compilation, and simulated skin-shader link failure triggering the announced standard-skin fallback.

## Later additions

The Hand tool was added after this swap and has no counterpart in the baseline. `npm run parity` hides its button and the tool icons on both pages, so it still checks everything that was ported.

## See also

- [Phase 2 plan](../PHASE2_PLAN.md)
- [Findings: Code vs theory](Findings-Code-vs-Theory.md)
- [Findings: Guardrails](Findings-Guardrails.md)
- [Findings: v3.7 review](Findings-v3.7-Review.md)
- [Wiki home](Home.md)
