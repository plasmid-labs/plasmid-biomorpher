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
