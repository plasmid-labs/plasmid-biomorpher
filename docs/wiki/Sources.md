# Sources & References

This page lists every external source that BioMorph 3D's rendering, anatomy, physics, fluid and pipeline decisions rely on, plus the runtime libraries it ships. Citations are reproduced as they appear in [`docs/REPO_BOOTSTRAP.md`](../REPO_BOOTSTRAP.md) §3 and [`docs/PROVENANCE.md`](../PROVENANCE.md). Where the repo docs give no year, venue, title or licence, that field is left out rather than filled in. Each source is mapped to the theory page that covers it.

## 3.1 Physically based skin rendering & microstructure

| Source | Citation (as given in the repo) | Used for in BioMorph | Theory page | Licence |
| :--- | :--- | :--- | :--- | :--- |
| NVIDIA GPU Gems 3, Chapter 14 | Eugene d'Eon & David Luebke (2007), *"Advanced Techniques for Realistic Real-Time Skin Rendering"* | 6-Gaussian, 3-layer multipole subsurface scattering profile (`w1..w6`, normalized RGB weights); strict linear-space lighting and albedo pipeline before sRGB output | [Theory: Skin rendering](Theory-Skin-Rendering.md) | Not stated |
| Kelemen / Szirmay-Kalos specular model | Kelemen / Szirmay-Kalos (2001) | Analytic specular BRDF with Beckmann NDF and Schlick Fresnel (F0 = 0.028, dielectric skin eta = 1.4) | [Theory: Skin rendering](Theory-Skin-Rendering.md) | Not stated |
| Multiscale microfacet NDF & bump filtering | Tobias Zirr & Anton Kaplanyan; Jan Kautz & Hans-Peter Seidel; Toksvig normal distribution variance conservation | `fwidth` footprint LOD fading; folding sub-pixel pore variance into effective roughness `m_eff` to avoid specular shimmer | [Theory: Skin rendering](Theory-Skin-Rendering.md) | Not stated |
| MPFB2 (MakeHuman Plugin for Blender 2) | MPFB2 (MakeHuman Plugin for Blender 2) | Procedural skin reference: dermal mottling, melanin micro-variation, *sulci cutis*, vascular and capillary undertone maps | [Theory: Skin rendering](Theory-Skin-Rendering.md) | Not recorded. Not listed in PROVENANCE.md. See the licensing boundary below. |
| CRYENGINE 5 Shader & PBS Documentation | CRYENGINE 5 Shader & PBS Documentation | `HumanSkin` shader architecture reference, PBS texture calibration, engine target parity | [Theory: Skin rendering](Theory-Skin-Rendering.md) | Not recorded |

## 3.2 Parametric anatomy, geometry processing & clean-room architecture

| Source | Citation (as given in the repo) | Used for in BioMorph | Theory page | Licence |
| :--- | :--- | :--- | :--- | :--- |
| OxiHuman | `github.com/cool-japan/oxihuman` | Clean-room Rust/WASM parametric generator. Model for the licensing split: Apache-2.0 engine code, CC0-1.0 base topology and `.target` deltas, SHA-256 provenance manifests. Zero AGPL code and zero SMPL/SMPL-X/STAR assets. | [Theory: Parametric anatomy](Theory-Parametric-Anatomy.md) | Apache-2.0 |
| libigl | `github.com/libigl/libigl`; Jacobson et al., 2011 (Bounded Biharmonic Weights) | Reference for differential surface solvers, harmonic and Laplacian smoothing, bounded biharmonic weights | [Theory: Parametric anatomy](Theory-Parametric-Anatomy.md) | MPL-2.0 |
| Anatomy Transfer | Dicko Ali, Tiantian Liu, Benjamin Gilles, Marie-Paule Cani (2013), *ACM Transactions on Graphics* | Reference for anatomical layering: bone, muscle, fat thickness, skin boundary | [Theory: Parametric anatomy](Theory-Parametric-Anatomy.md) | Not recorded |
| Implicit surfaces & pattern formation | Smooth-min SDF blending (formula in the repo doc). Gray-Scott reaction-diffusion: Turing 1952; Gray & Scott 1984; Turk 1991 | Smooth-min blending `smin(a, b, k)` in the repo doc. Gray-Scott is listed for future procedural surface extensions. | [Theory: Parametric anatomy](Theory-Parametric-Anatomy.md) (smin). Gray-Scott has no planned page yet. | Not recorded |

Notes:
- The repo docs give no title or venue for Jacobson et al., 2011, or for Turing 1952, Gray & Scott 1984 and Turk 1991. These are omitted.

## 3.3 Animation, rigging & AI-driven 3D workflows

| Source | Reference | Used for in BioMorph | Theory page | Licence |
| :--- | :--- | :--- | :--- | :--- |
| MCP for Blender | `github.com/ahujasid/mcp-for-blender` | Model Context Protocol server pattern for LLM-driven scene and parameter control (Milestone 2 agent surface) | None planned | MIT |
| glTFRuntime | `github.com/rdeioris/glTFRuntime` | Runtime glTF 2.0 / GLB ingestion reference (Milestone 2 export target) | None planned | MIT |
| Roboticela Animator | `github.com/Roboticela/Animator` | Reference architecture for cross-platform animation authoring | None planned | Not recorded |
| Tencent HY-Motion 1.0 | `github.com/Tencent-Hunyuan/HY-Motion-1.0` | Reference for flow-matching text-to-motion generation | None planned | Apache-2.0 |
| Shards Asset Toolkit | `github.com/AdamJSturrock/shards-asset-toolkit` | Reference optimization pipeline: KTX2/Basis Universal textures, `EXT_meshopt_compression`, automated Blender rigging | None planned | Not recorded |

## 3.4 Runtime libraries & assets (PROVENANCE.md)

| Package | Version | Licence | How it ships | Used for | Theory page |
| :--- | :--- | :--- | :--- | :--- | :--- |
| three | 0.128.0 (r128) | MIT | Bundled by Vite into `/` (`index.html` + `src/**`); copied from `node_modules/three/build/three.min.js` to `public/vendor/` for `/v3.7-single/` and `/v3.3/` | WebGL renderer and custom GLSL skin shader | [Theory: Skin rendering](Theory-Skin-Rendering.md) |
| tone | 14.8.49 | MIT | Copied from `node_modules/tone/build/Tone.js` to `vendor/Tone.min.js` | Tactile audio feedback (viscoelastic thump, wet-skin noise) | None planned |
| tailwindcss | 3.4.x | MIT | Build-time only. Compiled CSS, no runtime CDN | Studio UI styling | Not applicable |
| Inter, JetBrains Mono | Not applicable | SIL OFL 1.1 | Google Fonts at runtime | UI typography | Not applicable |

## 3.5 Deformable cloth, contact & neural optimization (Phase 3)

| Source | Citation / Reference | Used for in BioMorph | Theory page | Licence |
| :--- | :--- | :--- | :--- | :--- |
| NeDO (Neural Deformable Optimizer) | Jingyu Zhou, Chenyang Zhou, Junjie Cao, Miles Macklin, & Anka He Chen (2026), *"Neural Deformable Optimizer"*, `zhoujingyu.com/nedo/`, `github.com/zhojyu/nedo` | Planned Phase 3 (`v3.8`) 113,574-param 9D graph neural iterative implicit-Euler solver, membrane/dihedral/`StitchEnergy`/Stable Neo-Hookean `TetEnergy` formulations, analytical weave/knit shaders, and WebGPU WGSL compute pipeline | [Theory: Cloth & NeDO simulation](Theory-Cloth-Simulation.md), [Findings: NeDO research](Findings-NeDO-Research.md) | Apache-2.0 |
| NVIDIA Newton (Divide and Truncate / DAT) | The Newton Developers (2025–2026), `github.com/newton-physics/newton` (via `nedo/collision/{dat,separators,body}.py`) | Planned Phase 3 (`v3.8`) VT/EE separating-plane construction and conservative per-iteration penetration truncation | [Theory: Cloth & NeDO simulation](Theory-Cloth-Simulation.md), [Findings: NeDO research](Findings-NeDO-Research.md) | Apache-2.0 |
| Charlie microfiber sheen BRDF | Alejandro Conty Estevez & Christopher Kulla (2017), *"Production Friendly Microfacet Sheen BRDF"*, SIGGRAPH 2017 PBR Course (with Ashikhmin visibility) | Planned Phase 3 (`v3.8`) inverted-Gaussian microfiber grazing sheen in custom cloth GLSL (avoids Three.js r128 numeric `.sheen`) | [Theory: Cloth & NeDO simulation](Theory-Cloth-Simulation.md) | Not stated |
| Qualitative Oren-Nayar diffuse | Michael Oren & Shree K. Nayar (1994), *"Generalization of Lambert's Reflectance Model"*; Yasuhiro Fujii qualitative formulation | Planned Phase 3 (`v3.8`) energy-normalized rough matte cloth diffuse shading | [Theory: Cloth & NeDO simulation](Theory-Cloth-Simulation.md) | Not stated |

## Licensing boundary

- **Application code** is kept under a permissive licence, Apache-2.0 or MIT (AGENTS.md §6.4; the repo's `LICENSE` is Apache-2.0 per PR #1).
- **No human-derived data is bundled.** All geometry is procedurally generated in code. No human scan, base mesh or morph-target data is included (PROVENANCE.md).
- **Phase 3 NeDO weights (`NEDW`):** Upstream `2026-12-05` weights (`zhojyu/nedo`, Apache-2.0) contain dimensionless 9D gradient optimizer weights with zero human scan or garment mesh geometry; Phase 3 records exact SHA-256 digests in [`docs/PROVENANCE.md`](../PROVENANCE.md) alongside an offline clean-room self-supervised training script driven strictly by procedural BioMorph geometry.
- **Future human assets** must be CC0-1.0, and each one needs a SHA-256 provenance entry in PROVENANCE.md, following OxiHuman's model.
- **Forbidden inputs:** never import MakeHuman AGPL-3.0 application code, and never import SMPL, SMPL-X or STAR assets.
- **Vendor libraries** are installed from npm and copied to `public/vendor/` at build time by `scripts/copy-vendor.mjs`. They are gitignored, not committed.
- **Open items:** the repo docs record no licence for MPFB2, the CRYENGINE 5 documentation, Roboticela Animator or the Shards Asset Toolkit. Those sources are references only, and no code from them is recorded in the repo. Confirm the licence before importing anything from them.

See also: [Findings: Guardrails](Findings-Guardrails.md) (AGENTS.md §6.4 in practice).
