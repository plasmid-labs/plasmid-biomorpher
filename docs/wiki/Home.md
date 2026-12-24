# BioMorph 3D Wiki

BioMorph 3D is a real-time WebGL studio for parametric human anatomy sculpting, multilayer skin rendering,
viscoelastic soft-body tissue and surface bio-fluid flow (Three.js r128, modular TypeScript v3.7 at the site root;
standalone single-file studios grouped under `singles/`, including `/singles/v3.7-single/`, `/singles/v3.3/`, and
Example 2 `/singles/v3.6-hand-grab/`, with backward-compatible redirects at `/v3.7-single/`, `/v3.3/`, and `/v3.7/`).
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
| [XPBD soft-body grabbing](Theory-XPBD-Soft-Body-Grabbing.md) | Hand grabbing (`v3.7-grab`, `v3.6-grab`): compliant tissue on bone, non-penetrating capsule contact, Coulomb friction, force-limited two-way hand, and pressure from solver multipliers |
| [Bio-fluids](Theory-Bio-Fluids.md) | Continuous surface sampling, tangent-gravity droplet flow, stick–slip, coalescence, dripping, wet-trail film |
| [Cloth & NeDO simulation](Theory-Cloth-Simulation.md) | Phase 3 (`v3.8` planned) spec: 114K-param NeDO GNN solver, Newton DAT collision, multi-panel `StitchEnergy` garments, two-way soft-tissue compression, wet-trail absorption & opt-in volumetric Neo-Hookean mode |

## Findings
| Page | Covers |
| :--- | :--- |
| [v3.7 review](Findings-v3.7-Review.md) | Prototype lineage, spec-by-spec review of v3.7, bugs found and fixes |
| [Hand-grab v3.7](Findings-Hand-Grab-v3.7.md) | Audit of `v3.6-grab` (HG7-1 to HG7-12), measured results of `v3.7-grab`, controls, and the plan to add it to the main studio |
| [XPBD hand-grab review](Findings-XPBD-Hand-Grab-Review.md) | Superseded review of Example 2 (`v3.6-grab`) prototype lineage, **B-HG1–B-HG7** defects and fixes, smoke verification status |
| [Slider audit](Findings-Slider-Audit.md) | Headless audit of all 28 sliders, issues #6–#15 and their fixes, lessons learned |
| [Guardrails](Findings-Guardrails.md) | Hard-won WebGL / geometry / hygiene rules and the bugs behind them |
| [Code vs theory](Findings-Code-vs-Theory.md) | Where code, comments and cited theory disagree; suspected bugs B1–B5 |
| [Phase 2 parity](Findings-Phase2-Parity.md) | Modular TypeScript architecture, golden-fixture parity, 12-view screenshot diff and smoke results |
| [v3.8 NeDO cloth review](Findings-v3.8-NeDO-Cloth-Review.md) | Independent review of PR #56 (Phase 3 `v3.8`): what is confirmed, open defects **B-NC1–B-NC10** (inert WebGPU solver, non-draping CPU solver, non-upstream network, weight provenance), lessons |
| [NeDO research](Findings-NeDO-Research.md) | Deep research on Neural Deformable Optimizer (`NEDW` weight spec, 27-stage WebGPU pipeline, `JointBody` DAT, V8 CPU benchmark & Phase 3 architecture) |

## Reference
| Page | Covers |
| :--- | :--- |
| [Sources](Sources.md) | Papers, books, repositories and libraries, with licences and where each is used |
| [v3.8 NeDO cloth review checklist](../REVIEW_v3.8_nedo_cloth.md) | Slice-by-slice status, re-run gates and merge recommendation for PR #56 (status: open) |
| [v3.6-grab review](../REVIEW_v3.6_hand_grab.md) | Spec-by-spec review checklist for Example 2 (`singles/v3.6-hand-grab/index.html`) |
| [Phase 2 plan](../PHASE2_PLAN.md) | Slice-by-slice plan to split the single-file app into TypeScript modules (status: complete) |
| [Phase 3 rework plan](../PHASE3_REWORK_PLAN.md) | Handoff plan to resolve the v3.8 review: owner decisions D1–D4 (taken), weight decoupling contract and slices R0–R6 with gates (status: ready, on hold) |
| [Phase 3 NeDO cloth plan](../PHASE3_NEDO_CLOTH_PLAN.md) | Deep research on NeDO and slice-by-slice implementation plan (`S0`–`S9`) for WebGPU/CPU cloth & soft-tissue coupling |
| [Repository bootstrap guide](../REPO_BOOTSTRAP.md) | Original project brief, objectives and phased plan |
| [Provenance](../PROVENANCE.md) | Where every file came from; licensing boundary |

## Keeping the wiki honest
- Formulas and constants on theory pages must match the modular implementation under `src/` (and `singles/v3.7-single/index.html` or the `singles/v3.7-hand-grab/` and `singles/v3.6-hand-grab/` studios); cite identifiers and module paths or approximate line numbers.
- Only cite sources listed in [Sources](Sources.md), and only for what they say. Mark heuristics as heuristics and unchecked sources as unverified.
- When a fix changes behaviour, update the relevant theory page and add the finding in the same PR.
