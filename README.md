# BioMorph 3D

Interactive, real-time WebGL studio for **parametric human anatomy sculpting**, **multilayer skin rendering**
(6-Gaussian multipole SSS, Kelemen/Szirmay-Kalos specular, Voronoi dermal pores), **viscoelastic soft-body
tissue simulation** and **surface bio-fluid hydrodynamics**. Built on Three.js r128, Tone.js and Tailwind CSS.

## Live site (GitHub Pages)

| URL | Version | Status |
| :--- | :--- | :--- |
| `https://bio.plasmid.dnangelus.ar/` | **v3.8** (modular) | Main studio (`index.html` + `src/**`): modular TypeScript + GLSL + WebGPU **v3.8** studio featuring NeDO cloth simulation (`VBD+DAT` CPU fallback & WebGPU NeDO compute), two-way soft-tissue coupling, wet-trail moisture wicking, opt-in volumetric Neo-Hookean soft tissue, bilateral symmetry, multi-mesh `.OBJ`/`.JSON` + Garment export, and continuous bio-fluid flow. |
| `https://bio.plasmid.dnangelus.ar/v3.7-single/` | **v3.7** (single-file) | Live single-file HTML v3.7 archive (parity baseline) |
| `https://bio.plasmid.dnangelus.ar/v3.3/` | **v3.3** (single-file) | Live single-file HTML v3.3 archive |

`/v3.7/` redirects to the root for old links. All asset paths are relative (`base: './'`), so forks deploy identically under `https://<owner>.github.io/<repo>/`.

### Enabling Pages (one-time)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Merge to `main` (or run the *Build & deploy to GitHub Pages* workflow manually from the **Actions** tab).

## Local development

```bash
npm install
npm run dev                 # http://localhost:5173/ (modular v3.8), /v3.7-single/, and /v3.3/
npm run build               # static site in dist/
npm run preview             # serve dist/
npm run typecheck && npm test
npm run smoke               # headless Chromium check of dist/ (needs Playwright + Chromium)
npm run parity              # 12-view desktop & iPhone screenshot diff: /v3.7-single/ vs /
npm run golden -- --check   # verify S0 golden fixtures against dist/v3.7-single/?debug&golden
```

No CDN is needed at runtime: Vite bundles `three@0.128.0` directly into the modular root studio and compiles Tailwind CSS at build time, while `scripts/copy-vendor.mjs` copies `three@0.128.0` and `tone@14.8.49` from `node_modules` to `public/vendor/`. The modular root loads Tone.js locally from `./vendor/Tone.min.js`, and the archived single-file `v3.7-single/` and `v3.3/` pages load both vendor libraries from `../vendor/`. Only the Inter / JetBrains Mono web fonts load from Google Fonts.

## Repository layout

```text
index.html                 modular v3.8 studio shell (site root -> /src/main.ts)
public/assets/             compressed Apache-2.0 NeDO weight pack (nedo_weights_9d_f16.nedw.gz)
src/                       modular TypeScript + GLSL + WGSL v3.8 implementation:
  core/                    math helpers
  state/                   typed StudioState store, labels, presets, shelf storage
  anatomy/                 meshBuffers, evaluator, torso, limbsAndHead, normals, vertexColors, morphology
  physics/                 softBodySolver, volumetricNedoBody, and pointer/touch interaction controller
  cloth/                   nedoWeights, clothBuffers, garments, coupling, moistureCoupling, clothEngine,
                           cpu/vbdDatCpuSolver, and webgpu/{nedoGpuSolver, shaders/*}
  fluids/                  surfaceSampler, hydrodynamics, fluidAppearance, wetTrailCanvas
  io/                      stateSerializer and multi-mesh Body/Fluid/Garment Wavefront OBJ/MTL exporter
  rendering/               sceneSetup, cameraOrbit, proceduralMaps, skinShader, clothShader, texturePresets, framing
  shaders/                 13 injected skin & cloth GLSL chunks (?raw imports)
  audio/                   Tone.js tactile tissue & cloth rustle audio synthesis
  ui/                      sidebar, sync, snapshotsShelf, toast
  styles/                  compiled Tailwind CSS entry
  main.ts, debugHook.ts    studio entrypoint, frame loop, and ?debug hook
v3.7-single/index.html     archived single-file HTML v3.7 studio (served at /v3.7-single/)
v3.3/index.html            archived single-file HTML v3.3 studio (served at /v3.3/)
v3.7/index.html            redirect to the root for old links
legacy/                    verbatim, never-edited archives of every prototype received
docs/REPO_BOOTSTRAP.md     full project context, research sources and phased modularisation plan
docs/PHASE2_PLAN.md        slice-by-slice plan for the modular TypeScript port
docs/PHASE3_NEDO_CLOTH_PLAN.md  NeDO deep research & slice-by-slice Phase 3 cloth/soft-tissue plan
docs/wiki/                 wiki: theory, findings and sources (start at docs/wiki/Home.md)
docs/PROVENANCE.md         where each file came from + licensing boundary
AGENTS.md                  engineering rules & guardrails for humans and coding agents
scripts/                   copy-vendor.mjs, golden.mjs, parity-diff.mjs, smoke.mjs, build-wiki.mjs (+ checks/)
tests/                     Vitest suite (34 files, 488 tests) + Python NEDW weight checks
```

## Roadmap

Phase 2 (the modular TypeScript + GLSL port of v3.7 with zero behaviour change) is **complete**, verified against the S0 golden fixtures, `scripts/smoke.mjs` across 5 page/device configurations, and the 12-view Desktop + iPhone 13 screenshot diff (`scripts/parity-diff.mjs`). See [`docs/PHASE2_PLAN.md`](docs/PHASE2_PLAN.md) and [`docs/wiki/Findings-Phase2-Parity.md`](docs/wiki/Findings-Phase2-Parity.md).

**Phase 3 (`v3.8` — NeDO Cloth & Soft-Tissue Coupling) is complete and live at the site root (`/`):** Adds penetration-free cloth simulation using **Neural Deformable Optimizer (NeDO)** (`113,574`-parameter learned iterative implicit-Euler solver + Divide-and-Truncate collision filtering) via a **Hybrid WebGPU Compute Co-Processor + CPU VBD-DAT Fallback** alongside Three.js r128 skin rendering, featuring procedural symmetric multi-panel `StitchEnergy` garments, two-way soft-tissue compression/support, Bio-Fluid wet-trail absorption, and an opt-in volumetric Stable Neo-Hookean tetrahedral mode (`solverMode = 'nedo-volumetric'`). See [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](docs/PHASE3_NEDO_CLOTH_PLAN.md), [`docs/wiki/Theory-Cloth-Simulation.md`](docs/wiki/Theory-Cloth-Simulation.md), and [`docs/wiki/Findings-NeDO-Research.md`](docs/wiki/Findings-NeDO-Research.md).

Next up is **Milestone 2** ([`docs/REPO_BOOTSTRAP.md`](docs/REPO_BOOTSTRAP.md) §2 & §5): glTF 2.0 / `.glb` export, clean-room CC0-1.0 parametric morph targets, an MCP / agent control surface, and evaluating an upgrade path beyond Three.js r128.

## License

Apache-2.0 — see [`LICENSE`](LICENSE) and the clean-room asset policy in [`docs/PROVENANCE.md`](docs/PROVENANCE.md).
