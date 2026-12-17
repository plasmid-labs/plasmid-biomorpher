# BioMorph 3D Wiki

BioMorph 3D is a real-time WebGL + WebGPU studio for parametric human anatomy sculpting, multilayer skin rendering,
viscoelastic & volumetric soft-body tissue, penetration-free NeDO cloth simulation, and surface bio-fluid flow
(Three.js r128, modular TypeScript **v3.8** at the site root; single-file v3.7 kept at `/v3.7-single/`).
This wiki collects the **theory** behind each subsystem as it is actually implemented, the **findings** from
reviews and audits (what broke, why, and how it was fixed), and the **original sources** the work is based on.

The pages live in the repository under `docs/wiki/` so they are versioned and reviewed with the code; they can be
mirrored verbatim to the GitHub Wiki.

## Theory
| Page | Covers |
| :--- | :--- |
| [Skin rendering](Theory-Skin-Rendering.md) | Linear colour pipeline, sum-of-Gaussians subsurface scattering, Kelemen/Szirmay-Kalos specular, procedural pores, seam-safe filtering, wet film, shader fallback |
| [Parametric anatomy](Theory-Parametric-Anatomy.md) | (u, θ) grid topology, watertight caps, shape-term evaluator, bilateral symmetry, feminine-only controls, age/muscle terms |
| [Soft-body physics](Theory-Soft-Body-Physics.md) | Spring-to-rest model, poke/grab/pressure forces, tether, symmetric Jacobi smoothing, edge-length constraint |
| [Bio-fluids](Theory-Bio-Fluids.md) | Continuous surface sampling, tangent-gravity droplet flow, stick–slip, coalescence, dripping, wet-trail film |
| [Cloth & NeDO simulation](Theory-Cloth-Simulation.md) | Phase 3 (`v3.8`) implementation: 114K-param NeDO GNN WebGPU solver & CPU VBD+DAT fallback, Newton DAT collision, multi-panel `StitchEnergy` garments, two-way soft-tissue compression, wet-trail absorption & opt-in volumetric Neo-Hookean mode |

## Findings
| Page | Covers |
| :--- | :--- |
| [v3.7 review](Findings-v3.7-Review.md) | Prototype lineage, spec-by-spec review of v3.7, bugs found and fixes |
| [Slider audit](Findings-Slider-Audit.md) | Headless audit of all 28 sliders, issues #6–#15 and their fixes, lessons learned |
| [Guardrails](Findings-Guardrails.md) | Hard-won WebGL / geometry / hygiene rules and the bugs behind them |
| [Code vs theory](Findings-Code-vs-Theory.md) | Where code, comments and cited theory disagree; suspected bugs B1–B5 |
| [Phase 2 parity](Findings-Phase2-Parity.md) | Modular TypeScript architecture, golden-fixture parity, 12-view screenshot diff and smoke results |
| [NeDO research](Findings-NeDO-Research.md) | Deep research on Neural Deformable Optimizer (`NEDW` weight spec, 27-stage WebGPU pipeline, `JointBody` DAT, V8 CPU benchmark & Phase 3 architecture) |

## Reference
| Page | Covers |
| :--- | :--- |
| [Sources](Sources.md) | Papers, books, repositories and libraries, with licences and where each is used |
| [Phase 2 plan](../PHASE2_PLAN.md) | Slice-by-slice plan to split the single-file app into TypeScript modules (status: complete) |
| [Phase 3 NeDO cloth plan](../PHASE3_NEDO_CLOTH_PLAN.md) | Deep research on NeDO and slice-by-slice implementation plan (`S0`–`S9`) for WebGPU/CPU cloth & soft-tissue coupling |
| [Repository bootstrap guide](../REPO_BOOTSTRAP.md) | Original project brief, objectives and phased plan |
| [Provenance](../PROVENANCE.md) | Where every file came from; licensing boundary |

## Keeping the wiki honest
- Formulas and constants on theory pages must match the modular implementation under `src/` (and `v3.7-single/index.html`); cite identifiers and module paths or approximate line numbers.
- Only cite sources listed in [Sources](Sources.md). Mark heuristics as heuristics.
- When a fix changes behaviour, update the relevant theory page and add the finding in the same PR.
