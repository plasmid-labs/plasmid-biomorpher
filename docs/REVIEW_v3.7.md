# v3.7 feature review (Grok repair → `v3.7/index.html`)

Reviewed against the v3.4–v3.7 spec in [`REPO_BOOTSTRAP.md`](REPO_BOOTSTRAP.md) §2 and §5. The review combined
code reading with tests run in headless Chromium (SwiftShader WebGL). Each test called the page's own
functions and buffers. The geometry, fluid and serialization checks now run in `npm run smoke` through the
`?debug` hook.

Legend: ✅ meets spec · 🔧 fixed in this review · ⚠️ gap / deviation, decision or follow-up needed

## v3.4 Bilateral symmetry

| Item | Status | Evidence |
| :--- | :---: | :--- |
| Mirror quad diagonals across `halfSegV` | ✅ | `indices` loop splits at `SEG_V >> 1` |
| Clamp near-zero `sin(θ)` | ✅ | `Math.abs(rawSinT) < 1e-12 ? 0 : rawSinT` |
| Clamp near-zero `cos(θ)` | 🔧 | **Bug:** `cos(3π/2) = −1.8e‑16` and `cos(5π/2) = +3.1e‑16`, so only one lateral column passed the pectoral gate `cosT > 0.0`. Any masculine blend (gender > 0) broke L/R symmetry by up to **1.6 mm** (spec: < 1e‑5). Fixed by clamping `cos` the same way. |
| Independent L/R breasts + pectorals, `smoothstep` blend at `xChest = 0` | ✅ | `evalBreastSide(±1)`, `evalPecSide(±1)` |
| Symmetric Jacobi shear buffer (`dispBuf`) | ✅ | Idle physics for 120 steps: mirror error 0 |
| Bilateral Breast Symmetry slider `[-0.35, 0.35]`, default 0, snap button | ✅ | `slider-breast-symmetry`, `btn-center-symmetry` |
| **Measured** mirror error, 5 parts × (3 genders × 4 shapes) | ✅ after fix | All ≤ 2.4e‑16 (before the fix: 2.5e‑4 to 1.6e‑3 for gender 0.5 and 1) |

## v3.5 Centred framing & X offset

| Item | Status | Evidence |
| :--- | :---: | :--- |
| Default orbit `θ = 0.0`, `φ = 1.50` | ✅ | Measured at load |
| Chest / Bust Center X slider `[-0.06, 0.06]`, default 0, snap button | ✅ | `slider-chest-offset-x`, `btn-center-chest-x` |
| Wired into breasts, pectorals and physics midline repulsion | ✅ | `xChest = xBase − chestOffsetX`; `centerLineX` in `stepSoftBodyPhysics` |

## v3.6 Multi-mesh `.OBJ` & Settings Shelf

| Item | Status | Evidence |
| :--- | :---: | :--- |
| `vn` stitched smooth normals, `vt`, valid face indices | ✅ | Export parsed: 7 905 body verts, `f` indices in range |
| Live-deformed vs rest-pose toggle | ⚠️ | Toggle works for positions, but **rest-pose export still writes the live (deformed) normals** |
| Baked world-space droplets + rivulets | ✅ / ⚠️ | Works, but each droplet and each trail segment is its own `o` object: 735 objects and 89 k verts at 60 % secretion. Should merge into one `biofluid` object. |
| `BioMorph_Dermis` / `BioMorph_Areola` material groups | ⚠️ | **Missing.** There is a single `usemtl skin`, no areola split and no `mtllib` / `.mtl` file. |
| Metadata header | ⚠️ | Uses `# BIOMORPH_JSON:{…}` (spec says `# BIOMORPH_META`). It round-trips through import, so this is naming only. |
| Full state serialization | ⚠️ | Anatomy, physics, fluid, skin optics, texture and viewMode are saved; **camera orbit / target are not** (spec requires them). |
| JSON round-trip | ✅ | `captureSettings → mutate → applySettings` reproduces identical JSON |
| Shelf: Save, Load, JSON, Delete, Export Pack, Import `.obj/.json` | ✅ | `localStorage` key `biomorph_saved_snapshots_v3`, cap 24 |
| Shelf per-row `.OBJ` export | ⚠️ | Missing; rows offer JSON + Del only |

## v3.7 Continuous manifold bio-fluids

| Item | Status | Evidence |
| :--- | :---: | :--- |
| `sampleSurfaceContinuous` bilinear P, N, ∂P/∂u, ∂P/∂v | ✅ | Seam jump 5.7e‑7 (position), 1.4e‑5 (normal); same as an interior cell edge |
| 2 semi-implicit Euler substeps | ✅ | `SUBSTEPS = 2` |
| Tangent gravity projection → parametric accel via metric tangents | ✅ | `gDotN`, `au/av = a·t / |t|²` |
| Capillary stick-slip (`adhesion`), viscous drag, meander | ✅ | `pinBase`, `dragCoeff`, micro-pin noise |
| Coalescence | ✅ | Mass merge on overtake |
| Overhang drip when `N_y < −0.58` | ✅ | Plus mass and gravity gates |
| Meniscus basis, flattening, elongation, 5-segment tapered wakes | ✅ | `fSide/fDir/fNorm`, `TRAIL_SEGMENTS = 5` |
| 256² UV wet-trail canvas with evaporation | ✅ / 🔧 | **Bug:** the fade was only uploaded to the GPU on frames where a droplet painted, so trails of pinned or idle drops froze on screen. Fixed. |
| `uFluidTrailMap` in the single `skinMaterial` shader | ✅ | One material declaration; sampled once in the fragment shader |
| Adhesion slider, Surge Rivulets, Clear Wet Trails | ✅ | Wired |
| Measured run: sweat, 60 % secretion, 5 s | ✅ | 132 drops active, about half flowed down, 4–5 detached and dripped, no NaN |

## Shader guardrails (AGENTS.md §6.1)

All pass in v3.7. There are no GLSL `r1`/`r2` locals, no scientific float literals, no `dFdx/dFdy` on
height noise, and no scalar `sheen`. Every `pow` base is clamped or `max`'d, and there is exactly one
`skinMaterial`, one `dropletInstanced` and one `updateBioFluids`.

## Things Grok added that are not in the spec

| Addition | Assessment |
| :--- | :--- |
| Boot overlay with readable error states ("WebGL could not start…") | Good, keep |
| Shader-compile fallback: if the custom skin program is not runnable, revert to stock material | Good safety net, but it is **silent**. It should toast so a broken shader can't hide. |
| **Mobile "safe skin"** on any phone UA or small coarse-pointer screen | ⚠️ **Decision needed.** It disables the *entire* multilayer shader on phones (no SSS, pores, sebum or wet-film), drops the mesh to 72×64, and sets `clearcoat = 0.22` on dry skin, which goes against guardrail §6.2. v3.3 has no such path. |
| Mobile layout | HUD overlaps the top of the model on a 390 px-wide phone |

## Recommended next steps

1. Decide the mobile policy: keep the full shader on capable phones and fall back only on a real compile
   failure, or keep "safe skin" with `clearcoat = 0`.
2. Close the v3.6 export gaps: Dermis/Areola groups + `.mtl`, rest-pose normals, merged fluid object, camera
   in settings, per-row shelf OBJ.
3. Make the shader fallback visible (toast + HUD badge).
4. Promote v3.7 to the site root once 1–3 are done, and keep v3.3 at `/v3.3/`.
