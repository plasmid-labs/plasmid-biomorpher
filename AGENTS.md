# AGENTS.md — BioMorph 3D

Read this before changing anything. Full project context, sources and the phased plan live in
[`docs/REPO_BOOTSTRAP.md`](docs/REPO_BOOTSTRAP.md).

## Current repository state (Milestone 0 — deployable prototypes)

| Path | What it is | Editable? |
| :--- | :--- | :--- |
| `index.html` | **v3.7** studio (Grok Build repair of the broken WIP + review fixes), served at the site root. Single-file app; CDN tags swapped for local vendor libs + compiled Tailwind. Review (closed): `docs/REVIEW_v3.7.md`. `?debug` exposes `window.__biomorph` for automated checks. | Yes |
| `v3.3/index.html` | **v3.3** previous stable studio, served at `/v3.3/`. | Yes |
| `v3.7/index.html` | Redirect to the root, for old `/v3.7/` links. | Yes |
| `legacy/*.html` | Verbatim archives: `biomorph_v3_3_stable.html`, `biomorph_v3_7_wip.html` (broken), `biomorph_v3_7_grok_repair.html`. | **Never edit** |
| `scripts/copy-vendor.mjs` | Copies `three@0.128.0` and `tone@14.8.49` from `node_modules` to `public/vendor/` (gitignored). | Yes |
| `scripts/smoke.mjs` | Headless Chromium smoke test of `dist/` under a sub-path (page errors, console errors, blank canvas) plus v3.7 invariants via `?debug`: L/R mirror error < 1e-5 for all parts/genders/shapes, outward winding, no NaN, sampler seam continuity, settings + camera round-trip, OBJ/MTL structure + rest-pose normals, fluid flow + evaporation; emulated-iPhone full-shader check; simulated skin-shader link failure → announced fallback. | Yes |
| `docs/REVIEW_v3.7.md` | Feature-by-feature review of v3.7 against the spec, with open gaps. | Yes |
| `docs/wiki/` | Wiki: theory per subsystem, findings (review, audit, guardrails, code-vs-theory), sources. Update the matching theory page and add findings in the same PR as any behaviour change. | Yes |
| `docs/PHASE2_PLAN.md` | Slice-by-slice plan for the modular TypeScript port (golden-fixture parity, model per slice). | Yes |
| `src/` | Phase 2 modular port (in progress). S1 done: `core/math.ts`, `state/studioState.ts` (types, defaults, `STUDIO_VERSION`, typed store), `state/labels.ts`, `state/presets.ts`. Not wired into any page yet. | Yes |
| `tests/` | Vitest gates (placeholders, single `STUDIO_VERSION`, no CDN scripts, single `skinMaterial`, no `alert`, no GLSL `r1`/`r2`); `src-hygiene.test.ts` applies the same rules plus no-`any`, no scientific GLSL floats and the DOM boundary to `src/**`; golden fixtures in `tests/fixtures/golden/` (`npm run golden -- --check`). | Yes |

Commands: `npm run dev` · `npm run build` · `npm run typecheck` · `npm test` · `npm run smoke` (after build).

The site deploys from `main` via `.github/workflows/pages.yml`. Keep `base: './'` in `vite.config.ts`
and keep every asset path relative so the build works under `https://<owner>.github.io/<repo>/`.

Next milestone: Phase 2 — follow `docs/PHASE2_PLAN.md`. Suspected bugs B1–B4 in `docs/wiki/Findings-Code-vs-Theory.md` should be filed and fixed before or with the matching slice.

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
- **Non-Blocking UX:** Never use `window.alert()` or `window.confirm()`; route all feedback through the in-app toast banner.
