# Theory: Bio-Fluids

**Summary.** The v3.7 bio-fluid system — implemented across [`src/fluids/surfaceSampler.ts`](../../src/fluids/surfaceSampler.ts), [`src/fluids/hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts), [`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts), [`src/fluids/fluidAppearance.ts`](../../src/fluids/fluidAppearance.ts), and [`src/main.ts`](../../src/main.ts) (archived parity baseline: [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html), ~lines 2150–2715 and 1190–1215) — moves up to 220 droplets over the live, deforming body mesh. Each droplet has parametric coordinates $(u,v)$ on the grid. Its position, normal and tangents come from continuous bilinear sampling of the current vertex buffers. Gravity is projected onto the local tangent plane, converted to parametric accelerations through the metric tangents, and integrated with 2 semi-implicit Euler substeps per frame. A capillary-style stick-slip threshold, a linear drag, coalescence, overhang detachment and a free-fall mode complete the motion. Droplets are drawn as flattened, flow-aligned ellipsoids with short tapered wakes. They also maintain a 256×256 UV-space wet-trail texture that evaporates over time and is read by the skin shader. This is a game-physics heuristic, not a Navier-Stokes, lubrication or contact-angle-hysteresis model. Constants are tuned for appearance, and where a comment in the single-file archive says "Stokes" or "capillary" it names an inspiration, not an implemented law.

Approximate line numbers below refer to the archived single-file baseline [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html).

## 1. Continuous surface sampling

`sampleSurfaceContinuous(u, v, outPos, outNorm, outTu, outTv)` (line 2241) reads the **live** `positions` array and the live `geometry.attributes.normal` array, so droplets follow the soft-body deformation. The grid has `SEG_U = 92` rings and `SEG_V = 84` columns (a $93 \times 85$ vertex lattice, where the last column duplicates the first at the seam).

- Clamp and wrap: $u \leftarrow \operatorname{clamp}(u, 0.02, 0.98)$ keeps samples off the pole rows; $v \leftarrow ((v \bmod 1)+1) \bmod 1$.
- Cell lookup: $f_u = u\,\text{SEG\_U}$, $j_0=\lfloor f_u\rfloor$ (capped at $\text{SEG\_U}-1$), $t_u = f_u - j_0$; likewise $f_v = v\,\text{SEG\_V}$, $i_0$, $t_v$. Because column $\text{SEG\_V}$ duplicates column 0, the cell $i_0 = \text{SEG\_V}-1$ uses $i_1 = \text{SEG\_V}$ and the seam needs no modular indexing.
- Bilinear weights $w_{00}=(1-t_u)(1-t_v)$, $w_{01}=(1-t_u)t_v$, $w_{10}=t_u(1-t_v)$, $w_{11}=t_u t_v$:

$$\mathbf P(u,v) = \sum w_{ab}\,\mathbf P_{ab},\qquad \hat{\mathbf N} = \frac{\sum w_{ab}\,\mathbf N_{ab}}{\|\sum w_{ab}\,\mathbf N_{ab}\|}$$

with a fallback of $(0,0,1)$ if the blended normal is shorter than $10^{-5}$.

- Metric tangents are the exact partial derivatives of the bilinear patch:

$$\frac{\partial \mathbf P}{\partial u} = \text{SEG\_U}\,\big[(1-t_v)(\mathbf P_{10}-\mathbf P_{00}) + t_v(\mathbf P_{11}-\mathbf P_{01})\big],$$
$$\frac{\partial \mathbf P}{\partial v} = \text{SEG\_V}\,\big[(1-t_u)(\mathbf P_{01}-\mathbf P_{00}) + t_u(\mathbf P_{11}-\mathbf P_{10})\big].$$

These are the finite-difference tangents of the patch. They are continuous in position across cells but **not** C1: the tangent jumps at cell boundaries. REVIEW_v3.7 measured the seam jump at $5.7\times10^{-7}$ (position) and $1.4\times10^{-5}$ (normal), the same as an interior cell edge.

## 2. Tangent gravity and parametric acceleration

Gravity is $\vec g = (0, -g_{\text{mag}}, 0)$ with

$$g_{\text{mag}} = 1.95\cdot G\cdot s_{\text{type}},\qquad s_{\text{type}} = \{\text{sweat } 1.18,\ \text{oil } 0.78,\ \text{serum } 0.62\}$$

(`gMag`, line 2431; $G$ is the **Physics-tab** Gravity slider, floored at 0). The constant 1.95 is a tuning value in scene units, not 9.81. The tangent component is

$$\vec g_T = \vec g - (\vec g\cdot\hat{\mathbf N})\,\hat{\mathbf N},\quad \vec g\cdot\hat{\mathbf N} = -g_{\text{mag}} N_y$$

(`gDotN`, `gtX`, `gtY`, `gtZ`, lines 2465-2469). With $m$ the droplet mass, the drive above the pinning threshold (section 3) gives a 3D tangent acceleration $\mathbf a$ along $\hat g_T$, which is converted to parametric accelerations by projecting on the tangents:

$$a_u = \frac{\mathbf a\cdot \mathbf P_u}{\max(\|\mathbf P_u\|^2,\ 0.015)},\qquad a_v = \frac{\mathbf a\cdot \mathbf P_v}{\max(\|\mathbf P_v\|^2,\ 0.015)}.$$

This is the diagonal-metric approximation. It ignores the cross term $\mathbf P_u\cdot\mathbf P_v$ of the true first fundamental form, which is small only where the grid is nearly orthogonal. The $0.015$ floor avoids division by tiny tangents near the poles.

A meander term then perturbs the circumferential acceleration:

$$a_v \mathrel{+}= 0.045\,(1 - 0.5\,\eta)\,\sin(29u + 18v + \phi)\cdot\min(1, 1.4\,|a_u|),$$

where $\eta$ is viscosity and $\phi$ the droplet's random `seed`. It is a visual "weave", not a physical effect.

## 3. Capillary stick-slip

Each droplet is pinned unless its downhill drive exceeds a threshold:

$$p = \alpha\,(0.55 + 0.65\,\eta),\qquad
\mu(u,v) = 0.82 + 0.36\,\sin(42u+\phi)\cos(34v-\phi),\qquad
D = m\,\|\vec g_T\| - p\,\mu$$

(`pinBase`, `microPin`, `driveRatio`, lines 2433, 2472-2473). Here $\alpha$ is the Surface Adhesion slider (clamped to $[0.05, 0.95]$) and $\eta$ the Viscosity slider (clamped to $[0.05, 1]$). $\mu\in[0.46, 1.18]$ is a position-dependent heterogeneity so rivulets stick and release unevenly. If $D>0$ and $\|\vec g_T\|>0.001$, the droplet accelerates along $\hat g_T$ with magnitude

$$|\mathbf a| = \frac{D}{\max(0.28, m)}.$$

Heavier drops therefore have a lower effective threshold per unit mass: $|\mathbf a| \to \|\vec g_T\|$ as $m$ grows. When $D\le0$ the drive is zero and only drag acts, so the droplet decays to rest ("pins").

Honest framing: this is a static-friction analogy for contact-angle hysteresis. There is no contact-angle model, Young-Laplace pressure or surface-tension term in the solver, and the threshold uses a force-like quantity $m\|\vec g_T\|$ compared with a tuned pinning scalar.

## 4. Drag, velocity clamp and time stepping

Drag is a per-step exponential decay of the parametric velocity (line 2496):

$$\lambda = \frac{2.6 + 14.5\,\eta}{0.65 + 0.55\,m},\qquad (v_u, v_v) \leftarrow (v_u, v_v)\,e^{-\lambda\,\Delta t_s}.$$

Code comments call this "Stokes damping". It is linear in velocity, as Stokes drag is, and heavier drops decay more slowly. The constants and the mass dependence are tuned, not derived from Stokes' law for a sphere.

Velocities are clamped: $v_u \in[-0.58, 0.22]$, $v_v\in[-0.32, 0.32]$ (parametric units per second). Then, semi-implicit Euler:

$$v \leftarrow v + a\,\Delta t_s,\ \ v \leftarrow v\,e^{-\lambda\Delta t_s},\ \ \text{clamp},\ \ u \leftarrow u + v_u\Delta t_s,\ \ v_{\text{coord}} \leftarrow (v_{\text{coord}} + v_v\Delta t_s) \bmod 1.$$

The step is `SUBSTEPS = 2` with $\Delta t_s = \min(dt, 0.04)/2$. The velocity is updated before the position, which is the semi-implicit (symplectic) ordering. The tangent frame $(\hat{\mathbf N}, \mathbf P_u, \mathbf P_v)$ is resampled at the start of each substep.

The exact 3D tangent speed is $\text{speed3D} = \|\mathbf P_u v_u + \mathbf P_v v_v\|$ and is used for elongation, wake spacing and trail painting.

## 5. Mass, respawn and coalescence

- Growth: $m \leftarrow \min(2.2,\ m + (0.045 + 0.085\,\sigma)\,\Delta t_s)$ with $\sigma$ the Active Droplet Density slider.
- Film loss: when a droplet paints the wet-trail canvas, $m \leftarrow \max(0.24,\ m - 0.065\cdot\text{speed3D}\cdot\Delta t_s)$.
- Respawn: if $u<0.065$, the droplet fades out at rate 3.5 per second and respawns (`spawnDropletState(d, false)`) at $u\in[0.64,0.92]$ with mass in $[0.14,0.48]$ and fade 0; at start-up droplets are scattered ($u \in [0.18, 0.92]$, mass in $[0.28, 1.23]$).
- Coalescence (line 2547): an $O(n^2)$ loop over active, attached droplets with fade $\ge 0.35$. Two merge when $|\Delta u|<0.016$, $|\Delta v|<0.018$ (with wrap) and $\Delta u^2+\Delta v^2<0.016^2$. The larger one absorbs the smaller:

$$m_{\text{new}} = \min(2.35,\ m_{\text{big}} + 0.72\,m_{\text{small}}),\qquad
\mathbf v_{\text{new}} = \frac{m_{\text{big}}\mathbf v_{\text{big}} + m_{\text{small}}\mathbf v_{\text{small}}}{\max(0.2,\ m_{\text{new}})}.$$

Only 72 % of the small droplet's mass is kept, and the velocity is divided by $m_{\text{new}}$ rather than $m_{\text{big}}+m_{\text{small}}$. Neither mass nor momentum is conserved. The smaller droplet is respawned at the top.

## 6. Overhang detachment and free fall

An attached droplet detaches when all four conditions hold (line 2515):

$$N_y < -0.58,\quad m > 0.78,\quad G > 0.30,\quad u > 0.14.$$

On detachment, `px,py,pz` is set to $\mathbf P + 0.004\,\hat{\mathbf N}$ and the velocity to $0.55\,\mathbf v_{3D}$, with $v_y \le -0.04$. Free fall (line 2446) is

$$v_y \leftarrow v_y - 3.8\,\max(0.15, G)\,\Delta t_s,\qquad \mathbf p \leftarrow \mathbf p + \mathbf v\,\Delta t_s,$$

with no drag and no collision. The droplet respawns when $p_y<-0.82$. The 3.8 differs from the 1.95 of surface flow, a tuning inconsistency. Detached droplets do not re-wet the body or paint trails.

## 7. Meniscus orientation and shape

For each attached droplet (render loop, lines 2590-2650) the flow direction is $\hat{\mathbf d}$ = the tangent-plane projection of $\mathbf P_u v_u + \mathbf P_v v_v$. If the droplet is pinned (speed near 0), $\hat{\mathbf d}$ falls back to the tangent gravity direction $(N_yN_x,\ N_y^2-1,\ N_yN_z)$. An orthonormal basis is built as

$$\hat{\mathbf s} = \hat{\mathbf d}\times\hat{\mathbf N},\quad \hat{\mathbf d}\leftarrow\hat{\mathbf N}\times\hat{\mathbf s},\quad \text{basis }(X,Y,Z) = (\hat{\mathbf s},\hat{\mathbf d},\hat{\mathbf N}),$$

so the instanced sphere is width across flow, length along flow and thickness along the normal. Radius and anisotropic scale:

$$r = m^{0.34}\,\beta\,\operatorname{smoothstep}(0,1,\text{fade}),\qquad
\kappa = 1 + \min(1.45,\ 4.8\,\text{speed3D}),$$
$$s_x = \frac{0.94\,r}{\sqrt{\kappa}},\quad s_y = r\,\kappa,\quad s_z = r\cdot\operatorname{lerp}\big(0.56,\ 0.36,\ \operatorname{clamp}(3.5\,\text{speed3D} + 0.3\,(1-\alpha),\ 0,\ 1)\big)$$

where $\beta$ is Droplet Bead Scale. $m^{0.34}\approx m^{1/3}$ is the cube-root radius-from-volume relation. Base geometry is a sphere of radius 0.0058, and the droplet centre is offset along $\hat{\mathbf N}$ by $0.0014\,r$ so it sits on the skin. The squashed $s_z$ is the "contact-angle flattening" and $\kappa$ the "velocity elongation". Both are visual rules; a physical contact angle is not computed. As implemented, **lower** adhesion makes the drop flatter ($\alpha$ enters as $1-\alpha$), which is the opposite of the usual reading of strong wetting spreading a drop.

## 8. Rivulet trails (5 segments)

Each droplet keeps `TRAIL_SEGMENTS = 5` samples of `trailPos`, `trailNorm`, `trailDir`, `trailRad`. Whenever $\text{speed3D}>0.014$ and the accumulator `trailAccum += speed3D*dt` exceeds $0.0042\,\max(0.7,\beta)$, the history shifts by one slot and a new sample is stored at index 0. When $\text{speed3D}\le 0.012$ the stored radii decay as $e^{-4.5\,dt}$ and the wake is dropped once `trailRad[0] < 0.04`. Segment $s$ is drawn as a small ellipsoid:

$$r_s = \text{trailRad}[s]\,\Big(1 - \frac{s+0.5}{5.6}\Big),\qquad \text{scale}=(0.56,\ 1.48,\ 0.24)\,r_s,$$

offset $0.0009\,r_s$ along its stored normal. Segments with `trailRad < 0.05` are hidden. The wake is therefore a distance-sampled, fading comet tail of about 5 x 4.2 mm at default bead scale, drawn in `trailInstanced` (capacity $220\times5$).

## 9. The wet-trail canvas and evaporation

`fluidTrailCanvas` is a 256x256 2D canvas, filled black, wrapped by a `THREE.CanvasTexture` (`wrapS` repeat, `wrapT` clamp, linear filtering, no mipmaps; lines 1190-1210). Its coordinates match the mesh UVs, since the mesh sets `uv = (v, u)`: a droplet at $(u,v)$ paints at pixel $x=256\,v$, $y=256\,(1-u)$ and the default `flipY` of `CanvasTexture` restores the orientation.

**Painting** (`paintWetTrailSegment`, line 2299): on the last substep, for droplets with $\text{speed3D}>0.012$ and fade $>0.25$, a white line segment is stroked from the previous to the current $(v,u)$:

$$\text{width}_{\text{px}} = \operatorname{clamp}(1.4 + 1.9\,m^{0.34}\beta,\ 1,\ 5.2),\qquad
\text{alpha} = \min\!\big(0.85,\ 0.26 + 0.38\,\min(1, 4.5\,\text{speed3D})\big).$$

The segment is skipped if $|\Delta v|>0.5$ (a seam crossing), so one segment is lost per seam crossing. Default canvas compositing is `source-over`, so repeated strokes accumulate as $c\leftarrow c + a(255-c)$.

**Evaporation** (lines 2417-2426 in `singles/v3.7-single/index.html`; [`stepEvaporation`](../../src/fluids/wetTrailCanvas.ts) in the modular studio): every time the accumulated `trailEvapTimer` exceeds 0.05 s, stored values decay by factor $(1 - \epsilon\cdot(\text{timer}/0.05))$, where $\epsilon = 0.022$ for sweat and $0.011$ for oil and serum (ideal half-lives of about 1.6 s for sweat and 3.1 s for oil/serum). In [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html), the canvas is overpainted with black at alpha $\epsilon\cdot(\text{timer}/0.05)$. In the modular studio ([`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) + [`src/main.ts`](../../src/main.ts)), trails are maintained in an in-memory `256×256` `Uint8Array` red-channel buffer with explicit multiplicative decay (`Math.floor(current * retain)`) and synced into the 2D `<canvas>` texture via `ImageData` (`putImageData`), preventing the Chrome 159 Skia RGBA8 compositing stall at `red = 18` so trails decay cleanly all the way to `0`.

**PR #2 GPU-upload fix.** The fade used to mark the texture dirty (`fluidTrailTex.needsUpdate = true`) only on frames where a droplet painted. Trails of pinned or idle droplets therefore froze on screen even though the canvas had faded. The fade step now triggers texture upload every time it runs (line 2424 in `singles/v3.7-single/index.html`; `onUpdate()` in `wetTrailCanvas.ts`), at about 20 uploads per second of the 256x256 canvas.

**Clearing.** The Clear Wet Trails button calls `clearFluidTrailMap()` (`wetTrail.clear()`) and zeroes every `trailCount`. Selecting the dry fluid type clears the canvas in `updateFluidAppearance()`.

**Zero-density evaporation (fixed in `#19` / B1).** Early v3.7 placed evaporation after the `activeCount === 0` early return inside `updateBioFluids`. Before Phase 2 S0 (`#19`), `stepEvaporation` was moved before that early return so existing wet trails still evaporate to `0` whenever a non-dry fluid type is selected even at Active Droplet Density `0` (verified by `scripts/checks/trail-evaporation-zero-density.mjs` and [`tests/fluids/golden.test.ts`](../../tests/fluids/golden.test.ts)).

## 10. Coupling into the skin shader

The single `skinMaterial` samples the trail map once (line 1381, only when `uSkinViewMode == 0 && uFluidType > 0`): $\tau = \operatorname{clamp}(\text{texture2D}(\text{uFluidTrailMap}, \text{vSkinUv}).r, 0, 1)$. Uses in the fragment shader:

| Quantity | Effect |
| :--- | :--- |
| Albedo | `diffuseColor.rgb *= mix(1.0, 0.87, 0.72 tau)`, a darkened wet film of up to about 9 % |
| Local wet film | $W = \operatorname{clamp}(\text{uWetness} + 0.85\,\tau,\ 0,\ 1)$ |
| Roughness | `mBase = mix(uSkinRoughness, 0.10, W)` |
| Pore variance | the filtered-variance and micro-specular pore terms are scaled by $(1-0.65\,\tau)$ |
| Pore bump | amplitude scaled by $(1-0.42\,W)$ |
| Specular gain | `uSebumSpec + 0.95 W + 0.45 tau`, and $W$ is passed to the skin specular BRDF |
| Energy conservation | `uSebumSpec + 0.65 W` in the diffuse-transmission approximation |

On the JS side, `updateFluidAppearance()` (line 2335) also sets `skinMaterial.roughness = lerp(roughness, 0.11, wetness)`, `clearcoat = 0.9\,wetness` and `clearcoatRoughness = lerp(0.36, 0.05, wetness)`, so clearcoat stays 0 on dry skin as the guardrail in AGENTS.md section 6.2 requires. It also sets `uFluidType` and the droplet and wake material colours and opacities per fluid type. See [Theory-Skin-Rendering](Theory-Skin-Rendering.md) for the shading model.

**Planned Phase 3 (`v3.8`) garment moisture coupling.** Contacting cloth vertices (`d < 1.5 r_c`) will sample the `256×256` software `Uint8Array` red-channel buffer (`wetTrail.getRedChannel()`) at the hit body triangle's interpolated UV $(v_{\text{frac}}, u)$ plus global `fluid.wetness`, wicking sweat/oil into `clothWetness`, boosting skin–cloth Coulomb cling friction $\mu_f(w_c)$, darkening fabric albedo, and blending underlying linear-space skin tone ([Theory-Cloth-Simulation](Theory-Cloth-Simulation.md)).

## 11. Why some sliders only act when droplets exist (issues #6-#8)

`activeCount = floor(secretionRate * 220)` if the fluid type is not dry, otherwise 0. Viscosity, Adhesion and Bead Scale enter only the droplet solver and renderer (the terms $p$, $\lambda$, $s_z$, $r$, wake spacing and paint width above), so with `type === 'none'` or `activeCount === 0` they have no visible effect. Wetness is different: it feeds `uWetness` directly and works without droplets. Issues #6-#8 reported these sliders as dead. The fix (commit 67438c8) added `syncFluidDropletHint()` (line 2379):

$$\text{noDroplets} = (\text{type}=\text{none})\ \lor\ \lfloor 220\,\sigma\rfloor = 0$$

which shows `#fluid-droplet-hint` and sets `opacity-50` on `row-viscosity`, `row-bead` and `row-adhesion`. The rows are dimmed but not disabled. It is called from `syncAllUI()` only, never per frame. Moving Wetness or Active Droplet Density above 0.02 on a dry fluid also switches to Eccrine Sweat and shows a toast ("Switched to Eccrine Sweat so the fluid is visible").

## 12. Slider map

| Control | State field | Range / default | Term |
| :--- | :--- | :--- | :--- |
| Fluid type buttons | `fluid.type` | none / sweat / oil / serum | $s_{\text{type}}$ (1.18 / 0.78 / 0.62), evaporation $\epsilon$ (0.022 sweat, else 0.011), colours, `uFluidType`; dry gives 0 droplets and clears the canvas |
| Surface Wetness & Gloss Coat | `fluid.wetness` | 0-1 / 0 | `uWetness` in $W$; `skinMaterial` roughness and clearcoat; no droplet effect |
| Active Droplet Density | `fluid.secretionRate` $\sigma$ | 0-1 / 0 | `activeCount`; mass growth $0.045+0.085\sigma$ |
| Fluid Viscosity & Drag | `fluid.viscosity` $\eta$ | 0.05-1 / 0.28 | drag $\lambda$ and pin threshold $p$; meander amplitude |
| Droplet Bead Scale | `fluid.beadScale` $\beta$ | 0.4-2.0 / 1.0 | radius $r$, paint width, wake spacing |
| Surface Adhesion | `fluid.adhesion` $\alpha$ | 0.05-0.95 / 0.36 | pin threshold $p$; flattening of $s_z$ |
| Gravity (Physics tab) | `physics.gravity` $G$ | 0-2.5 / 1.0 | $g_{\text{mag}}$, detach gate $G>0.30$, free-fall gravity |
| Surge Rivulets (button) | - | - | for the first `activeCount` droplets: $m\mathrel{+}=0.55\text{-}1.0$ (cap 2.1), $v_u\mathrel{-}=0.045\text{-}0.10$; if dry, switches to sweat at wetness 0.48, density 0.68, viscosity 0.18 |
| Clear Wet Trails (button) | - | - | `clearFluidTrailMap()`, all `trailCount = 0` |

## Where comments or docs say more than the code does

- "Stokes viscous drag" (archived `singles/v3.7-single/index.html`): linear tuned drag, not Stokes' law. Reworded in [`src/fluids/hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts) during Phase 2 S4 (`singles/v3.7-single/index.html` kept for parity).
- "Capillary adhesion": a force threshold with noise; no surface tension or contact-angle model.
- "Momentum" in coalescence: mass and momentum are not conserved (72 % mass kept; division by merged mass).
- "Frame-rate independent": true for the motion integrator ($\Delta t_s$ scales with $dt$, capped at 0.04 s); the wake sampling and the single paint per frame are per-frame.
- "Slowly evaporating" trails: half-lives of 1.6 s to 3.1 s in the ideal case (zero-density stalling from early v3.7 was fixed before S0 in `#19`, and Chrome 159 Skia RGBA8 compositing stalls were eliminated in [`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts)).
- Adhesion flattening: lower adhesion flattens more.

## Sources

- [Sources](Sources.md). REPO_BOOTSTRAP section 3.1 supplies the shading context for the wet film coupling (NVIDIA GPU Gems 3, ch. 14, skin rendering; the multiscale NDF and Toksvig variance folding used in the roughness terms). The hydrodynamics themselves cite no external source and are project heuristics specified in REPO_BOOTSTRAP sections 2 and 5 (Phase 4).
- In-repo: [`src/fluids/surfaceSampler.ts`](../../src/fluids/surfaceSampler.ts), [`src/fluids/hydrodynamics.ts`](../../src/fluids/hydrodynamics.ts), [`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts), [`src/fluids/fluidAppearance.ts`](../../src/fluids/fluidAppearance.ts), [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html), [`docs/REVIEW_v3.7.md`](../REVIEW_v3.7.md), commit messages for PR #2 and for issues #6-#8 and #19.

## Related

- [Theory-Cloth-Simulation](Theory-Cloth-Simulation.md)
- [Theory-Skin-Rendering](Theory-Skin-Rendering.md)
- [Theory-Parametric-Anatomy](Theory-Parametric-Anatomy.md)
- [Findings-Guardrails](Findings-Guardrails.md)
