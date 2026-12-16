# Findings: v3.7 Review

The v3.7 review checked the Grok-repaired prototype against the v3.4–v3.7 feature spec in
[`REPO_BOOTSTRAP.md`](../REPO_BOOTSTRAP.md) §2 and §5. The review combined code reading with tests run in headless
Chromium (SwiftShader). It found two real bugs, both fixed in PR #2:
- a pectoral left/right symmetry break of up to 1.6 mm;
- a wet-trail texture that was not re-uploaded during evaporation.

PR #4 closed the remaining spec gaps: phone shader, OBJ/MTL export, and camera in settings. PR #5 fixed mobile framing.
The review is closed in [`REVIEW_v3.7.md`](../REVIEW_v3.7.md). The modular TypeScript port in
[Phase 2 plan](../PHASE2_PLAN.md) is now complete and live at `/`; see [Phase 2 parity](Findings-Phase2-Parity.md).

## Prototype lineage

| Stage | Archive | State |
| :--- | :--- | :--- |
| v3.3 stable | `legacy/biomorph_v3_3_stable.html` | Working. Served at `/singles/v3.3/` (with redirect at `/v3.3/`) since PR #3. |
| v3.7 working copy | `legacy/biomorph_v3_7_wip.html` | Broken: 9 `// ... existing code ...` placeholders and duplicated shader/droplet blocks. Renders an empty viewport. |
| v3.7 Grok repair | `legacy/biomorph_v3_7_grok_repair.html` | Placeholders filled; renders and responds to input. Basis of the archived `/singles/v3.7-single/` build and the modular TypeScript studio now live at `/`. |

The original brief calls the broken copy `biomorph_v3_3_copy.html`; the repository uses the `legacy/` names above.
PR #1 bootstrapped the Pages site and archived the prototypes. PR #3 moved v3.7 to the site root and v3.3 to `/v3.3/` (subsequently grouped under `singles/`).

## Spec status by item

Status values:
- **Met**: matched the spec as built.
- **Fixed in review**: a defect was corrected in PR #2.
- **Closed in PR #4**: a gap was resolved in PR #4.

### v3.4 Bilateral symmetry

| Item | Status | Evidence |
| :--- | :--- | :--- |
| Mirror quad diagonals across `halfSegV` | Met | `indices` loop splits at `SEG_V >> 1` |
| Clamp near-zero `sin(θ)` | Met | `Math.abs(rawSinT) < 1e-12 ? 0 : rawSinT` |
| Clamp near-zero `cos(θ)` | Fixed in review (PR #2) | Bug 1 below |
| Independent L/R breasts and pectorals, `smoothstep` blend at `xChest = 0` | Met | `evalBreastSide(±1)`, `evalPecSide(±1)` |
| Symmetric Jacobi shear buffer (`dispBuf`) | Met | 120 idle physics steps: mirror error 0 |
| Bilateral Breast Symmetry slider `[-0.35, 0.35]`, default 0, snap button | Met | `slider-breast-symmetry`, `btn-center-symmetry` |
| Mirror error, 5 parts × 3 genders × 4 shapes | Met after fix | Before: 2.5e-4 to 1.6e-3. After: ≤ 2.4e-16. |

### v3.5 Centred framing and X offset

| Item | Status | Evidence |
| :--- | :--- | :--- |
| Default orbit `θ = 0.0`, `φ = 1.50` | Met | Measured at load |
| Chest / Bust Center X slider `[-0.06, 0.06]`, default 0, snap button | Met | `slider-chest-offset-x`, `btn-center-chest-x` |
| Offset wired into breasts, pectorals and the physics midline | Met | `xChest = xBase − chestOffsetX`; `centerLineX` in `stepSoftBodyPhysics` |

### v3.6 Multi-mesh OBJ and settings shelf

| Item | Status | Evidence |
| :--- | :--- | :--- |
| Stitched smooth `vn`, `vt`, valid face indices | Met | 7,905 body vertices; all `f` indices in range |
| Live-deformed vs rest-pose toggle | Closed in PR #4 | Rest-pose export computes normals from `restPos` (`computeRestNormals`) |
| Baked world-space droplets and rivulets | Closed in PR #4 | One `o BioMorph_BioFluid` object with droplet and rivulet groups (previously 735 objects) |
| `BioMorph_Dermis` / `BioMorph_Areola` material groups | Closed in PR #4 | Faces split by mean areola mask > 0.5; companion `.mtl` with linear Kd |
| Metadata header | Closed in PR #4 | `# BIOMORPH_META:{…}`; import also accepts the older `BIOMORPH_JSON` |
| Full state serialization, including camera | Closed in PR #4 | Saves and restores `{theta, phi, radius, target}` |
| JSON round-trip | Met | `captureSettings` → mutate → `applySettings` gives identical JSON |
| Shelf: Save, Load, JSON, Delete, Export Pack, Import | Met | `localStorage` key `biomorph_saved_snapshots_v3`, cap 24 |
| Per-row OBJ export | Closed in PR #4 | Loads the profile, then exports `.obj` + `.mtl` |

### v3.7 Continuous manifold bio-fluids

| Item | Status | Evidence |
| :--- | :--- | :--- |
| `sampleSurfaceContinuous` (bilinear P, N, ∂P/∂u, ∂P/∂v) | Met | Seam jump 5.7e-7 (position), 1.4e-5 (normal), same as an interior cell edge |
| 2 semi-implicit Euler substeps | Met | `SUBSTEPS = 2` |
| Tangent gravity projection via metric tangents | Met | `gDotN`; `au, av = a·t / |t|²` |
| Stick–slip (`adhesion`), viscous drag, meander | Met | `pinBase`, `dragCoeff`, micro-pin noise |
| Coalescence | Met | Mass merge on overtake |
| Overhang drip when `N_y < −0.58` | Met | Also gated on mass and gravity |
| Meniscus basis, flattening, elongation, 5-segment wakes | Met | `fSide`, `fDir`, `fNorm`; `TRAIL_SEGMENTS = 5` |
| 256² UV wet-trail canvas with evaporation | Fixed in review (PR #2) | Bug 2 below |
| `uFluidTrailMap` in the single `skinMaterial` shader | Met | One material declaration |
| Measured run: sweat, 60 % secretion, 5 s | Met | 132 drops active; about half flowed down; 4–5 dripped; no NaN |

All shader guardrails pass; see [Findings: Guardrails](Findings-Guardrails.md).

## Bugs found and how they were fixed

| # | Bug | Cause | Fix | PR |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Pectoral L/R symmetry off by up to 1.6 mm whenever the masculine blend > 0 | `cos(3π/2) = −1.8e-16` but `cos(5π/2) = +3.1e-16`, so the gate `cosT > 0.0` let only one lateral column through | Clamp `cos(θ)` like `sin(θ)`. Mirror error now ≤ 2.4e-16 everywhere. | #2 |
| 2 | Wet trails of pinned or idle droplets froze on screen | The evaporation fade reached the GPU only on frames where a droplet painted | Upload the trail texture on every fade step | #2 |
| 3 | Phones got a reduced "safe skin" (72×64 mesh, stock material) | Grok's mobile path disabled the multilayer shader | Phones run the full shader at 92×84, MSAA off, pixel-ratio cap 1.5; the stock material is used only after a real compile/link failure | #4 |
| 4 | OBJ/MTL export and settings gaps | No material groups, `.mtl`, rest-pose normals, camera in settings or per-row OBJ | Added (see v3.6 table) | #4 |
| 5 | Phone HUD covered the neck; tool bar covered the hips | Framing ignored the overlay UI | `frameAnatomy()` fits the body into the band between HUD and tool bar | #5 |

**Retracted claim.** During the review it was first claimed that an 8-bit canvas fade with a low-alpha black fill stalls
and never reaches zero. A direct test showed Chrome fades fully to 0. The claim and its "fix" were dropped before PR #2. (Later, under Chrome 159 Skia RGBA8, repeated low-alpha `fillRect` compositing *did* stall at `red = 18`; the Phase 2 modular port resolved this across browsers with a software `Uint8Array` red-channel buffer in [`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) — see [Findings: Phase 2 parity](Findings-Phase2-Parity.md).)

## Additions not in the spec

| Addition | Outcome |
| :--- | :--- |
| Boot overlay with readable WebGL error states | Kept |
| Shader-compile fallback to the stock material | Kept and made visible: checked after the first compile and whenever a new program variant appears; toast, amber **STD SKIN** HUD badge, console warning (PR #4) |
| Mobile "safe skin" on phone user agents | Replaced by the full shader with the announced fallback (bug 3) |
| Mobile layout | Framing band fit; phone viewport 54vh → 58vh (PR #5) |

## Regression coverage

`npm run smoke` runs five scenarios, reading invariants through the `?debug` hook (`window.__biomorph`):
1. **Desktop v3.7 (`/`):** all invariants, OBJ/MTL/camera checks, and every `scripts/checks/*.mjs`.
2. **Emulated iPhone 13 (`/`):** the multilayer program compiles, with no fallback.
3. **Simulated GPU link failure (`/`):** the fallback engages, the badge shows, and dry clearcoat stays 0.
4. **v3.3** at `/singles/v3.3/`.
5. **v3.7-single** archived parity baseline at `/singles/v3.7-single/`.

See also: [Findings: Slider audit](Findings-Slider-Audit.md), [Findings: Phase 2 parity](Findings-Phase2-Parity.md).
