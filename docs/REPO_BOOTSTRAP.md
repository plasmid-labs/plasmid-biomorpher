# BioMorph 3D — Project Context, Sources & LLM Repository Bootstrap Guide

> **Purpose of this document:** Hand this file to a coding LLM or engineering agent alongside the two exported HTML prototypes (`index.html` v3.3 and `biomorph_v3_3_copy.html` v3.7) to initialize a clean, modular, version-controlled repository for **BioMorph 3D**.

---

## 1. Project Context

**BioMorph 3D** is an interactive, real-time 3D web studio for **parametric human anatomy sculpting**, **physically based multilayer skin rendering**, **viscoelastic soft-body tissue simulation**, and **surface bio-fluid hydrodynamics**.

The prototype was iteratively developed as a self-contained single-file HTML5/WebGL application (`Three.js r128`, `Tailwind CSS`, `Tone.js`) so it could run directly in desktop and mobile browsers without a build server. As the feature set matured—spanning custom GLSL subsurface scattering shaders, bilateral mirror-coherent anatomical evaluators, Kelvinlet soft-body physics, multi-mesh `.OBJ` export, and continuous manifold fluid flow—the single-file prototype hit maintainability limits.

This project also serves as the interactive web sandbox and shader/biomechanics reference for a broader open-source 3D character pipeline targeting **Linux/cross-platform real-time engines** (CRYENGINE 5, Unreal Engine via `glTFRuntime`, Blender via MCP, and clean-room Rust/WASM parametric body synthesis modeled after `OxiHuman`).

### Current Prototype State (Handoff Snapshot)

You will receive two HTML files from the prototyping phase:

| File | Version | Status | What It Contains |
| :--- | :--- | :--- | :--- |
| `index.html` | **v3.3** | **STABLE BASELINE (Working)** | Complete, syntax-verified application. Watertight 5-segment parametric anatomy (`torso`, `arm`, `leg`, `head`, `glutes`), true linear-space skin color pipeline, 6-Gaussian 3-layer multipole SSS, Kelemen/Szirmay-Kalos Beckmann specular BRDF, 2-octave periodic Voronoi dermal pores with central-difference UV bump mapping, viscoelastic soft-body physics, basic droplet simulation, and `.OBJ + Sim` export/import. |
| `biomorph_v3_3_copy.html` | **v3.7** | **BROKEN WORKING COPY (Reference Only)** | Contains valuable incremental upgrades from **v3.4–v3.7** (exact bilateral breast symmetry, centered frontal camera + X-offset slider, multi-mesh `.OBJ` + JSON Settings Shelf, and continuous bilinear manifold bio-fluid hydrodynamics with wet-trail skin film shader), **but is currently non-functional** due to truncated diff placeholders (`// ... existing code ...`) and duplicated shader/droplet blocks. |

**Rule of Thumb for Bootstrap:** Treat `index.html` (**v3.3**) as the authoritative working source of truth, and cleanly extract/re-implement the **v3.4–v3.7** feature designs from `biomorph_v3_3_copy.html` into dedicated modules.

---

## 2. Project Objectives

### Primary Objectives (Milestone 1 — Clean Modular Repo & v3.7 Feature Parity)
1. **Modularize the Codebase:** Migrate from monolithic single-file HTML into a well-structured TypeScript + Vite (or clean ES Modules) project while retaining an optional single-file HTML bundle output (`vite-plugin-singlefile`) for easy offline sharing.
2. **Preserve v3.3 Visual & Geometric Stability:** Maintain 100% parity with v3.3's watertight outward-facing geometry, linear-space skin chroma, 6-Gaussian multipole subsurface scattering, and 60 FPS interactive soft-body physics.
3. **Cleanly Port & Repair v3.4–v3.7 Upgrades:**
   - **v3.4 Bilateral Symmetry:** Eliminate midline floating-point snap (`Math.sin(2 * Math.PI)`) via independent L/R breast & pectoral evaluation blended with a $C^1$ partition of unity, mirror quad triangulation diagonals across the sagittal plane, switch Pass 2 physics shear coupling to a symmetric Jacobi buffer (`dispBuf`), and expose the **Bilateral Breast Symmetry** slider (`0.00` locked symmetric by default).
   - **v3.5 Centered Framing & Alignment:** Set default frontal camera yaw to $\theta = 0.0$ (eliminating perspective parallax shift against the belly/midline) and add the **Chest / Bust Horizontal Center (X)** slider (`chestOffsetX`).
   - **v3.6 Multi-Mesh `.OBJ` & Settings Library:** Export anatomical meshes with stitched smooth vertex normals (`vn`), Dermis/Areola Wavefront material groups, optional live-deformed vs. rest pose, and optional baked world-space bio-fluid droplet meshes. Add full JSON settings serialization and a persistent **Saved Settings Shelf** (`.OBJ`, `.JSON`, and Pack export/import).
   - **v3.7 Continuous Manifold Bio-Fluid Hydrodynamics:** Replace discrete vertex-grid droplet snapping with continuous bilinear surface sampling (`sampleSurfaceContinuous`), 2-substep semi-implicit Euler steepest-descent gravity advection, capillary stick-slip adhesion, droplet coalescence, overhang detachment dripping, meniscus flattening/elongation, tapered rivulet wakes (`trailInstanced`), and a real-time evaporating UV-space wet-trail film texture (`uFluidTrailMap`) coupled into the skin shader.
4. **Automated Verification:** Add headless build checks, TypeScript strict-mode validation, GLSL shader compilation verification, and geometry invariant tests (winding order, symmetry error $< 10^{-5}$, zero `NaN` vertices/normals).

### Secondary Objectives (Milestone 2 — Ecosystem & Pipeline Integration)
1. **glTF 2.0 / GLB Export:** Add standard `.glb` export (mesh, vertex colors/textures, PBR/clearcoat extensions, and morph targets) compatible with Blender, Unreal Engine (`glTFRuntime`), and CRYENGINE.
2. **Clean-Room Parametric Morph Targets:** Support importing CC0-1.0 morph target packs (e.g., `OxiHuman` `.ohpk` / MakeHuman CC0 `.target` deltas) using linear blend shapes:
   $$V_{\text{final}} = V_{\text{base}} + \sum_{i=1}^{N} w_i \cdot \Delta V_i$$
3. **MCP / Agent Control Surface:** Expose a clean JSON state schema and optional Model Context Protocol (MCP) / WebSocket bridge so external LLM agents or Blender-MCP workflows can drive anatomy, skin optics, physics, and fluid parameters programmatically.
4. **Upgrade Path for Rendering:** Evaluate upgrading from `Three.js r128` to a modern `Three.js` release (r170+) or `WebGPU` (`wgpu`) once v3.7 parity is verified, taking care to map shader chunks (`#include <opaque_fragment>` vs. `#include <output_fragment>`) and `MeshPhysicalMaterial` API changes cleanly.

---

## 3. Technical & Research Sources

All rendering, anatomical, geometric, and pipeline decisions in BioMorph 3D are grounded in the following sources:

### 3.1 Physically Based Skin Rendering & Microstructure
- **NVIDIA GPU Gems 3, Chapter 14** — Eugene d'Eon & David Luebke (2007), *"Advanced Techniques for Realistic Real-Time Skin Rendering"*.
  - Source of the **6-Gaussian 3-layer multipole subsurface scattering diffusion profile** (`w1..w6`, normalized RGB weights across epidermis, dermis, and subcutaneous tissue).
  - Source of the **Kelemen / Szirmay-Kalos (2001)** analytic specular BRDF using Beckmann NDF and Schlick Fresnel ($F_0 = 0.028$, dielectric skin $\eta = 1.4$).
  - Enforces strict **linear-space lighting and albedo working pipeline** prior to sRGB output encoding and tone mapping.
- **Multiscale Microfacet NDF & Bump Filtering** — Tobias Zirr & Anton Kaplanyan; Jan Kautz & Hans-Peter Seidel; Toksvig normal distribution variance conservation.
  - Basis for `fwidth` footprint LOD fading and folding sub-pixel pore normal variance into effective macroscopic roughness $m_{\text{eff}} = \sqrt{m^2 + \sigma_{\text{filtered}}^2}$ to prevent specular aliasing/shimmering at distance.
- **MPFB2 (MakeHuman Plugin for Blender 2)** — Procedural enhanced skin reference for dermal mottling, melanin micro-variation, *sulci cutis*, and vascular/capillary undertone maps.
- **CRYENGINE 5 Shader & PBS Documentation** — Reference for `HumanSkin` shader architecture, Physically Based Shading (PBS) texture calibration, and real-time Linux/engine target parity.

### 3.2 Parametric Anatomy, Geometry Processing & Clean-Room Architecture
- **OxiHuman** (`github.com/cool-japan/oxihuman`, Apache-2.0) — Clean-room Rust/WASM parametric human generator architecture demonstrating strict licensing separation: Apache-2.0 engine code consuming **CC0-1.0** public-domain MakeHuman base topology and `.target` vertex morph deltas (verified via SHA-256 provenance manifests; zero AGPL code, zero SMPL/SMPL-X/STAR assets).
- **libigl** (`github.com/libigl/libigl`, MPL-2.0) — C++ geometry processing library reference for differential surface solvers, harmonic/Laplacian smoothing, and Bounded Biharmonic Weights (Jacobson et al., 2011).
- **Anatomy Transfer** — Dicko Ali, Tiantian Liu, Benjamin Gilles, Marie-Paule Cani (2013), *ACM Transactions on Graphics* — Reference for anatomical layering (bone, muscle, fat thickness, skin boundary).
- **Implicit Surfaces & Pattern Formation** — Smooth-min SDF blending:
  $$\text{smin}(a, b, k) = -k \cdot \ln\left(e^{-a/k} + e^{-b/k}\right)$$
  and Gray-Scott reaction-diffusion systems (Turing 1952; Gray & Scott 1984; Turk 1991) for future procedural biological surface extensions.

### 3.3 Animation, Rigging & AI-Driven 3D Workflows
- **MCP for Blender** (`github.com/ahujasid/mcp-for-blender`, MIT) — Model Context Protocol server pattern for LLM-driven 3D scene and parameter manipulation.
- **glTFRuntime** (`github.com/rdeioris/glTFRuntime`, MIT) — Runtime glTF 2.0 / GLB ingestion with PBR, morph targets, clearcoat, IOR, and sparse accessors.
- **Roboticela Animator** (`github.com/Roboticela/Animator`) & **Tencent HY-Motion 1.0** (`github.com/Tencent-Hunyuan/HY-Motion-1.0`, Apache-2.0) — Reference architectures for cross-platform 3D animation authoring and flow-matching text-to-motion generation.
- **Shards Asset Toolkit** (`github.com/AdamJSturrock/shards-asset-toolkit`) — Reference optimization pipeline (KTX2/Basis Universal textures, `EXT_meshopt_compression`, and automated Blender rigging).

---

## 4. Recommended Repository Structure

When initializing the new repository, organize the codebase cleanly by domain:

```text
biomorph-3d/
├── README.md                        # User-facing overview, screenshots & quickstart
├── AGENTS.md                        # Copy/link of LLM engineering rules & invariants (Section 6)
├── LICENSE                          # Apache-2.0 or MIT (keep clean-room license boundary)
├── package.json                     # Vite, TypeScript, Tailwind CSS, Three.js, Tone.js, Vitest
├── tsconfig.json                    # Strict TypeScript config
├── vite.config.ts                   # Standard dev/build + optional single-file HTML target
├── index.html                       # Clean Vite entry shell
├── legacy/
│   ├── biomorph_v3_3_stable.html    # Untouched archive of working v3.3 baseline
│   └── biomorph_v3_7_wip.html       # Archive of broken v3.7 prototype for feature extraction
├── docs/
│   ├── REPO_BOOTSTRAP.md            # This document
│   ├── SKIN_SHADER_SPEC.md          # GPU Gems 3 6-Gaussian SSS + Voronoi NDF math notes
│   └── PROVENANCE.md                # License & asset provenance policy (CC0 / clean-room)
├── src/
│   ├── main.ts                      # App bootstrap, 60 FPS loop, ResizeObserver, telemetry HUD
│   ├── state/
│   │   ├── studioState.ts           # Typed StudioState schema, defaults, STUDIO_VERSION
│   │   ├── presets.ts               # Optics presets, Biomechanical presets, Fluid profiles
│   │   └── storage.ts               # Persistent Saved Settings Shelf (localStorage + JSON pack)
│   ├── rendering/
│   │   ├── sceneSetup.ts            # WebGLRenderer (sRGB + ACES), PMREM studio env, 3-point lights
│   │   ├── cameraOrbit.ts           # Centered orbit camera (theta=0, phi=1.50), touch & pinch
│   │   ├── proceduralMaps.ts        # Neutral, Clean Dermis, MPFB Pores & Vascular CanvasTextures
│   │   └── skinShader.ts            # Custom MeshPhysicalMaterial + GLSL chunk injection
│   ├── shaders/
│   │   ├── skinCommon.glsl          # Periodic Voronoi, sulci cutis, Kelemen/Beckmann BRDF
│   │   ├── skinNormalBump.glsl      # Symmetric central-difference UV gradient bump mapping
│   │   └── skinMultipoleSSS.glsl    # 6-Gaussian 3-layer SSS, hemoglobin band, wet-trail film
│   ├── anatomy/
│   │   ├── meshTopology.ts          # SEG_U x SEG_V grid, mirror-symmetric CCW triangulation, seam stitch
│   │   ├── evaluator.ts             # Dispatcher for torso, arm, leg, head, glutes
│   │   ├── torso.ts                 # Spine S-curve, bilateral C^inf breasts, pectorals, umbilicus, glutes
│   │   ├── limbsAndHead.ts          # Upper limb, lower limb, cranium & neck, gluteal region
│   │   └── vertexColors.ts          # Linear-space dermis/areola tones & scientific stress heatmap
│   ├── physics/
│   │   ├── softBodySolver.ts        # Kelvinlet touch forces, Poisson bulge, Jacobi shear smoothing
│   │   └── interaction.ts           # Raycasting, Poke/Grab/Pressure tools, contact reticle
│   ├── fluids/
│   │   ├── surfaceSampler.ts        # Continuous bilinear interpolation P(u,v), N(u,v), t_u, t_v
│   │   ├── hydrodynamics.ts         # 2-substep Euler flow, stick-slip, coalescence, overhang drip
│   │   └── wetTrailCanvas.ts        # Evaporating UV-space wet-film texture + rivulet InstancedMeshes
│   ├── io/
│   │   ├── objExporter.ts           # Multi-mesh .OBJ (body + vn + mtl groups + droplets + metadata)
│   │   └── stateSerializer.ts       # .OBJ & .JSON round-trip import/export
│   ├── audio/
│   │   └── tactileAudio.ts          # Tone.js viscoelastic thump & wet-skin noise synthesis
│   └── ui/
│       ├── sidebar.ts               # Tabbed inspector bindings (Anatomy, Physics, Bio-Fluids, Textures)
│       ├── snapshotsShelf.ts        # Saved Settings Shelf UI (Save, Load, OBJ, JSON, Delete)
│       └── toast.ts                 # Non-blocking toast banner (never use window.alert)
└── tests/
    ├── anatomySymmetry.test.ts      # Verify L/R mirror symmetry, watertight caps, zero NaNs
    ├── surfaceSampler.test.ts       # Verify bilinear C^0 continuity across UV seam wrap
    └── serializer.test.ts           # Verify JSON / .OBJ metadata round-trip fidelity
```

---

## 5. Step-by-Step Instructions for the LLM Starting the Repo

Follow these phases strictly in order. Do not skip verification gates between phases.

### Phase 1: Repository Initialization & Archival
1. Initialize the git repository and Vite + TypeScript + Tailwind CSS project (`three`, `@types/three`, `tone`, `vitest`).
2. Copy the user's two provided HTML files verbatim into `legacy/biomorph_v3_3_stable.html` and `legacy/biomorph_v3_7_wip.html` and commit them as the immutable baseline.
3. Add `REPO_BOOTSTRAP.md` (this file) to `docs/` and mirror Section 6 into `AGENTS.md`.

### Phase 2: Modular Port of the Stable v3.3 Engine
1. Extract every subsystem from `legacy/biomorph_v3_3_stable.html` into the modular `src/` layout without altering math or visual behavior yet.
2. Verify that `npm run dev` renders the exact v3.3 Torso & Pelvis scene at 60 FPS with:
   - Zero console errors or WebGL shader warnings.
   - Accurate sRGB-to-linear skin tones across all 5 dermis swatches (`#f7d3ba` to `#52301e`).
   - All 5 anatomical segments, 4 feminine breast shapes, 4 masculine pectoral shapes, soft-body Poke/Grab/Pressure/Orbit tools, and `.OBJ` export working.
3. Commit as `v3.3-modular-baseline`.

### Phase 3: Clean Integration of v3.4–v3.6 Features
Extract the verified design logic from `legacy/biomorph_v3_7_wip.html` (discarding all broken placeholders and duplicate code):
1. **v3.4 Mirror Symmetry:**
   - Mirror quad triangulation diagonals across `halfSegV = SEG_V >> 1`.
   - Clamp near-zero `Math.sin(theta)` (`Math.abs(rawSinT) < 1e-12 ? 0 : rawSinT`).
   - Evaluate left (`-1`) and right (`+1`) breasts and pectorals independently and blend across `xChest = 0` via `smoothstep(-blendW, blendW, xChest)`.
   - Replace in-place Pass 2 physics Laplacian smoothing with a symmetric Jacobi displacement buffer (`dispBuf`).
   - Add the **Bilateral Breast Symmetry** slider (`breastAsymmetry` in `[-0.35, 0.35]`, default `0.00`) + `0.0` snap button.
2. **v3.5 Centered Camera & Horizontal Alignment:**
   - Set `orbitState.theta = 0.0`, `orbitState.phi = 1.50` as default frontal framing.
   - Add the **Chest / Bust Center X** slider (`chestOffsetX` in `[-0.06, 0.06]`, default `0.000`) + `0.0` snap button, wired into feminine breasts, masculine pectorals, and midline bilateral repulsion.
3. **v3.6 Full Multi-Mesh `.OBJ` Export & Settings Shelf:**
   - Export smooth stitched `vn` normals, `BioMorph_Dermis` and `BioMorph_Areola` material groups, live deformed vs. rest pose toggle, and optional baked world-space bio-fluid droplet triangles inside the same `.OBJ`.
   - Serialize complete studio state (anatomy, physics, fluids, skin optics, texture config, camera orbit/target, viewMode) in `# BIOMORPH_META` and `.JSON` files.
   - Implement the persistent **Saved Settings Shelf** (`localStorage`) with Save, Load, Export `.OBJ`, Export `.JSON`, Export Pack, and Import `.OBJ`/`.JSON`.
4. Commit as `v3.6-symmetry-and-io`.

### Phase 4: Clean Integration of v3.7 Continuous Manifold Bio-Fluid Hydrodynamics
1. Implement `src/fluids/surfaceSampler.ts` (`sampleSurfaceContinuous(u, v)`) performing bilinear interpolation of position $\mathbf{P}(u,v)$, outward normal $\hat{\mathbf{N}}(u,v)$, and metric partial derivatives $(\partial_u\mathbf{P}, \partial_v\mathbf{P})$ directly on the live deforming `positions` and `normals` buffers.
2. Implement `src/fluids/hydrodynamics.ts`:
   - 2 semi-implicit Euler substeps per frame for frame-rate-independent flow.
   - Tangent gravity projection $\vec{g}_T = \vec{g} - (\vec{g}\cdot\hat{\mathbf{N}})\hat{\mathbf{N}}$ mapped to parametric accelerations $(a_u, a_v)$ via metric tangents.
   - Capillary stick-slip threshold controlled by `state.fluid.adhesion`, Stokes viscous drag, micro-channel meander, droplet coalescence, and 3D overhang detachment dripping when $N_y < -0.58$.
   - Orthonormal meniscus orientation basis `(fSide, fDir, fNorm)` with contact-angle flattening, velocity elongation, and 5-segment tapered liquid rivulet wakes (`trailInstanced`).
3. Implement `src/fluids/wetTrailCanvas.ts`:
   - Dynamic $256 \times 256$ UV-space `CanvasTexture` (`uFluidTrailMap`) painted by moving droplets with gradual evaporation.
   - Integrate `uFluidTrailMap` cleanly into `skinShader.ts` (single `skinMaterial` instance—**no duplicate material declarations**) for wet-film internal-reflection darkening, reduced micro-roughness, and boosted dielectric Fresnel reflectance.
4. Wire **Surface Adhesion**, **Surge Rivulets**, and **Clear Wet Trails** controls in the **Bio-Fluids** tab.
5. Commit as `v3.7-continuous-hydrodynamics`.

### Phase 5: Automated Testing & Quality Gate
1. Write unit tests in `tests/` verifying:
   - Exact L/R bilateral symmetry when `breastAsymmetry === 0` and `chestOffsetX === 0`: $|x_{\text{left}} + x_{\text{right}}| < 10^{-5}$, $|y_{\text{left}} - y_{\text{right}}| < 10^{-5}$, $|z_{\text{left}} - z_{\text{right}}| < 10^{-5}$.
   - Outward-facing triangle normals on all 5 anatomical parts (positive signed volume / outward radial dot product).
   - Continuous bilinear surface sampling across the $v \in [0, 1)$ UV wrap seam with zero jump discontinuity.
   - Round-trip `.OBJ` + `.JSON` state serialization preserving every slider and camera parameter.
2. Run `npm run typecheck`, `npm test`, and `npm run build` and confirm zero errors.

---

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

---

## 7. Quick-Start Prompt Template for the Next LLM

Paste the following prompt along with `REPO_BOOTSTRAP.md`, `index.html` (v3.3), and `biomorph_v3_3_copy.html` (v3.7) when starting your new repository session:

> Read `docs/REPO_BOOTSTRAP.md` completely before writing any code. Initialize a new Vite + TypeScript + Tailwind CSS + Three.js repository for **BioMorph 3D** following the directory structure in Section 4, the phased porting plan in Section 5, and every guardrail in Section 6. Archive the provided `index.html` (v3.3 stable) and `biomorph_v3_3_copy.html` (v3.7 broken WIP) in `legacy/`, establish a clean working v3.3 modular baseline first, and then cleanly port and verify the v3.4–v3.7 features (bilateral mirror symmetry, centered framing + X-offset, multi-mesh `.OBJ`/`.JSON` + Settings Shelf, and continuous bilinear manifold bio-fluid hydrodynamics with wet-trail film shading). Run typechecking, unit tests, and production build before reporting completion.