# AGENTS.md — BioMorph 3D

Read this before changing anything. Full project context, sources and the phased plan live in
[`docs/REPO_BOOTSTRAP.md`](docs/REPO_BOOTSTRAP.md).

## Current repository state (Phase 2 complete — modular TypeScript studio at root)

| Path | What it is | Editable? |
| :--- | :--- | :--- |
| `index.html` + `src/` | **v3.7** modular TypeScript + GLSL studio (Phase 2 slices S0–S8 complete), served at the site root (`/`). `src/main.ts` wires `core/`, `state/`, `anatomy/`, `physics/`, `fluids/`, `io/`, `rendering/`, `shaders/`, `audio/`, and `ui/`. Vite bundles `three@0.128.0` and compiles Tailwind at build time; Tone.js loads locally from `./vendor/Tone.min.js`. `?debug` exposes `window.__biomorph` (`src/debugHook.ts`) for automated checks. The Hand tool (`src/physics/handGrab/`, arm and leg only, `?tool=hand`) runs the `v3.7-hand-grab` solver; `solver.ts` must stay bit-identical in behaviour to `createGrabSolver` in that page. | Yes |
| `singles/index.html` | Single-file HTML studio gallery index (`/singles/`). | Yes |
| `singles/v3.7-single/index.html` | Archived single-file HTML **v3.7** studio (Grok Build repair + review fixes), kept as a live archive and parity baseline at `/singles/v3.7-single/`. Loads `../../vendor/three.min.js` and `../../vendor/Tone.min.js`. | Archive (parity baseline) |
| `singles/v3.3/index.html` | Archived single-file HTML **v3.3** previous stable studio, kept as a live archive at `/singles/v3.3/`. | Archive |
| `singles/v3.7-hand-grab/index.html` | **v3.7-grab** hand-grabbing studio (`/singles/v3.7-hand-grab/`): non-penetrating capsule contact, force-limited two-way hand, fixed 1/120 s ticks, mouse and multi-touch control. `createGrabSolver` has no DOM or Three.js dependency. `?debug` exposes `window.__biomorphHandGrab`; `?demo=0` skips the demo; `?quality=low\|high` sets the mesh. | Yes |
| `singles/v3.6-hand-grab/index.html` | Previous Example 2 (**v3.6-grab**, superseded; known penetration) standalone XPBD soft-body, 17-capsule hand SDF, friction ellipsoid & kPa pressure studio (`/singles/v3.6-hand-grab/`). Loads `../../vendor/three.min.js` and `../../vendor/Tone.min.js`. `?debug` exposes `window.__biomorphHandGrab`. | Yes |
| `vite.config.ts` (`legacyRedirectsPlugin`) | Emits compatibility redirects (`/v3.7/` → `../`, `/v3.7-single/` → `../singles/v3.7-single/`, `/v3.3/` → `../singles/v3.3/`) in `dist/` at build time. | Yes |
| `legacy/*.html` | Verbatim archives: `biomorph_v3_3_stable.html`, `biomorph_v3_6_hand_grab_raw.html`, `biomorph_v3_7_wip.html` (broken), `biomorph_v3_7_grok_repair.html`. | **Never edit** |
| `scripts/copy-vendor.mjs` | Copies `three@0.128.0` and `tone@14.8.49` from `node_modules` to `public/vendor/` (gitignored). | Yes |
| `scripts/smoke.mjs` | Headless Chromium smoke test of `dist/` under a sub-path (page errors, console errors, blank canvas) across `v3.7` (`?debug` invariants + `scripts/checks/*.mjs`), `v3.7-mobile` (iPhone 13 full-shader check), `v3.7-hand` and `v3.7-hand-touch` (Hand tool with real mouse and iPhone 13 multi-touch input), `v3.7-shader-fallback` (simulated skin-shader link failure → announced fallback), `v3.3`, `v3.7-single`, `v3.6-hand-grab`, `v3.7-hand-grab` (real mouse input) and `v3.7-hand-grab-touch` (iPhone 13 multi-touch). Pass names to run a subset: `npm run smoke -- <name>...`. | Yes |
| `scripts/parity-diff.mjs` | Headless Chromium 12-view screenshot diff (`npm run parity`) comparing `singles/v3.7-single/?debug` vs root `?debug` across Desktop (`1400×900`) and iPhone 13 (`1170×1992`) with deterministic virtual clock + rAF queue (thresholds: mean ≤ 1.5/255, 64×64 tile ≤ 6.0/255). | Yes |
| `docs/REVIEW_v3.7.md`, `docs/REVIEW_v3.6_hand_grab.md`, `docs/REVIEW_v3.8_nedo_cloth.md` | Feature-by-feature reviews of v3.7 (closed), Example 2 `v3.6-grab` (superseded, see `docs/wiki/Findings-Hand-Grab-v3.7.md`), and PR #56 Phase 3 `v3.8` NeDO cloth (**open**: defects **B-NC1–B-NC10**, do not merge as submitted). | Yes |
| `docs/wiki/` | Wiki: theory per subsystem (skin, anatomy, soft-body, XPBD hand grabbing, fluids, planned cloth/NeDO spec), findings (v3.7 review, XPBD hand-grab review, hand-grab v3.7, v3.8 NeDO cloth review, audit, guardrails, code-vs-theory, Phase 2 parity, NeDO research), sources. Synced to GitHub Wiki via `scripts/build-wiki.mjs`. Update the matching theory page and add findings in the same PR as any behaviour change. | Yes |
| `docs/PHASE2_PLAN.md` | Slice-by-slice plan for the modular TypeScript port (S0–S8 complete; golden-fixture + screenshot parity proven). | Yes |
| `docs/PHASE3_NEDO_CLOTH_PLAN.md` | NeDO deep research & slice-by-slice Phase 3 (`v3.8`) plan (`S0`–`S9`) for hybrid WebGPU/CPU cloth, two-way soft-tissue compression, wet-trail absorption & opt-in volumetric Neo-Hookean mode. | Yes |
| `docs/PHASE3_REWORK_PLAN.md` | Handoff plan after the v3.8 review rejected PR #56: owner decisions `D1`–`D4` (all taken), the weight decoupling contract (§2) and rework slices `R0`–`R6` with gates. **Start here to resume Phase 3.** | Yes |
| `tests/` | Vitest suite (`29` test files, `458` tests): unit and golden-fixture parity (`tests/fixtures/golden/`, `npm run golden -- --check`), `pages.test.ts` (placeholders, single `STUDIO_VERSION`, no CDN scripts, single `skinMaterial`, no `alert`, no GLSL `r1`/`r2`), `src-hygiene.test.ts` (same rules + no unexplained `any`, no scientific GLSL floats, DOM boundary on `src/**`), and `ui/studioMarkup.test.ts` (DOM ID/`data-*` parity with `singles/v3.7-single/index.html`). | Yes |

Commands: `npm run dev` · `npm run build` · `npm run typecheck` · `npm test` · `npm run smoke` · `npm run parity` (last two after build).

The site deploys from `main` via `.github/workflows/pages.yml`. Keep `base: './'` in `vite.config.ts`
and keep every asset path relative so the build works under `https://<owner>.github.io/<repo>/`.

Next milestone: **Phase 3**, on hold until the owner resumes it ([`docs/PHASE3_REWORK_PLAN.md`](docs/PHASE3_REWORK_PLAN.md) — CPU + WebGPU cloth, slices `R0`–`R6`; it supersedes the slices of [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](docs/PHASE3_NEDO_CLOTH_PLAN.md)) alongside **Milestone 2** (`docs/REPO_BOOTSTRAP.md` §2 — glTF 2.0 export, CC0-1.0 morph targets, MCP / agent control surface, and evaluating a Three.js upgrade beyond r128) and remaining post-parity cleanups in `docs/wiki/Findings-Code-vs-Theory.md` (e.g., B5 and HUD `kPa` relabeling). Keep `singles/v3.3/index.html` (`/singles/v3.3/`), `singles/v3.7-single/index.html` (`/singles/v3.7-single/`), `singles/v3.6-hand-grab/index.html` (`/singles/v3.6-hand-grab/`), `singles/v3.7-hand-grab/index.html` (`/singles/v3.7-hand-grab/`), and `legacy/*.html` intact.

## 6. Critical Engineering Rules & Hard-Won Bug Guardrails (`AGENTS.md`)

During iterative prototyping of v3.0–v3.7, several subtle WebGL, Three.js, and geometric bugs occurred. **The LLM agent MUST strictly obey every rule below to prevent regressions:**

### 6.1 Three.js & GLSL Shader Guardrails
1. **Never Name GLSL Variables `r1` or `r2` (Three.js r128 Macro Collision):** Three.js r128 defines `#define r1 0.8` inside `cube_uv_reflection_fragment` without `#undef`ing it. Declaring `vec3 r1` in a fragment shader fails WebGL compilation with `'0.8' : syntax error`. Always prefix custom shader locals (e.g., `skinTanU`, `skinTanV`, `skinGradR1`).
2. **Avoid Scientific Float Literals in Mobile GLSL (`1e-8`):** Some WebGL2/ANGLE drivers mis-lex tiny exponential literals inside injected shader chunks. Use explicit decimal floats such as `0.0000001`.
3. **Three.js r128 `MeshPhysicalMaterial.sheen` Type:** In r128, `.sheen` expects a `THREE.Color` or `null`, **not** a scalar `number` (passing a number throws `TypeError: The object must have a callable @@iterator property`). Keep vellus peach-fuzz sheen in the custom GLSL shader (`uVellusSheen`), or verify the exact API if upgrading Three.js.
4. **Correct Shader Injection Hooks & Real Scene Lights:**
   - In Three.js r128, `#include <lights_fragment_end>` reads real `directionalLights[li]` directly so 6-Gaussian SSS and specular highlights track scene lights accurately.
   - Never hardcode camera-locked lights in the fragment shader.
   - Never double-multiply `diffuseColor` when `uHasCustomTex == 1`.
   - Always clamp `pow(base, exp)` bases to `>= 0.0001` and guard `normalize()` lengths to avoid GPU `NaN` pixels.
5. **No Hardware 2x2 Pixel-Quad Bump Aliasing:** Never compute procedural pore normals via `dFdx(hCenter)` / `dFdy(hCenter)` on high-frequency Voronoi noise—it produces visible $2 \times 2$ mosaic blocks. Always compute symmetric central-difference analytical UV derivatives `(hU1 - hU0) / (2 * epsU)` and project onto orthonormal tangent vectors `(skinTanU, skinTanV)`.
6. **Seamless Cylindrical UV Filtering:** Keep the UV seam on the posterior spine ($\theta = \pi$), wrap `dUvX.x` / `dUvY.x` into $[-0.5, 0.5]$, make Voronoi hashing periodic across `periodX`, and compute `fwidth` using circular harmonics $(\cos(2\pi u), \sin(2\pi u)) / (2\pi)$ so no vertical LOD strip appears across the seam.

### 6.2 Linear Color Space Guardrail
- When `renderer.outputEncoding = THREE.sRGBEncoding` (or `THREE.SRGBColorSpace` in modern Three.js), **always** convert sRGB vertex colors (dermis tones, nipple-areola pigmentation, stress heatmap) via `.convertSRGBToLinear()` before writing to `geometry.attributes.color`. Skipping this causes double-gamma encoding and severely washes out skin tones.
- Keep `clearcoat = 0.0` on dry skin and couple specular/IBL reflectance cleanly to `uSebumSpec` and `localWetFilm` so shadows stay rich and sculptural.

### 6.3 Anatomical & Mesh Topology Guardrails
1. **Outward CCW Winding & Watertight Poles:** Always verify outward-facing CCW triangle winding (inverting it triggers `FrontSide` backface culling and makes the body look like a transparent hollow shell). Always keep smooth `capFactor` closures at $u = 0$ and $u = 1$ and call `stitchSeamNormals()` after `computeVertexNormals()`.
2. **Continuous $C^\infty$ Breast Profile (No Horizontal Cut Seam):** Never branch upper/lower breast geometry with an `if (eta >= 0)` split. Use a single smooth hyperbolic tangent pole transition:
   $$t_{\text{lower}} = 0.5 - 0.5 \tanh(1.65 \cdot v_{\text{norm}})$$
3. **Vertex-Resolvable Landmarks:** Ensure fine anatomical landmarks (nipple papilla radius, hooded umbilicus pit) remain wider than the horizontal mesh vertex spacing ($\Delta \theta = 2\pi / \text{SEG\_V}$) so they do not alias or vanish between grid columns.
4. **No Grid UV Warping or Hard Cutoff Normal Smoothing:** Do not warp `(u, theta)` sampling grids or apply threshold-clipped chest normal smoothing (`zVal < 0.02`), which introduce visible side ridges and uneven quad pinching.

### 6.4 Code Hygiene, Licensing & Versioning Guardrails
- **Zero Placeholder Comments:** Never leave `// ... existing code ...` markers or partial diff snippets in committed files.
- **Zero Duplicate Declarations:** Keep exactly one `skinMaterial`, one `dropletInstanced`, one `updateBioFluids`, and one export handler.
- **Explicit Sub-Version Tracking:** Maintain a single `STUDIO_VERSION` constant propagated to the `<title>`, HUD version badge, `.OBJ` header, and `.JSON` snapshots.
- **Strict Clean-Room Licensing:** Keep application source code under a permissive license (Apache-2.0 / MIT). If external human base meshes or morph targets are added later, use strictly **CC0-1.0** verified assets (following OxiHuman's provenance model) and **never** import MakeHuman AGPL-3.0 application code or restricted SMPL/SMPL-X/STAR assets.
- **Third-Party Trained Weights Stay Decoupled:** Neural-network weights trained by others on restricted data (e.g., NeDO, trained with SMPL/AMASS) may be used only in the deployed demo, disclosed, and fetched by an explicit opt-in build step. Never commit them, bundle them in a default build, or give library code a default URL to them. Contract: [`docs/PHASE3_REWORK_PLAN.md`](docs/PHASE3_REWORK_PLAN.md) §2.
- **Non-Blocking UX:** Never use `window.alert()` or `window.confirm()`; route all feedback through the in-app toast banner.
