# Findings: Slider Audit

A headless audit of all 28 studio sliders found 8 failing controls (issues #6–#13) with four root causes. All eight
were fixed in PR #14. Two follow-ups came out of the same work:
- neck-muscle and age coverage, plus a neutral default gender (PR #16);
- extreme-Grab mesh tearing (issue #15, fixed in PR #17).

This page records the method, results, root causes, fixes and lessons.

## Method

- **Workers:** four parallel Haiku audit workers, one per tab (Anatomy, Physics, Bio-Fluids, Textures). Each tested the
  production build in headless Chromium with SwiftShader.
- **Inputs:** sliders were driven the way a user drives them (`input` events), sweeping min → default → max.
- **What was measured:**
  - state
  - geometry, through `window.__biomorph` (`?debug`)
  - rendered pixels, using screenshot diffs and high-frequency energy for the pore sliders
  - value labels
  - NaN and console errors
  - the `captureSettings`/`applySettings` round-trip
- **Filing:** suspected failures were re-checked twice and confirmed in code. Each was then filed as one issue with
  steps, numbers, suspected cause and suggested fix.

## Results per tab

| Tab | Pass | Failing sliders | Issues |
| :--- | :---: | :--- | :--- |
| Anatomy | 7 / 10 | Breast Spacing, Teardrop Lift/Drop, Bilateral Symmetry: no effect at Gender 1.0 and not labelled feminine-only | #9, #10, #11 |
| Physics | 5 / 6 | Tissue Stiffness: label said "kPa" for a unitless gain | #12 |
| Bio-Fluids | 2 / 5 | Viscosity, Adhesion, Bead Scale: silent no-op with no droplets (Dry/Clean) | #6, #7, #8 |
| Textures | 6 / 7 | External Albedo Mix: no pixel change on the default Clean v1 skin | #13 |

Notes from passing sliders, not filed as failures:
- Gender, chest volume, chest offset, fat and girth behaved monotonically and kept symmetry on all parts.
- Damping, Poisson ratio, gravity, radius and force all moved in the expected direction.
- SSS, pores, sebum, roughness and vellus showed the right direction, but the effect is subtle at the default camera
  distance.
- Muscle had no effect on Cranium & Neck, and age had no rest-pose effect on the limbs, head or glutes. Both were later
  fixed in PR #16.

### Key measured evidence

| Issue | Slider | Measurement |
| :--- | :--- | :--- |
| #9 | Breast Spacing | Gender 1.00: 0.000 mm displacement at both ends. Gender 0.00: 54 mm / 62 mm. |
| #10 | Breast Ptosis | Gender 1.00: 0.000 mm. Gender 0.00: apex Y 0.216 → 0.109; 75 mm / 94 mm. |
| #11 | Bilateral Symmetry | Gender 1.00: 0.000 mm. Gender 0.00: 57 mm at each end. |
| #12 | Stiffness | Labels "6 / 28 / 90 kPa"; peak poke 192 / 163 / 36 mm. The value is an uncalibrated spring gain. |
| #13 | Albedo Mix | Clean v1: mean pixel diff 0.000 between 0 and 1. MPFB Pores 0.58; Vascular 0.13. |
| #6 | Viscosity | Dry/Clean: 0 droplets. Sweat: mean downward velocity −0.42 / −0.24 / −0.10 at 0.05 / 0.28 / 1.00. |
| #7 | Adhesion | Dry/Clean: 0 droplets. Sweat: fraction moving 1.00 / 1.00 / 0.87 at 0.05 / 0.36 / 0.95. |
| #8 | Bead Scale | Dry/Clean: 0 droplets. Sweat: radius 0.30 / 0.75 / 1.50 at 0.40 / 1.00 / 2.00 (linear). |

## Root causes and fixes (PR #14)

The fixes were implemented by smaller models in isolated worktrees: Haiku for #6–#8 and #12–#13, Sonnet for #9–#11.
They were reviewed and integrated by Opus.

1. **Feminine-only controls shown as active (#9–#11).**
   - Cause: the breast block is gated on `fem > 0.01`, where `fem = 1 − gender`.
   - Fix: the rows carry a "(feminine)" qualifier. At gender ≥ 0.99 they are disabled and dimmed, using the same gate
     as the geometry. Stored values are kept, and the state is re-synced on every path that changes gender.
2. **Droplet-only sliders silent without droplets (#6–#8).**
   - Cause: `updateBioFluids` returns early when no droplets are active.
   - Fix: a hint explains that these sliders act on droplets, and the rows are dimmed. A toast now announces the
     automatic Dry/Clean → Eccrine Sweat switch.
3. **Wrong unit (#12).**
   - Cause: `stiffnessBase = stiffness * 3.8` is a spring gain, never converted to kilopascals.
   - Fix: the title reads "Tissue Stiffness (spring gain)" and the value shows the bare number. Solver math is unchanged.
4. **Uniform ignored on the default preset (#13).**
   - Cause: `uTexMix` is only read when `uHasCustomTex == 1`.
   - Fix: the slider is disabled with a "needs a skin map preset" hint until a skin map or custom texture is bound.

Each fix ships an in-page regression check in `scripts/checks/*.mjs`, which `npm run smoke` loads automatically.

## Follow-ups

### PR #16: neutral default, neck muscle, age coverage, tether re-clamp
- **Default gender:** now 0.5 (Neutral).
- **Neck muscle:** muscle now drives sternocleidomastoid and trapezius fullness. The term scales with
  `(muscle − 0.42)`, so the default shape is unchanged; the neck grows by up to 20 mm from muscle 0 to 1.
- **Age coverage:** age now drives the arm, leg, head and glutes through `ageW = clamp((age − 26)/49, 0, 1)`. There is
  no change at age 26; at age 75 the largest changes are 6 / 8 / 10 / 15 mm.
- **Tether re-clamp:** the tether is re-applied after shear smoothing. The measured overshoot was ≤ 4 %, with a
  theoretical bound of about 9 %.
- Mirror error stays 0. New regression check: `age-muscle-coverage.mjs`.

### Issue #15 and PR #17: extreme Grab tears the mesh
- **Symptom:** at stiffness 6, force 2.00 and radius 0.55, Grab stretched edges 5.7–8.0× their rest length, with 41–43
  edges above 3×.
- **Cause:** per-vertex tethers differ between neighbours, and nothing bounds the length of the edge between them.
- **Fix:** two order-independent Jacobi passes after the shear smoothing pull any edge longer than 2.5× rest back
  toward that limit. The seam is re-synced and defaults are unaffected.
- **Measured:** a real-mouse extreme Grab went from 3.65× to 2.50×, and edges above 3× from 2 to 0. That run used a
  shorter drag than the issue's measurement, which explains the lower baseline.
- **Regression check:** `grab-edge-stretch.mjs` holds a harsher synthetic grab. It fails before the fix (4.80×, 10
  edges over) and passes after.

## Lessons learned

- **Don't run parallel headless browsers on a small box.** Four audit browsers on the 4-core sandbox pushed load to
  about 22 and got pages killed mid-run. Run one heavy headless job at a time; the smoke timeout is now 60 s.
- **In-page checks must not depend on order.** The fluid check first assumed a fresh page. It now sets its own state
  and restores settings afterwards.
- **Keep test discovery scoped.** Vitest picked up copies of the tests inside agent worktrees (48 tests instead of 12).
  It is now scoped to `tests/**`.
- **Agents drop conventions.** Audit workers omitted the required "Generated by Claude Code" footer on issues, so
  attribution comments were added afterwards. Re-state such rules in every agent prompt.
- **A control that cannot act must say so.** Three of the four root causes were silent no-ops. The fix pattern is a
  disabled state, a hint or a toast, plus a check that the control either acts or is disabled.

See also: [Findings: v3.7 review](Findings-v3.7-Review.md), [Findings: Guardrails](Findings-Guardrails.md).
