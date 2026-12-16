# Provenance & licensing boundary

## Prototype sources (archived verbatim in `legacy/`)

| File | Origin | State |
| :--- | :--- | :--- |
| `biomorph_v3_3_stable.html` | Iterative LLM prototyping, exported as "BioMorph 3D v3.3" | Working; basis of `v3.3/index.html` |
| `biomorph_v3_7_wip.html` | Same prototyping thread, exported as "v3.7 (Working Copy)" | **Broken**: 9 `// ... existing code ...` placeholders and duplicated shader/droplet blocks; renders an empty viewport |
| `biomorph_v3_7_grok_repair.html` | `public/studio.html` from a one-shot Grok Build workspace that was given the broken v3.7 WIP as input | Placeholders filled, renders and responds to input in headless Chromium; basis of the live single-file HTML archive `v3.7-single/index.html` (`/v3.7-single/`) and the modular TypeScript port (`index.html` + `src/**`) now live at `/` |

The rest of the Grok Build workspace (TanStack Start / Nitro / Vercel wrapper, auth, PGlite, preview bridge) was
platform scaffolding that only iframed `studio.html`; it was not imported.

The deployable single-file pages (`v3.7-single/index.html` and `v3.3/index.html`) differ from their archives in the
`<head>` (plus closed v3.7 review and bug fixes): CDN `<script>` tags are replaced by local `../vendor/` copies and
the Tailwind Play CDN is replaced by a build-time compiled stylesheet. The modular studio (`index.html` + `src/**`)
now runs at `/` with Vite-bundled `three@0.128.0`, local `./vendor/Tone.min.js`, and compiled Tailwind CSS.

## Third-party runtime code

| Package | Version | License | How it ships |
| :--- | :--- | :--- | :--- |
| three | 0.128.0 (r128) | MIT | Bundled by Vite into `/` (`index.html` + `src/**`); copied from `node_modules/three/build/three.min.js` → `public/vendor/three.min.js` (`../vendor/three.min.js` for `v3.7-single/index.html` and `v3.3/index.html`) |
| tone | 14.8.49 | MIT | Copied from `node_modules/tone/build/Tone.js` → `public/vendor/Tone.min.js` (`./vendor/Tone.min.js` on `/`; `../vendor/Tone.min.js` on `v3.7-single/index.html` and `v3.3/index.html`) |
| tailwindcss | 3.4.x | MIT | Build-time only (compiled CSS) |
| Inter, JetBrains Mono | — | SIL OFL 1.1 | Google Fonts at runtime |

## Asset policy

All geometry is procedurally generated in code; no human scan, base mesh or morph-target data is bundled.
Any future human base mesh or morph target must be **CC0-1.0** with a recorded SHA-256 provenance entry here.
Never import MakeHuman AGPL-3.0 application code or SMPL / SMPL-X / STAR assets.

## Phase 3 (`v3.8`) NeDO solver & weight provenance

- **Upstream solver reference:** [`github.com/zhojyu/nedo`](https://github.com/zhojyu/nedo) (`Apache-2.0`, commits `df8f894` / `ef77a7c`); collision separating planes and DAT (`nedo/collision/{dat,separators,body}.py`) adapted from [`github.com/newton-physics/newton`](https://github.com/newton-physics/newton) (`Apache-2.0`, Copyright (c) 2025–2026 The Newton Developers).
- **Shipped weight payload (`public/assets/nedo_weights_9d_f16.nedw.gz`):** verbatim copy of the `Apache-2.0` [`zhoujingyu.com/nedo/`](https://zhoujingyu.com/nedo/) WebGPU demo asset `weights_9d_f16.nedo` (`NEDW` v2 FP16 16-channel `vec2` pre-interleaved, `113,574` dimensionless 9D gradient parameters, zero mesh geometry):
  - Compressed (`.nedw.gz`): `210,327` bytes — SHA-256 `d7b3246e0ec4f3617a744157a2c0bc24ae71943cf7d00684c474d5965b26371f`
  - Decompressed raw (`NEDW` v2): `227,168` bytes — SHA-256 `2c3546c431780a98f69d4356a7dca120ef665c8bd293b73174d268c1e4831b51`
- **Reference upstream binaries & checkpoints (`113,574` params, `Apache-2.0`):**
  - `weights_9d_f32.nedo` (`NEDW` v1 FP32 row-major, WebGPU demo reference; `interleave + f16` matches shipped `v2` with `0/113,574` bit diffs):
    - Compressed: `422,606` bytes — SHA-256 `65a502f432d8cf0c7b6e808d8eae5678dfa7688401ccf8ab3d35186d16562f09`
    - Decompressed raw (`NEDW` v1): `454,316` bytes — SHA-256 `8d7ddef8cbe75098beaeeb4fc97a08d9a3dca3839455a25f2e66fca318e5cc82`
  - `zhojyu/nedo` `checkpoints/2026-12-05.pt` (`462,235` bytes — SHA-256 `2be06733c735120e89ad008b1a79e216290a3026db9b83d5cb6389e06b3c498f`): a separate training snapshot of the identical `113,574`-parameter `LearnedOptimizer` (`width=96`, `depth=1`, `initial_scale=1e-4`) architecture. Deterministic `scripts/export-nedo-weights.py --version 2` (`gzip -9`, `mtime=0`) export digests: `210,413` bytes gzipped (SHA-256 `94d25b9032ddf05c7b325190b6bd99ae681b8b3f747f2378f823e7ba160c19b2`) / `227,168` bytes raw decompressed (SHA-256 `edbb78aa6be93b410d028f13adeade8d353923379e07c5ca124eb5f485ff5942`).
- **Clean-room policy & tooling:** Every BioMorph garment mesh, stitch topology, and optional volumetric tetrahedral lattice in Phase 3 is generated 100% procedurally from BioMorph's `(u, θ)` equations (zero external human scans, zero HOOD/ContourCraft/VTO meshes, zero SMPL/SMPL-X/STAR assets). Slice `S0` ships `scripts/export-nedo-weights.py` (PyTorch + pure-stdlib `.pt` → `NEDW` v1/v2 exporter & SHA-256 verifier) and `scripts/train-cleanroom-nedo.py` (self-supervised PyTorch trainer using strictly procedural BioMorph `(u, θ)` motion sweeps and procedural multi-panel garments).

