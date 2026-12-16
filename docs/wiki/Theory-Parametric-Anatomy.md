# Theory: Parametric Anatomy

BioMorph 3D builds its body from a single closed cylindrical grid parameterised by height `u` in [0, 1] and angle `theta`, implemented in [`src/anatomy/meshBuffers.ts`](../../src/anatomy/meshBuffers.ts), [`src/anatomy/evaluator.ts`](../../src/anatomy/evaluator.ts), [`src/anatomy/torso.ts`](../../src/anatomy/torso.ts), [`src/anatomy/limbsAndHead.ts`](../../src/anatomy/limbsAndHead.ts), [`src/anatomy/normals.ts`](../../src/anatomy/normals.ts), [`src/anatomy/vertexColors.ts`](../../src/anatomy/vertexColors.ts), [`src/anatomy/morphology.ts`](../../src/anatomy/morphology.ts), [`src/core/math.ts`](../../src/core/math.ts), and [`src/ui/sync.ts`](../../src/ui/sync.ts). For every vertex, `evaluateAnatomy(u, theta)` (`evaluator.ts`; archived `singles/v3.7-single/index.html` ~line 1612) returns a position, a tissue compliance, a shade (crease occlusion) value, an areola mask and a chest-side tag. The position is a base elliptical cross-section whose radii are sums of smooth Gaussian and smoothstep shape terms (shoulders, waist, hips, muscle bellies, jaw, glutes), scaled by the user controls gender, muscle, fat, girth and age. Breasts and pectorals are added as bilateral blobs evaluated in exact mirror coordinates and blended with a smooth partition of unity across the midline, so symmetry is exact by construction rather than by post-correction. Everything is C-infinity (or at least C1) in the parameters, which is what the soft-body solver and the skin shader need. The model is a hand-built heuristic: the layered-anatomy idea comes from the listed sources, but no anatomical data set, bone or muscle geometry, or fitted statistical model is used.

Approximate line numbers below refer to the archived single-file baseline [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html).

## 1. The (u, theta) cylindrical grid

Constants (~line 1547): `SEG_U = 92` rings from pole to pole and `SEG_V = 84` circumferential columns, `VERT_COUNT = (SEG_U + 1) * (SEG_V + 1)`. The extra `+1` in each direction is deliberate: the last column `i = SEG_V` duplicates the first `i = 0`, and the last ring is the other pole, so UVs and bump sampling can wrap cleanly while positions coincide.

`rebuildMorphology()` (~line 2101) fills the grid:

```
u     = j / SEG_U
vFrac = i / SEG_V
theta = Math.PI + vFrac * Math.PI * 2
uvs   = (vFrac, u)
```

Because of the `Math.PI +` offset, the seam columns (`i = 0` and `i = SEG_V`, `theta = pi` and `3*pi`) lie on the posterior spine (`cos theta = -1`, which is -Z) and the anterior midline (`cos theta = +1`, +Z) sits at `i = SEG_V / 2 = 42` (`theta = 2*pi`). Anterior features such as the chest and navel therefore never sit on the seam. Lateral columns are `i = 21` (`sin theta = -1`, -X, left) and `i = 63` (`sin theta = +1`, +X, right).

Duplicated seam columns have equal positions (same trig up to float rounding) but separate vertex normals, which `computeVertexNormals()` would compute from different neighbour triangles. `stitchSeamNormals()` (~line 2018) calls `geometry.computeVertexNormals()` and then `stitchSeamColumns()` (~line 2026), which sums the normals of columns 0 and `SEG_V` for each ring, renormalises, and writes the result to both. The seam shades smoothly, and the skin shader's periodic UV handling does the rest (see [Theory-Skin-Rendering.md](Theory-Skin-Rendering.md)).

Parts: `state.part` selects one of five segments, each with its own height (`torso` 1.48, `arm` 1.44, `leg` 1.56, `head` 1.18, `glutes` 1.24) and `y = (u - 0.5) * height`.

## 2. Watertight poles: `capFactor`

At `u = 0` and `u = 1` the ring must collapse to a point or the body is open and shows a hole. The evaluator multiplies the lateral and anterior radii by a closure factor:

```
capBot    = smoothstep(0.0, 0.055, u)
capTop    = smoothstep(1.0, 0.945, u)
capFactor = Math.pow(capBot * capTop, 0.42)
x = rx * sinT * capFactor
z = rz * cosT * capFactor (+ spineOffsetZ * capFactor on the torso)
```

`smoothstep` is the clamped Hermite $3t^2 - 2t^3$ (`index.html` ~line 851) and works with reversed edges, which is how `capTop` is written. Near the pole `capBot` is about $3(u/0.055)^2$, so `capFactor` behaves like $u^{0.84}$: the radius goes to zero at the pole with a slightly blunt rather than conical profile. The exponent 0.42 is a shape choice. Because the radii hit exactly zero, each pole ring is a single point replicated across all `SEG_V + 1` columns.

AGENTS.md 6.3 rule 1 requires these smooth closures plus the seam normal stitch; both are in place.

## 3. Outward CCW winding with mirror-symmetric diagonals

The index buffer (~line 1567) is generated once per grid cell `(j, i)`:

```
a = j*(SEG_V+1)+i   b = a+1   c = (j+1)*(SEG_V+1)+i   d = c+1
if (i < halfSegV)  tris (a, b, c) and (b, d, c)    // diagonal b-c
else               tris (a, b, d) and (a, d, c)    // diagonal a-d
```

Both orderings are counter-clockwise when seen from outside (smoke test checks outward winding), so `FrontSide` culling shows the outside of the body; reversed winding would make the body look like a hollow transparent shell (AGENTS.md 6.3 rule 1). The diagonal switches at the sagittal midline `i = SEG_V / 2`. A cell at column `i` and its mirror at `SEG_V - 1 - i` get opposite diagonal directions, which are exact mirror images (diagonal `b-c` maps to `a-d`). A single fixed diagonal everywhere would make the triangulation, and so interpolated shading and soft-body behaviour, subtly handed, and the smoke test's L/R mirror error check (< 1e-5) would not be meaningful for normals.

## 4. Evaluator structure: sums of smooth terms

The inputs read at the top of `evaluateAnatomy`:

- `g = state.anatomy.gender` (0 feminine, 1 masculine; the default is a neutral 0.5), `fem = 1 - g`.
- `mus` muscle (default 0.42), `fat` (0.32), `girth` (1.0) as a global scale.
- `ageNorm = clamp((age - 18) / 57, 0, 1)` and `ageW = clamp((age - 26) / 49, 0, 1)`. `ageW` is zero at the default age 26 and reaches 1 at 75; it drives the limb, head and glute laxity terms added in PR #16.

Two primitive shape functions (~lines 851-860):

$$
\operatorname{gaussian}(x,\sigma) = e^{-x^2/(2\sigma^2)}\ \ (\sigma \ge 10^{-4}),\qquad
\operatorname{smoothstep}(a,b,x) = t^2(3-2t),\ t = \operatorname{clamp}\!\left(\tfrac{x-a}{b-a},0,1\right)
$$

Gaussians give localised bumps along `u` (a shoulder, a muscle belly); smoothstep gives plateaus and gates (the front or back half, the neck taper). Facing masks are built from the clamped cosine:

```
frontMask = smoothstep(-0.18, 0.45,  cosT)
backMask  = smoothstep(-0.18, 0.45, -cosT)
```

Each part then assembles `rx` (lateral radius) and `rz` (antero-posterior radius) as a base value plus terms, multiplied by a taper and `girth`, and the surface point is `(rx*sinT, y, rz*cosT) * capFactor`. Three representative terms, quoted from the code:

**Torso silhouette (~lines 1655-1663).**

$$
\begin{aligned}
\text{waistPinch} &= -(0.098\,\text{fem} + 0.044\,g)\,(1 - 0.52\,\text{fat})\ \mathcal{G}(u-0.46,\ 0.125)\\
\text{hipFlare} &= (0.118\,\text{fem} + 0.022\,g + 0.052\,\text{fat})\ \mathcal{G}(u-0.19,\ 0.145)\\
r_x &= \big(0.312 + 0.028 g + \text{shoulderBroad} + \text{ribcage} + \text{waistPinch} + \text{hipFlare} + 0.055\,\text{fat}\big)\cdot\text{neckTaper}\cdot\text{girth}
\end{aligned}
$$

where $\mathcal{G}$ is the `gaussian` function above, `shoulderBroad = (0.045 + 0.095 g + 0.040 mus) * gaussian(u - 0.81, 0.11)` and `neckTaper = lerp(1.0, 0.36 + 0.06 g, smoothstep(0.84, 0.97, u))`. Feminine values deepen the waist and widen the hips; masculine values widen the shoulders; fat shrinks the waist pinch by up to 52 percent and adds a uniform 0.055. There is a small squaring factor `crossSquircle = 1 + 0.024 cos(4 theta) smoothstep(0.08, 0.85, u)` applied to both radii, and the torso `z` also gets a sagittal spine S-curve (`thoracicCurve`, `lumbarLordosis`, `sacralSweep`, `neckPoise`) multiplied by `capFactor`.

**Arm biceps (~line 1929), with the age term.**

`bicepBelly = (0.030 + 0.044 mus + 0.020 fat) * gaussian(u - 0.62, 0.13) * frontMask * (1.0 - 0.12 * ageW)`

The belly is restricted to the front half by `frontMask`, grows with muscle and fat, and softens by up to 12 percent with age. `rz = (rBase + bicepBelly + tricepBelly + tricepLax) * 0.96`.

**Head neck muscle (~lines 1970-1974), zero at the defaults.**

```
neckBand    = gaussian(u - 0.20, 0.10)
scmProfile  = neckBand * smoothstep(0.25, 0.80, absSinT) * smoothstep(-0.10, 0.60, cosT)
trapProfile = neckBand * (0.35 + 0.65 * smoothstep(0.10, 0.70, absSinT)) * backMask
neckMuscle  = (mus - 0.42) * (0.014 * scmProfile + 0.020 * trapProfile)
```

The factor `(mus - 0.42)` vanishes at the default muscle value, so existing saved looks are unchanged; raising muscle thickens the anterolateral (sternocleidomastoid) and posterior (trapezius) neck, lowering it thins it. Jowl, submental and frontal neck laxity terms are scaled by `ageW` and are also zero at age 26.

The leg (`thighSweep`, `quadRidge`, `hamstring`, `kneeCap`, `calfGastroc`, `legAge`) and glute (`gluteVol`, `dome`, `cleft`, `crease`) parts follow the same pattern. Glute volume is `(0.165 fem + 0.095 g + 0.075 fat + 0.045 mus) * girth * (1 - 0.06 ageW)` and is pushed backwards (`z -= dome + cleft + crease`), with the dome centred at `|x| = 0.145 girth`. On the torso the same back-of-body structure (erector spinae, scapula, Venus dimples, glute domes, cleft, infragluteal fold) is added when `backMask > 0.01`.

## 5. C-infinity breast profile

Early prototypes branched on the sign of the vertical offset, `if (eta >= 0)`, with different upper and lower formulas, which left a horizontal cut at the breast equator. v3.7 uses one expression with a smooth pole transition (AGENTS.md 6.3 rule 2):

$$
t_\text{lower} = \tfrac12 - \tfrac12\tanh(1.65\,v_\text{norm}),\qquad v_\text{norm} = \frac{dy}{v_\text{Rad}}
$$

In `evalBreastSide(sideSign)` (~line 1718) this is `tLower = 0.5 - 0.5 * Math.tanh(vNormRaw * 1.65)` with `vNormRaw = dy / vRad`. It is 0 well above the breast centre and 1 well below, with all derivatives continuous. The effective vertical radius blends upper and lower fullness through it:

```
supScale = lerp(1.36, 1.06, clamp(0.45 + shapeUpperFill - 0.35*sidePtosis, 0, 1))
infScale = lerp(0.84, 1.06, clamp(sidePtosis + 0.35*shapeLowerWeight, 0, 1))
effVRad  = vRad * lerp(supScale, infScale, tLower)
r2       = (dx/hRad)^2 + (dy/effVRad)^2
```

The dome shape is `dome = (core*0.78 + skirt*0.22) * skirt * upperSlopeBias` with `core = pow(max(0, 1 - r2*0.72), 0.52)` and `skirt = smoothstep(2.45, 0.12, r2)`, and `upperSlopeBias` blends with the same `tLower`. Projection is `projDepth = (0.168 * sideVol^0.80 * shapeProjMod + 0.026 fat) * fem * girth`, splitting into forward `outZ`, lateral `outX` (using the yaw angle `yawRad`), and a ptosis sag `hangY` that is multiplied by `tLower`, so only the lower part drops. The inframammary crease is `imfCrease = -0.014 * sideVol^0.65 * fem * gaussian(imfDist, 0.55) * smoothstep(0.15, -0.35, ny) * anteriorWrap`. The `breastShape` presets (`round`, `bell`, `eastwest`; `teardrop` is the zero offset set) change only the five scalar offsets `shapeUpperFill`, `shapeLowerWeight`, `shapeDivYaw`, `shapeGapMod`, `shapeProjMod`.

The cutoff `r2 >= 2.65` returns zero displacement; because `skirt` has already fallen to 0 well before that, the cutoff does not introduce a visible edge.

The pectorals (`g > 0.01`, `cosT > 0.0`, `u` in 0.50 to 0.88) use a super-Gaussian plate `pecPlate = exp(-0.5 * (|pdx|^2.4 + |pdy|^2.6))` per side with four shape presets (`athletic`, `broad`, `sculpted`, `lean`), the same partition-of-unity blend (half-width `pBlendW = 0.024 * girth`), an inferior shelf cut and a sternal furrow.

## 6. Bilateral evaluation, midline blend, asymmetry and chest offset

Each breast is evaluated independently in its own coordinates and then combined:

```
dx = xChest - sideSign * baseCenterX
...
bL = evalBreastSide(-1);  bR = evalBreastSide(+1);
blendW = 0.028 * girth
wR = smoothstep(-blendW, blendW, xChest);   wL = 1 - wR
x += wL*bL.dx + wR*bR.dx   (same for y, z)
```

`wL + wR = 1` is a partition of unity, and the Hermite smoothstep is odd about its midpoint, so `wR(x) = wL(-x)` and `wL = wR = 0.5` exactly at `xChest = 0`. A left vertex at `-x` therefore receives the mirror of what the right vertex at `+x` receives, with no snap at the sternum. The same pattern is used for the pectorals. Without the partition, hard `if (x > 0)` branching would produce a visible step on the midline.

Controls that deliberately break symmetry:

- `breastAsymmetry` (`asym`, 0 is exact): `sideVol = clamp(chestVol * (1 + sideSign * asym * 0.42), 0.20, 2.25)` and `sidePtosis = clamp(ptosis + sideSign * asym * 0.24, 0, 1)`, so one side is bigger and lower, and the other smaller and higher.
- `chestOffsetX`: `xChest = xBase - chestOffsetX * girth` shifts the whole chest coordinate frame sideways relative to the torso, moving both breasts together.

At the defaults both are 0 and the evaluator is exactly mirror-symmetric, which `scripts/smoke.mjs` checks (L/R mirror error < 1e-5 for every part, gender and shape).

## 7. The near-zero sin/cos clamp (PR #2)

At the lateral columns `theta` is 3pi/2 or 5pi/2 (in the grid, `i = 21` and `i = 63`), where `cos theta` should be exactly 0. In IEEE doubles the computed values are `Math.cos(theta)` of about `-1.8e-16` at `i = 21` and `+3.1e-16` at `i = 63`. Several gates test the sign of the cosine, for example the pectoral block's `cosT > 0.0`. One lateral column therefore passed the gate and the other did not, so one side had an anterior feature and the other did not, and the chest was not mirror-symmetric. This was found in the review that produced PR #2 ("Review v3.7; fix pectoral L/R symmetry and wet-trail upload").

The fix is at the top of the evaluator (~lines 1622-1629):

```
const sinT = Math.abs(rawSinT) < 1e-12 ? 0 : rawSinT;
const cosT = Math.abs(rawCosT) < 1e-12 ? 0 : rawCosT;
```

Both trig terms are snapped to 0 when below 1e-12, so the two lateral columns fall on the same side of every threshold. The rule for new code: never gate on the sign of a trigonometric function of `theta` without this clamp.

## 8. Feminine-only controls

Breast spacing, lift (ptosis) and bilateral symmetry only have an effect when the breast block runs, which is gated by `fem > 0.01` (~line 1687, with `cosT > -0.15 && u > 0.42 && u < 0.90`). At gender 1.0 (`fem = 0`) these sliders do nothing. Since PR #9-#11 (commit `cc8040b`), `syncAllUI()` (~line 3264) disables and dims the `data-fem-only` rows with exactly the same expression, `!(1.0 - state.anatomy.gender > 0.01)`, and sets the tooltip "Feminine only: no effect at Gender Dimorphism 1.0". The UI gate must stay identical to the evaluator gate; if one is changed the other must follow. The breast scale terms themselves (`projDepth`, `imfCrease`, areola, compliance) are also multiplied by `fem`, so they fade smoothly to zero rather than switching off abruptly.

## 9. Vertex-resolvable landmarks

A landmark smaller than the grid spacing can fall between vertices and disappear or alias (AGENTS.md 6.3 rule 3). The horizontal angular spacing is $\Delta\theta = 2\pi/\text{SEG\_V}$, which at the torso's lateral radius of about 0.31 is an arc of roughly 0.023 per column; the vertical spacing is `height / SEG_U` = 1.48 / 92 = about 0.016. The code sizes features against that:

- Nipple papilla `nippleR = 0.0175 * girth` and areola `areolaR = (0.034 + 0.008 * sideVol) * girth`, centred at a breast apex with `nacDist = hypot(dx - apexOffX, dy - apexOffY)`. Profiles are `areolaProfile = smoothstep(areolaR, areolaR * 0.15, nacDist)` and `nippleTip = pow(smoothstep(nippleR, 0.0, nacDist), 1.35)`; the projection is `nacProj = (0.006 * areolaProfile + 0.0145 * nippleTip) * fem * anteriorWrap`.
- Umbilicus (~lines 1892-1897): an ovoid pit `navelPit = -0.020 * exp(-0.5 * (nDx^2 + nDy^2))` with `nDx = x / (0.024 * girth)`, `nDy = (y - navelY) / (0.028 * girth)`, a shallower periumbilical dish, and a small superior hood `navelHood`. The Gaussian widths 0.024 and 0.028 are chosen to span at least one grid cell.

Landmark radii are tied to `girth` so they scale with the body rather than shrinking below grid resolution on a narrow body at the same vertex count. Note the radii are still absolute: the narrowest girth value can bring them close to one cell, so changing `SEG_U` or `SEG_V` requires re-checking them.

## 10. Masks produced alongside geometry

`evaluateAnatomy` returns `{ x, y, z, compliance, shadeMod, areolaMask, chestSide }` and `rebuildMorphology()` stores them in `complianceArr`, `shadeModArr`, `areolaMaskArr` and `chestSideArr`, one entry per vertex.

- **Compliance** (soft-tissue softness for the solver): base `0.22 + 0.32 fat + 0.14 ageNorm` on the torso, raised by breast domes (`comp = (0.78 + 0.36 sideVol + 0.25 fat + 0.22 ageNorm) * dome * fem`) and glutes (`clamp(0.55 + 0.35 fat + 0.20 fem, 0.3, 1.15)`), clamped per part. See [Theory-Soft-Body-Physics.md](Theory-Soft-Body-Physics.md).
- **shadeMod**: signed crease and cleft depth (linea alba, iliac line, navel pit, sternal valley, imf, glute cleft, spine furrow...), each scaled by a per-feature factor (for example `navelPit * 8.5`, `gluteCleft * 6.0`). `updateVertexColors()` turns it into baked occlusion `pow(clamp(1 + shadeMod * 1.15, 0.55, 1.08), 1.45)`.
- **areolaMask**: smooth 0 to 1 weight of the nipple-areola complex (and a 0.68-weighted male nipple mask); blends the dermis colour towards `0.56, 0.34, 0.30` in linear space.
- **chestSide**: -1 / +1 / 0 tag derived from the sign of `xChest` where the combined dome exceeds 0.06 (zero within 0.006 of the midline), used by the soft-body code to treat the two breasts separately.

**Planned Phase 3 (`v3.8`) tailored garments & interior tetrahedral shells.** Clean-room multi-panel garments (`garments.ts`) and opt-in volumetric tetrahedral soft tissue (`volumetricNedoBody.ts`) will reuse the `(u, θ)` cylindrical manifold, mirror-symmetric quad diagonals, near-zero `sin`/`cos` clamps, `compliance` (`100:1` radial stiffness layering), and `areolaMask` (wet-fabric translucency) directly from `evaluateAnatomy()`—introducing zero external human or garment scan meshes ([Theory-Cloth-Simulation.md](Theory-Cloth-Simulation.md)).

## 11. Where this is a heuristic

- All radii and amplitudes are hand-tuned constants. The sources (see below) describe anatomical layering (bone, muscle, fat, skin) but the code does not simulate or fit layers: `muscle` and `fat` are scalar multipliers on Gaussian bumps.
- There is no use of external base meshes or morph targets in v3.7; the licensing model from the OxiHuman reference (CC0-1.0 data with Apache-2.0 code) is a plan for later phases, not something implemented here.
- The smooth-min (`smin`) implicit-surface blending listed in REPO_BOOTSTRAP 3.2 is **not** used by `evaluateAnatomy`; blending is by additive Gaussians and smoothstep partitions.
- The "C-infinity" label holds for the tanh and Gaussian terms; `smoothstep` is only C1 at its edges, and the `r2 >= 2.65` cutoff and `Math.max(0, ...)` terms are C0 in principle (made invisible by the fact the terms are already ~0 there).

## Sources

See [Sources](Sources.md). Entries used here:

- Anatomy Transfer: Dicko Ali, Tiantian Liu, Benjamin Gilles, Marie-Paule Cani (2013), *ACM Transactions on Graphics* (anatomical layering reference: bone, muscle, fat thickness, skin boundary). Conceptual inspiration only; not implemented.
- Implicit Surfaces and Pattern Formation (smooth-min blending, `smin`): listed in REPO_BOOTSTRAP 3.2 for future work; not used by this evaluator.
- OxiHuman (clean-room, Apache-2.0 code with CC0-1.0 data): the licensing model for any future external base mesh.
- libigl: listed reference for differential surface solvers and Laplacian smoothing; not used by this evaluator.

Project rules: [AGENTS.md](../../AGENTS.md) section 6.3 (anatomical and topology guardrails) and `docs/REPO_BOOTSTRAP.md` section 6.

## Related

- [Theory-Cloth-Simulation.md](Theory-Cloth-Simulation.md)
- [Theory-Soft-Body-Physics.md](Theory-Soft-Body-Physics.md)
- [Theory-Bio-Fluids.md](Theory-Bio-Fluids.md)
- [Theory-Skin-Rendering.md](Theory-Skin-Rendering.md)
- [Findings-Guardrails.md](Findings-Guardrails.md)
