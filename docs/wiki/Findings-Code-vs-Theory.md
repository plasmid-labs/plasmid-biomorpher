# Findings: Code vs Theory

While writing the theory pages, the code was compared line by line with its own comments, the project brief and the
cited sources. This page lists every place where they disagree. Most are naming or documentation issues, where the code
is a deliberate real-time heuristic. Some were **suspected bugs** (B1–B4 fixed in `#19`–`#22` before Phase 2 S0; B5 remains an open UI choice).

Line numbers are approximate and refer to [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html) (root `index.html` at the time of writing).

## Suspected bugs

| # | Area | What happens | Where |
| :--- | :--- | :--- | :--- |
| B1 | Wet trails | With a fluid selected and Active Droplet Density at 0, trails never dry. Evaporation runs after the `activeCount === 0` early return. **Fixed (#19):** evaporation now runs before the early return whenever a fluid type is selected. | `updateBioFluids` |
| B2 | Soft body | `applyBiomechPulse` uses `sin(9y + 6x)` and `sgn(x)`, so the pulse is **not mirror-symmetric**. This breaks the exact L/R symmetry invariant. **Fixed** (#20). | `applyBiomechPulse` |
| B3 | Soft body | `settleSoftTissue` resets to `restPos` and ignores the gravity-sag anchor. At gravity ≠ 1 the body jumps when the physics resumes. **Fixed** (#21). | `settleSoftTissue` |
| B4 | Soft body | There are no substeps: `subDt = min(dt, 0.024)` and one step per frame. Below about 41 fps the simulation runs in slow motion instead of staying in real time. **Fixed** (#22). | `stepSoftBodyPhysics` |
| B5 | Bio-fluids | Dimmed viscosity, adhesion and bead rows (PR #14) are dimmed but still enabled. This is intended, but it is inconsistent with the feminine-only rows, which are disabled. | Bio-Fluids tab |

## Rendering: heuristics described as physics

- **Subsurface scattering is not the GPU Gems 3 method.**
  - There are no Gaussian variances and no texture-space blur, so there is no lateral light transport.
  - The six "Gaussians" are wrapped N·L lobes with hand-tuned offsets (0.14–0.60) and exponents (1.16–1.72).
  - Albedo is multiplied once, after the lobes.
  - `bloodTint`, `sssRim` and the `sssStrength` over-scatter above 1.0 are artistic additions.
  - See [Theory: Skin rendering](Theory-Skin-Rendering.md).
- **Diffuse scale:** the custom direct diffuse has no `1/π`, while the stock r128 Lambert includes `RECIPROCAL_PI`. The
  result is about π× brighter than stock, and nothing says whether that is intended.
- **Toksvig-style widening** uses a constant `filteredVar = 0.08 × (1 − lodFade)`. It is not estimated from normal
  variance or mip data. `rhoDtApprox` and the wet F0 of 0.052 are also tuning values.
- **Pore comment vs code:** the comment says pores sit "near Voronoi junctions", but `poreMask` keys on small F1, which
  is the cell feature point.
- **Seam periodicity:** the `langer` term uses `freqX1 * 0.35`, which is not an integer, so it is not exactly periodic
  across θ = π. The amplitude is 0.08, so any step is small, but it contradicts the "zero seam discontinuity" comment.
- **Bump tangents:** the tangent frame comes from `dFdx`/`dFdy` of position and UV, which are smooth. Only the height
  avoids screen-space derivatives. Tangents are normalised, so the slope is not scaled by texel size.

## Anatomy

- The evaluator is hand-tuned scalar Gaussian and smoothstep shape terms. It does not use Anatomy Transfer's layered
  model, and `smin` from the brief is not used.
- The "C^∞" claim holds for the tanh and Gaussian terms only. `smoothstep` is C¹, and the `r2 >= 2.65` cutoff is C⁰.
- Landmark radii (navel, nipple) are absolute, not tied to grid spacing. Any change to `SEG_U`/`SEG_V` must re-check
  guardrail 11.

## Soft body: naming

- **"Kelvinlet touch"** (the single-file banner comment, and the brief's `softBodySolver.ts` description): the falloff is
  a Gaussian, `exp(−d²/0.68R²)`, plus a Gaussian ring. It is not an elastic Kelvinlet Green's function. During Phase 2
  S3, the misleading `"Kelvinlet"` comment was removed in [`softBodySolver.ts`](../../src/physics/softBodySolver.ts)
  while preserving identical math (`singles/v3.7-single/index.html` remains untouched for byte-parity).
- **"Volume-preserving lateral" Poisson bulge:** the force acts along +n̂, not laterally, and no volume is tracked.
  In S3, [`softBodySolver.ts`](../../src/physics/softBodySolver.ts) reworded this comment to `"Outward Poisson rim bulge
  heuristic along +hitNormal"` (`singles/v3.7-single/index.html` remains untouched).
- **"Structural springs":** there are no neighbour springs. Coupling comes only from shear smoothing and the edge
  constraint. The misleading `"structural springs"` comment was removed in
  [`softBodySolver.ts`](../../src/physics/softBodySolver.ts) during S3 with identical math (`singles/v3.7-single/index.html`
  remains untouched).
- **Damping ζ** is not a classical damping ratio. The effective ratio is about `7ζ/√k`: roughly 0.16 at the defaults
  and 0.58 at the slider maximum.
- The shear, edge and re-clamp passes correct positions only, never velocities.
- **HUD "kPa"** is `maxForce × 0.42` and is uncalibrated, like the stiffness label fixed in #12.
  [`softBodySolver.ts`](../../src/physics/softBodySolver.ts) explicitly documents `peakPressureKPa` as an uncalibrated
  force metric, while [`main.ts`](../../src/main.ts) keeps the `"kPa"` HUD string for Phase 2 UI/screenshot parity with
  `singles/v3.7-single/index.html`.

## Bio-fluids: naming

- **"Stokes" drag** is a tuned linear drag with a mass-dependent rate. During Phase 2 S4, the misleading `"Stokes"`
  comment was removed in [`hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts) in favour of `"Viscous linear
  mass-adjusted drag"`, preserving identical math (`singles/v3.7-single/index.html` remains untouched for byte-parity).
- **Coalescence** keeps 72 % of the small droplet's mass and divides momentum by the merged mass. Neither mass nor
  momentum is conserved.
- **Gravity constants differ:** 1.95 × type factor on the surface and 3.8 in free fall. Free fall has no drag or
  collision.
- **Adhesion flattening:** lower adhesion flattens droplets more. That is the opposite of a strong-wetting reading.
- **Trail half-lives** are about 1.6 s (sweat) and 3.1 s (oil, serum).

## Suggested handling

1. **Done for B1–B4 (#19–#22):** B1–B4 were fixed before S0 and are covered by golden and regression tests in S3/S4
   ([`solverChecks.test.ts`](../../tests/physics/solverChecks.test.ts), [`golden.test.ts`](../../tests/fluids/golden.test.ts)).
   B5 remains an open UI-consistency choice.
2. **Partially done in Phase 2 (S3/S4):** misleading comments (`"Kelvinlet"`, `"structural springs"`,
   `"Volume-preserving lateral"`, and `"Stokes"` drag) were removed or reworded in
   [`softBodySolver.ts`](../../src/physics/softBodySolver.ts) and
   [`hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts) while preserving identical math (`singles/v3.7-single/index.html`
   remains untouched for byte- and screenshot-parity). Relabeling the user-visible HUD `"kPa"` readout in
   [`main.ts`](../../src/main.ts) was deferred out of the zero-behaviour-change Phase 2 swap.
3. Keep the rendering heuristics. Document them as heuristics on the theory pages, which is already done.
