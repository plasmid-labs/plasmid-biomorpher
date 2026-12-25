# BioMorph 3D

Interactive, real-time WebGL studio for **parametric human anatomy sculpting**, **multilayer skin rendering**
(6-Gaussian multipole SSS, Kelemen/Szirmay-Kalos specular, Voronoi dermal pores), **viscoelastic soft-body
tissue simulation** and **surface bio-fluid hydrodynamics**. Built on Three.js r128, Tone.js and Tailwind CSS.

## Live site (GitHub Pages)

| URL | Version | Status |
| :--- | :--- | :--- |
| `https://bio.plasmid.dnangelus.ar/` | **v3.7** (modular) | Main studio (`index.html` + `src/**`): modular TypeScript + GLSL v3.7 studio with bilateral symmetry, centred camera + X offset, multi-mesh `.OBJ`/`.JSON` + Settings Shelf, and continuous bio-fluid flow. Review closed in [`docs/REVIEW_v3.7.md`](docs/REVIEW_v3.7.md); Phase 2 parity recorded in [`docs/wiki/Findings-Phase2-Parity.md`](docs/wiki/Findings-Phase2-Parity.md). |
| `https://bio.plasmid.dnangelus.ar/singles/` | **Gallery** | Index of standalone single-file HTML studios ([`singles/index.html`](singles/index.html)) |
| `https://bio.plasmid.dnangelus.ar/singles/v3.7-single/` | **v3.7** (single-file) | Live single-file HTML v3.7 archive (parity baseline) |
| `https://bio.plasmid.dnangelus.ar/singles/v3.3/` | **v3.3** (single-file) | Live single-file HTML v3.3 archive |
| `https://bio.plasmid.dnangelus.ar/?tool=hand` | **v3.7** | Main studio with the Hand tool selected on the arm (arm and leg only) |
| `https://bio.plasmid.dnangelus.ar/singles/v3.7-hand-grab/` | **v3.7-grab** | Hand grabbing with skin the fingers cannot cross, a force-limited hand, and mouse/touch control ([findings](docs/wiki/Findings-Hand-Grab-v3.7.md), [theory](docs/wiki/Theory-XPBD-Soft-Body-Grabbing.md)) |
| `https://bio.plasmid.dnangelus.ar/singles/v3.6-hand-grab/` | **v3.6-grab** (previous) | Standalone XPBD soft-body, 17-capsule analytical hand SDF, friction ellipsoid & kPa pressure studio ([review](docs/REVIEW_v3.6_hand_grab.md), [theory](docs/wiki/Theory-XPBD-Soft-Body-Grabbing.md)) |

`/v3.7/`, `/v3.7-single/`, and `/v3.3/` redirect cleanly for old links. All asset paths are relative (`base: './'`), so forks deploy identically under `https://<owner>.github.io/<repo>/`.

### Enabling Pages (one-time)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Merge to `main` (or run the *Build & deploy to GitHub Pages* workflow manually from the **Actions** tab).

## Local development

```bash
npm install
npm run dev                 # http://localhost:5173/ (modular v3.7), /singles/, /singles/v3.7-single/, /singles/v3.3/, /singles/v3.7-hand-grab/, /singles/v3.6-hand-grab/
npm run build               # static site in dist/
npm run preview             # serve dist/
npm run typecheck && npm test
npm run smoke               # headless Chromium check of dist/ (needs Playwright + Chromium)
npm run parity              # 12-view desktop & iPhone screenshot diff: /singles/v3.7-single/ vs /
npm run golden -- --check   # verify S0 golden fixtures against dist/singles/v3.7-single/?debug&golden
```

No CDN is needed at runtime: Vite bundles `three@0.128.0` directly into the modular root studio and compiles Tailwind CSS at build time, while `scripts/copy-vendor.mjs` copies `three@0.128.0` and `tone@14.8.49` from `node_modules` to `public/vendor/`. The modular root loads Tone.js locally from `./vendor/Tone.min.js`, and the standalone single-file studios under `singles/` load both vendor libraries from `../../vendor/`. Only the Inter / JetBrains Mono web fonts load from Google Fonts.

## Repository layout

```text
index.html                 modular v3.7 studio shell (site root -> /src/main.ts)
src/                       modular TypeScript + GLSL v3.7 implementation:
  core/                    math helpers
  state/                   typed StudioState store, labels, presets, shelf storage
  anatomy/                 meshBuffers, evaluator, torso, limbsAndHead, normals, vertexColors, morphology
  physics/                 softBodySolver and pointer/touch interaction controller
  fluids/                  surfaceSampler, hydrodynamics, fluidAppearance, wetTrailCanvas
  io/                      stateSerializer and Wavefront OBJ/MTL exporter
  rendering/               sceneSetup, cameraOrbit, proceduralMaps, skinShader, texturePresets, framing
  shaders/                 7 injected GLSL chunks (?raw imports)
  audio/                   Tone.js tactile audio synthesis
  ui/                      sidebar, sync, snapshotsShelf, toast
  styles/                  compiled Tailwind CSS entry
  main.ts, debugHook.ts    studio entrypoint, frame loop, and ?debug hook
singles/                   standalone single-file HTML studios & archives:
  index.html               single-file studio gallery index (/singles/)
  v3.7-single/index.html   archived single-file HTML v3.7 studio (parity baseline)
  v3.3/index.html          archived single-file HTML v3.3 studio
  v3.7-hand-grab/index.html  v3.7-grab non-penetrating hand-grabbing studio
  v3.6-hand-grab/index.html  Example 2 (v3.6-grab) XPBD hand-grabbing & kPa pressure studio
vite.config.ts             build config + compatibility redirects (/v3.7/, /v3.7-single/, /v3.3/)
legacy/                    verbatim, never-edited archives of every prototype received
docs/REPO_BOOTSTRAP.md     full project context, research sources and phased modularisation plan
docs/PHASE2_PLAN.md        slice-by-slice plan for the modular TypeScript port
docs/PHASE3_NEDO_CLOTH_PLAN.md  NeDO deep research & slice-by-slice Phase 3 cloth/soft-tissue plan
docs/REVIEW_v3.6_hand_grab.md   spec-by-spec review for Example 2 (singles/v3.6-hand-grab/index.html)
docs/PHASE3_REWORK_PLAN.md      handoff plan to resume Phase 3 after the v3.8 review (decisions, weight decoupling, slices R0–R6)
docs/REVIEW_v3.8_nedo_cloth.md  open review of PR #56 (Phase 3 v3.8 NeDO cloth): slice status, gates, defects B-NC1–B-NC10
docs/wiki/                 wiki: theory, findings and sources (start at docs/wiki/Home.md)
docs/PROVENANCE.md         where each file came from + licensing boundary
AGENTS.md                  engineering rules & guardrails for humans and coding agents
scripts/                   copy-vendor.mjs, golden.mjs, parity-diff.mjs, smoke.mjs, build-wiki.mjs (+ checks/)
tests/                     Vitest suite (24 files, 331 tests): unit, golden parity, hygiene & markup gates
```

## Roadmap

Phase 2 (the modular TypeScript + GLSL port of v3.7 with zero behaviour change) is **complete** and live at the site root (`/`). Every slice (`S0`–`S8`) is verified against the S0 golden fixtures, `scripts/smoke.mjs` across 5 page/device configurations, and the 12-view Desktop + iPhone 13 screenshot diff (`scripts/parity-diff.mjs`). See [`docs/PHASE2_PLAN.md`](docs/PHASE2_PLAN.md) and [`docs/wiki/Findings-Phase2-Parity.md`](docs/wiki/Findings-Phase2-Parity.md).

> **Phase 3 status (2026-12-22):** on hold. [`docs/PHASE3_REWORK_PLAN.md`](docs/PHASE3_REWORK_PLAN.md) supersedes the original scope below: CPU + WebGPU cloth in v3.8, volumetric mode in v3.9, and upstream-trained weights only in the deployed demo, never in this repository.

**Phase 3 (`v3.8` planned — NeDO Cloth & Soft-Tissue Coupling):** Adds penetration-free cloth simulation using **Neural Deformable Optimizer (NeDO)** (`113,574`-parameter learned iterative implicit-Euler solver + Divide-and-Truncate collision filtering) via a **Hybrid WebGPU Compute Co-Processor + CPU VBD-DAT Fallback** alongside Three.js r128 skin rendering, featuring procedural symmetric multi-panel `StitchEnergy` garments, two-way soft-tissue compression/support, Bio-Fluid wet-trail absorption, and an opt-in volumetric Stable Neo-Hookean tetrahedral mode. See [`docs/PHASE3_NEDO_CLOTH_PLAN.md`](docs/PHASE3_NEDO_CLOTH_PLAN.md), [`docs/wiki/Theory-Cloth-Simulation.md`](docs/wiki/Theory-Cloth-Simulation.md), and [`docs/wiki/Findings-NeDO-Research.md`](docs/wiki/Findings-NeDO-Research.md).

Next up alongside Phase 3 is **Milestone 2** ([`docs/REPO_BOOTSTRAP.md`](docs/REPO_BOOTSTRAP.md) §2 & §5): glTF 2.0 / `.glb` export, clean-room CC0-1.0 parametric morph targets, an MCP / agent control surface, and evaluating an upgrade path beyond Three.js r128.

## License

Apache-2.0 — see [`LICENSE`](LICENSE) and the clean-room asset policy in [`docs/PROVENANCE.md`](docs/PROVENANCE.md).
