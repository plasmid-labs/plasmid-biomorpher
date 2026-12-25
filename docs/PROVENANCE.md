# Provenance & licensing boundary

## Prototype sources (archived verbatim in `legacy/`)

| File | Origin | State |
| :--- | :--- | :--- |
| `biomorph_v3_3_stable.html` | Iterative LLM prototyping, exported as "BioMorph 3D v3.3" | Working; basis of `singles/v3.3/index.html` |
| `biomorph_v3_6_hand_grab_raw.html` | Iterative LLM prototyping, Example 2 XPBD soft-body & 5-finger hand-grabbing prototype | Verbatim archive (never edited); basis of `singles/v3.6-hand-grab/index.html` (`STUDIO_VERSION = 'v3.6-grab'`) after **B-HG1–B-HG7** review fixes |
| `biomorph_v3_7_wip.html` | Same prototyping thread, exported as "v3.7 (Working Copy)" | **Broken**: 9 `// ... existing code ...` placeholders and duplicated shader/droplet blocks; renders an empty viewport |
| `biomorph_v3_7_grok_repair.html` | `public/studio.html` from a one-shot Grok Build workspace that was given the broken v3.7 WIP as input | Placeholders filled, renders and responds to input in headless Chromium; basis of the live single-file HTML archive `singles/v3.7-single/index.html` (`/singles/v3.7-single/`) and the modular TypeScript port (`index.html` + `src/**`) now live at `/` |

The rest of the Grok Build workspace (TanStack Start / Nitro / Vercel wrapper, auth, PGlite, preview bridge) was
platform scaffolding that only iframed `studio.html`; it was not imported.

`singles/v3.7-hand-grab/index.html` (`v3.7-grab`) has no `legacy/` archive. It reuses the page shell, anatomy surface, skin shader and `.OBJ` export of `v3.6-grab`; its solver, hand rig, controls and tests were written for this repository, with no third-party code or human-derived data.

The deployable single-file pages (`singles/v3.7-single/index.html`, `singles/v3.3/index.html`, and `singles/v3.6-hand-grab/index.html`, indexed at `singles/index.html`) differ from their archives in the
`<head>` (plus closed review and bug fixes): CDN `<script>` tags are replaced by local `../../vendor/` copies and
the Tailwind Play CDN is replaced by a build-time compiled stylesheet (or embedded styles). The modular studio (`index.html` + `src/**`)
now runs at `/` with Vite-bundled `three@0.128.0`, local `./vendor/Tone.min.js`, and compiled Tailwind CSS.

## Third-party runtime code

| Package | Version | License | How it ships |
| :--- | :--- | :--- | :--- |
| three | 0.128.0 (r128) | MIT | Bundled by Vite into `/` (`index.html` + `src/**`); copied from `node_modules/three/build/three.min.js` → `public/vendor/three.min.js` (`../../vendor/three.min.js` for `singles/v3.7-single/index.html`, `singles/v3.3/index.html`, and `singles/v3.6-hand-grab/index.html`) |
| tone | 14.8.49 | MIT | Copied from `node_modules/tone/build/Tone.js` → `public/vendor/Tone.min.js` (`./vendor/Tone.min.js` on `/`; `../../vendor/Tone.min.js` on `singles/*`) |
| tailwindcss | 3.4.x | MIT | Build-time only (compiled CSS) |
| Inter, JetBrains Mono | — | SIL OFL 1.1 | Google Fonts at runtime |

## Asset policy

All geometry is procedurally generated in code; no human scan, base mesh or morph-target data is bundled.
Any future human base mesh or morph target must be **CC0-1.0** with a recorded SHA-256 provenance entry here.
Never import MakeHuman AGPL-3.0 application code or SMPL / SMPL-X / STAR assets.

## Planned Phase 3 (`v3.8`) NeDO solver & weight provenance

**No weights are in this repository or its default build.** Owner decision (2026-12-22): the export of
`checkpoints/2026-12-05.pt` may be used in the deployed demo only, fetched by an opt-in build step
([rework plan](PHASE3_REWORK_PLAN.md) §2). The authors publish it under Apache-2.0, but it was trained with the SMPL body
model, AMASS-derived motions (via VTO-Dataset) and HOOD / ContourCraft garments. AMASS restricts commercial training use, and
whether that reaches trained weights is unresolved: review it before reusing the weights in a commercial product.

- **Upstream solver reference:** [`github.com/zhojyu/nedo`](https://github.com/zhojyu/nedo) (`Apache-2.0`, commit `ef77a7c`); collision separating planes and DAT (`nedo/collision/{dat,separators,body}.py`) adapted from [`github.com/newton-physics/newton`](https://github.com/newton-physics/newton) (`Apache-2.0`, Copyright (c) 2025–2026 The Newton Developers).
- **Upstream neural optimizer checkpoint digests (`113,574` dimensionless 9D gradient parameters; zero mesh geometry):**
  - `checkpoints/2026-12-05.pt` (`462,235` bytes, `Apache-2.0`): SHA-256 `2be06733c735120e89ad008b1a79e216290a3026db9b83d5cb6389e06b3c498f`
  - `NEDW` v2 FP16 export of that checkpoint (`227,168` bytes raw), **the one to use**: raw SHA-256 `edbb78aa6be93b410d028f13adeade8d353923379e07c5ca124eb5f485ff5942`
  - Demo-site asset, a different snapshot with no stated licence, **not used**: `NEDW` v2 FP16 packed binary (`210,327` bytes gzipped / `227,168` bytes decompressed): gzip SHA-256 `d7b3246e0ec4f3617a744157a2c0bc24ae71943cf7d00684c474d5965b26371f`
  - Demo-site asset, **not used**: `NEDW` v1 FP32 packed binary (`422,606` bytes gzipped / `454,316` bytes decompressed): gzip SHA-256 `65a502f432d8cf0c7b6e808d8eae5678dfa7688401ccf8ab3d35186d16562f09`
- **Clean-room policy:** Every BioMorph garment mesh, stitch topology, and optional volumetric tetrahedral lattice in Phase 3 is generated 100% procedurally from BioMorph's `(u, θ)` equations (zero external human scans, zero HOOD/ContourCraft/VTO meshes, zero SMPL/SMPL-X/STAR assets). Phase 3 Slice `S0` additionally provides `scripts/train-cleanroom-nedo.py` to train fresh self-supervised weights strictly from procedural BioMorph motions and cloth panels.
