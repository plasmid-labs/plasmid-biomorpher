# Theory: Skin Rendering

This page explains how the BioMorph 3D v3.7 skin looks the way it does, implemented in [`src/rendering/skinShader.ts`](../../src/rendering/skinShader.ts), [`src/shaders/*.glsl`](../../src/shaders/skinCommon.glsl), [`src/rendering/sceneSetup.ts`](../../src/rendering/sceneSetup.ts), [`src/rendering/proceduralMaps.ts`](../../src/rendering/proceduralMaps.ts), [`src/anatomy/vertexColors.ts`](../../src/anatomy/vertexColors.ts), and [`src/fluids/fluidAppearance.ts`](../../src/fluids/fluidAppearance.ts) (archived parity baseline: [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html)). The skin is a stock `THREE.MeshPhysicalMaterial` (`skinMaterial`, `singles/v3.7-single/index.html` ~line 1229) whose fragment program is rewritten in `skinMaterial.onBeforeCompile` (`skinShader.ts`; ~line 1244). The rewrite replaces the direct diffuse and direct specular terms with: a six-lobe wrapped-Lambert approximation of the d'Eon and Luebke sum-of-Gaussians diffusion profile, a Kelemen / Szirmay-Kalos specular with a Beckmann NDF, procedural periodic Voronoi pores and sulci that perturb the normal by a symmetric central difference, a screen-footprint LOD fade that widens roughness as pores go sub-pixel, a wet-film and sebum coupling, and a vellus rim sheen. All colour maths is done in linear space. The paper's texture-space blur is **not** implemented: the diffusion profile is approximated per pixel as a weighted sum of six N.L-based lobes, and this page says where that differs from the source.

Approximate line numbers below refer to the archived single-file baseline [`singles/v3.7-single/index.html`](../../singles/v3.7-single/index.html).

## 1. Linear colour pipeline

The working rule (AGENTS.md 6.2, REPO_BOOTSTRAP section 6.2) is: lighting and albedo are linear; only the final framebuffer is sRGB-encoded.

- Renderer: `renderer.outputEncoding = THREE.sRGBEncoding`, `toneMapping = THREE.ACESFilmicToneMapping`, `toneMappingExposure = 1.02` (~lines 976-978).
- Vertex colours are written by `updateVertexColors()` (~line 2047). The dermis tone `state.texture.baseHex` (default `'#e8b28e'`) is converted with `baseColorObj.set(...).convertSRGBToLinear()` **before** it is stored in `geometry.attributes.color`. Skipping this would be decoded as linear and then gamma-encoded again on output, which washes out the skin.
- The areola colour is derived in linear space: `areolaColorObj.copy(baseColorObj).multiply(new THREE.Color(0.56, 0.34, 0.30))`, then blended per vertex with `areolaMaskArr[idx]` (produced by `evaluateAnatomy`, see [Theory-Parametric-Anatomy.md](Theory-Parametric-Anatomy.md)).
- Crease and cleft occlusion is baked into the vertex colour: `ao = pow(clamp(1.0 + shadeModArr[idx] * 1.15, 0.55, 1.08), 1.45)` multiplies all three channels.
- The stress heatmap view builds its blue-cyan-emerald-amber-crimson ramp in sRGB numbers and also calls `heatColorTmp.setRGB(r, g, b).convertSRGBToLinear()` (~line 2083).
- The procedural albedo canvas texture is tagged `albedo.encoding = THREE.sRGBEncoding` in `getProceduralSkinMaps()` (~line 1092) so the GPU decodes it to linear on sampling. The bump canvas is data and carries no encoding tag.
- In the `map_fragment` replacement (~line 1364), when a custom or preset texture is bound (`uHasCustomTex == 1`) the sample is blended as `diffuseColor.rgb *= mix(vec3(1.0), sampledDiffuseColor.rgb, clamp(uTexMix, 0.0, 1.0))`. The `diffuseColor` already holds the vertex colour, so it is multiplied once and never twice (AGENTS.md 6.1 rule 4). In other view modes the stock `diffuseColor *= sampledDiffuseColor` path is kept.

The three directional lights (`keyLight` 1.38, `fillLight` 0.42, `rimLight` 0.58) are real scene lights; the shader loops over `directionalLights[li]` inside `#include <lights_fragment_end>` and reads `.direction` and `.color`. Nothing is hardcoded in camera space.

## 2. Sum-of-Gaussians diffusion profile (GPU Gems 3, ch. 14)

### 2.1 What the paper does

d'Eon and Luebke (2007), *Advanced Techniques for Realistic Real-Time Skin Rendering*, fit the diffusion profile of a three-layer skin model (epidermis, dermis, subcutaneous tissue) as a sum of Gaussians, and render it by blurring irradiance in texture space, one blur per Gaussian, then recombining the blurred maps with per-channel weights. The weights per Gaussian are an RGB triple; the REPO_BOOTSTRAP source note calls them `w1..w6`, normalized RGB weights.

### 2.2 What this shader does

The shader holds the six RGB weights as constants (~lines 1452-1457):

| Lobe | `w` (R, G, B) | N used | Wrap and exponent in `g` |
| :--- | :--- | :--- | :--- |
| 1 | `vec3(0.233, 0.455, 0.649)` | `N_micro` | `g1 = max(dMicro, 0.0)` |
| 2 | `vec3(0.100, 0.336, 0.344)` | `N_mid` | `g2 = max(dMid, 0.0)` |
| 3 | `vec3(0.118, 0.198, 0.000)` | `N_mid` | `g3 = pow(clamp((dMid + 0.14) / 1.14, 0.0001, 1.0), 1.16)` |
| 4 | `vec3(0.113, 0.007, 0.007)` | `N_macro` | `g4 = pow(clamp((dMacro + 0.28) / 1.28, 0.0001, 1.0), 1.32)` |
| 5 | `vec3(0.358, 0.004, 0.000)` | `N_macro` | `g5 = pow(clamp((dMacro + 0.44) / 1.44, 0.0001, 1.0), 1.52)` |
| 6 | `vec3(0.078, 0.000, 0.000)` | `N_macro` | `g6 = pow(clamp((dMacro + 0.60) / 1.60, 0.0001, 1.0), 1.72)` |

Each column sums to 1.000 (R: 0.233+0.100+0.118+0.113+0.358+0.078; G: 0.455+0.336+0.198+0.007+0.004; B: 0.649+0.344+0.007), which is what the in-code comment means by "normalized to white": under a fully lit surface (all `g` = 1) the profile is energy-neutral per channel.

The normals are three nested versions of the shading normal: `N_micro` is the pore-perturbed normal, `N_macro` is the smooth interpolated mesh normal (`vSkinMacroNormal`, passed from the vertex shader after a guarded `normalize`), and `N_mid = normalize(mix(N_micro, N_macro, 0.42))`. The wide lobes use the smooth normal, so they ignore pores, which is the qualitative behaviour of a wide Gaussian blur of irradiance.

The sum is `totalMultipole += L_col * (w1*g1 + w2*g2 + w3*g3 + w4*g4 + w5*g5 + w6*g6)`, accumulated over every directional light.

### 2.3 How the RGB weighting produces the look

Blue and green weight sit almost entirely on the first three (sharp) lobes; red keeps 0.358 + 0.078 + 0.113 on the three widest. Because the wide lobes use a wrapped `N.L` that stays positive past the terminator (offsets 0.28, 0.44, 0.60), red is still non-zero where blue and green have already gone dark. That reproduces the warm red bleed into the shadow terminator that a single Lambert term cannot give. The "3 layers" of the paper are not modelled as separate layers; they are only implicit in the fitted weights.

### 2.4 What is approximated, plainly

The code does **not** implement the paper's method. Differences:

- There are no Gaussian variances or widths in the shader. The paper's per-Gaussian blur width is replaced by a hand-chosen wrap offset and exponent per lobe (the `0.14/1.14`, `1.16` ... `0.60/1.60`, `1.72` constants above). These are tuning constants, not derived from the paper.
- There is no texture-space irradiance render and no separable blur. The "blur" is a closed-form function of `N.L` only. It cannot move light across the surface, so it cannot reproduce bleeding across a thin ear or around a nostril; only the terminator softening.
- The paper multiplies albedo into the diffuse result and treats it carefully around the blur (pre- and post-scatter albedo). Here `reflectedLight.directDiffuse = (diffuseColor.rgb * sssBlend + bloodTint * totalBloodBand) * energyConservation` multiplies the full albedo once, after the lobes.
- No shadow-map translucency (light through thin regions) is implemented.
- The extra `sssAmount` control (see 2.5) and the `bloodTint` terminator band (`termBand = smoothstep(-0.34, 0.08, dMacro) * smoothstep(0.42, -0.02, dMacro)`, tint `vec3(1.18, 0.34, 0.16) * 0.22 * sssAmount`) and the macro rim `sssRim` are artistic additions, not part of the paper.
- Light units: the lobes use `directionalLights[li].color` directly and the result has no `1/pi` factor, whereas stock three.js r128 Lambert (`BRDF_Diffuse_Lambert`) multiplies by `RECIPROCAL_PI`. With the weights summing to 1, the shader's direct diffuse is therefore a factor of pi stronger than stock at the same light intensity. This looks like a deliberate tuning against the light intensities and ACES exposure rather than a derivation, but it is not documented in the code.

### 2.5 SSS strength control

`sssAmount = clamp(uSssStrength, 0.0, 1.4)`. Below 1.0, `sssBlend = mix(totalSingle, totalMultipole, sssAmount)` where `totalSingle` is plain Lambert on `N_micro`. Above 1.0 it continues towards `totalMultipole * vec3(1.06, 0.98, 0.94)`, a warm over-scatter. `bloodTint` and `sssRim` scale with `sssAmount`.

## 3. Specular: Kelemen / Szirmay-Kalos with Beckmann NDF and Schlick Fresnel

`ksSkinSpecularBRDF(N, V, L, m, wetAmt)` (~line 1342) is the analytic specular of the GPU Gems 3 skin chapter (Kelemen and Szirmay-Kalos, 2001):

$$
f_s = \frac{D_\text{Beckmann}(N\cdot H,\, m)\; F(V\cdot H)}{\lVert L+V\rVert^2}
$$

with, as coded:

$$
D = \frac{\exp\!\big(-\tan^2\!\theta_h / m^2\big)}{\pi\, m^2 \cos^4\!\theta_h},\qquad
\tan^2\theta_h = \frac{1 - (N\!\cdot\!H)^2}{\max\big((N\!\cdot\!H)^2,\,0.001\big)}
$$

$$
F = F_0 + (1 - F_0)\,\big(1 - V\!\cdot\!H\big)^5,\qquad F_0 = \operatorname{mix}(0.028,\ 0.052,\ \text{wetAmt})
$$

- The dry value F0 = 0.028 is the dielectric reflectance for skin with index of refraction 1.4 (`((1.4-1)/(1.4+1))^2 = 0.0278`), as stated in REPO_BOOTSTRAP 3.1. The wet value 0.052 is a project tuning choice, not from the sources.
- The normaliser `1/dot(L+V, L+V)` is the Kelemen half-vector term. It is written as `hDotH = max(dot(hUnnorm, hUnnorm), 0.14)` with a floor, and the result is clamped to `[0, 6]` to avoid GPU spikes. These guards are engineering, not paper.
- `m2 = max(m*m, 0.0049)` floors the roughness at m = 0.07, and `ndh` is clamped to at least 0.001 so `tan2` cannot divide by zero (AGENTS.md 6.1 rule 4). The Fresnel base `max(1.0 - vdh, 0.0001)` follows the same `pow` clamp rule.
- Difference from the paper: the paper precomputes the Beckmann distribution into a texture and evaluates one light. Here it is evaluated analytically per directional light and multiplied by `g1` (the clamped `N.L`) and a `microSpecMask`.
- The specular is dielectric white: `specTint = (uFluidType == 3) ? vec3(1.0, 0.94, 0.84) : vec3(1.0, 0.99, 0.98)` and is written to `reflectedLight.directSpecular = specTint * totalKsSpec`. Dry skin keeps `clearcoat = 0.0` (AGENTS.md 6.2).
- Strength is `specGain = uSebumSpec + localWetFilm * 0.95 + skinTrailWet * 0.45`, applied as `ksVal * (0.95 * specGain)`.
- Indirect (image-based) specular is scaled, not re-derived: `reflectedLight.indirectSpecular *= clamp(specMod * 0.70, 0.0, 1.65) * microSpecMask`.
- `energyConservation = clamp(1.0 - (uSebumSpec + localWetFilm * 0.65) * rhoDtApprox, 0.72, 1.0)` darkens the diffuse where the specular takes energy. `rhoDtApprox = 0.032 + 0.16 * pow(max(1.0 - ndv, 0.0001), 3.4) * (1.0 - 0.45 * mEff)` is a cheap heuristic with hand-picked constants, not the paper's precomputed table.

## 4. Procedural microstructure: periodic Voronoi, pores and sulci

`evalSkinMicrostructure(uv, scale)` (~line 1317) synthesises the stratum-corneum cells, skin furrows (sulci cutis), pores and faint Langer-line striations the MPFB2 reference describes, entirely in the fragment shader (no texture fetch).

- Frequencies: `freqX1 = max(24.0, floor(66.0 * scale + 0.5))` (an integer, so the pattern tiles around the cylinder), `freqY1 = freqX1 * 1.56`; the second octave doubles both (`freqX2 = freqX1 * 2.0`).
- `skinVoronoiP(x, periodX)` scans the 3 x 3 neighbourhood and returns `F1` (nearest feature distance), `F2 - F1` (a cheap proxy for distance to a cell border) and a per-cell random `cellId`. `skinHash22P` wraps the x lattice coordinate with `mod(p.x, periodX)` before hashing, so cells on either side of the UV seam hash identically.
- Shape terms (`v1`, `v2` are the two octaves):
  - `dome1 = smoothstep(0.02, 0.34, v1.y) * (1.0 - 0.32 * v1.x)`: raised cell domes.
  - `sulcus1 = 1.0 - smoothstep(0.015, 0.14, v1.y)` and `sulcus2 = 1.0 - smoothstep(0.015, 0.16, v2.y)`: furrows along cell borders.
  - `poreMask = (1.0 - smoothstep(0.02, 0.24, v1.x)) * smoothstep(0.32, 0.85, v1.z)`: a funnel at the feature point of a random subset of cells.
  - `langer = sin(uv.x * 6.2831853 * freqX1 * 0.35 + uv.y * freqY1 * 0.95) * 0.08`.
  - `microH = dome1 * 0.52 - sulcus1 * 0.28 - sulcus2 * 0.11 - poreMask * 0.62 + langer`.
- Outputs: `x = microH`, `y = poreMask`, `z = sulcusMask = clamp(sulcus1 * 0.72 + sulcus2 * 0.28, 0, 1)`, `w = v1.z` (cell variation).
- Uses: albedo occlusion `poreAO = (skinMicro.y * 0.155 + skinMicro.z * 0.055) * uPoreDepth * skinLodFade` and melanin mottling `(skinMicro.w - 0.5) * 0.055 * uPoreDepth * skinLodFade` in `color_fragment`, clamped to `[0.72, 1.10]`.

Two places where the code and its comments or the periodicity claim disagree:

- The code comment says the pore funnel sits "near Voronoi junctions", but `poreMask` keys on small `F1` (near a cell's feature point), not on small `F2 - F1` or on a triple junction. The pores therefore sit at cell centres of selected cells.
- `langer` uses `freqX1 * 0.35` as its x frequency, which is generally not an integer (for example 23.1 at scale 1.0). That term is therefore not exactly periodic across u = 0 / u = 1, unlike the Voronoi terms. Its amplitude is 0.08 against a microH range of roughly 1, so any seam step is small, but it is an exception to the "zero seam discontinuity" claim in the code comment.

## 5. Bump by symmetric central difference (and why not dFdx/dFdy)

AGENTS.md 6.1 rule 5: never derive pore normals with `dFdx(hCenter)` / `dFdy(hCenter)` of the high-frequency height. Hardware derivatives are computed per 2 x 2 pixel quad, so differentiating a Voronoi height that varies within a pixel gives one value per quad and a visible 2 x 2 mosaic, with a bias towards the quad's orientation.

The shader instead evaluates the height analytically at four offset UV positions (~lines 1405-1415):

$$
\frac{\partial h}{\partial u} \approx \frac{h(u+\epsilon_u, v) - h(u-\epsilon_u, v)}{2\,\epsilon_u},\qquad
\frac{\partial h}{\partial v} \approx \frac{h(u, v+\epsilon_v) - h(u, v-\epsilon_v)}{2\,\epsilon_v}
$$

with `epsU = 0.00065 / max(0.5, uPoreScale)` and `epsV = 0.00042 / max(0.5, uPoreScale)`. Each of the four samples is a full `evalSkinMicrostructure` call (two octaves, 18 cell tests), plus one for the albedo term, so this is the main per-pixel cost of the skin and the reason for the LOD fade below.

The gradient is projected onto an orthonormal pair of surface tangents and the normal is tilted:

```
normal = normalize(normal - (skinTanU * dHdU + skinTanV * dHdV) * bumpAmp);
bumpAmp = 0.00110 * uPoreDepth * skinLodFade * (1.0 - 0.42 * localWetFilm);
```

Honest scope note: the tangents `skinTanU`, `skinTanV` are built from `dFdx`/`dFdy` of `vViewPosition` and `vSkinUv`, then Gram-Schmidt-projected against `normal` and normalised. Those two quantities are smooth, so quad-based derivatives of them are accurate; the guardrail concerns differentiating the *high-frequency height*, which is what is avoided. Because both tangents are normalised, the slope is in UV units and is not rescaled by physical texel size; `bumpAmp` is a tuning constant. Wetness reduces the bump by up to 42 percent, which stands in for a film filling the pores.

## 6. LOD fade and roughness widening

Sub-pixel pores shimmer if sampled directly, so detail is faded out by the screen-space footprint and the lost variance is moved into roughness.

Footprint (~line 1385):

```
vec2 harmU = vec2(cos(vSkinUv.x * twopi), sin(vSkinUv.x * twopi)) / twopi;
vec2 dTex = vec2(length(fwidth(harmU)) * 132.0, fwidth(vSkinUv.y) * 208.0) * uPoreScale;
float footprint = max(dTex.x, dTex.y);
skinLodFade = 1.0 - smoothstep(0.95, 3.40, footprint);
```

`132.0` and `208.0` are texel-density constants, roughly `freqX1 * 2` and `freqY1 * 2` at scale 1.0. Detail is skipped entirely when `skinLodFade <= 0.01`, which also saves the Voronoi cost at distance.

Roughness widening (~line 1460):

$$
m_\text{eff} = \sqrt{\operatorname{clamp}\big(m_\text{base}^2 + \sigma^2_\text{filtered},\ 0.008,\ 0.85\big)},\quad
\sigma^2_\text{filtered} = 0.08\,(1 - \text{lodFade})\,\operatorname{clamp}(\text{poreDepth},0,1.4)\,(1 - 0.65\,\text{trailWet})
$$

with `mBase = clamp(mix(uSkinRoughness, 0.10, localWetFilm), 0.07, 0.90)`. This is the form $m_\text{eff} = \sqrt{m^2 + \sigma^2_\text{filtered}}$ listed in REPO_BOOTSTRAP 3.1 for the multiscale NDF / Toksvig family (Zirr and Kaplanyan; Kautz and Seidel; Toksvig).

Where the code differs from those methods: $\sigma^2_\text{filtered}$ is **not** measured from the variance of the filtered normals (Toksvig's average-normal length) nor from a normal-map mip chain. It is a constant 0.08, switched on in proportion to how much of the pore detail has faded. It is a variance-conserving heuristic with the right shape, not the published estimator.

A related mask, `microSpecMask = clamp(1.0 + (0.24 * skinMicro.x - 0.42 * skinMicro.y) * uPoreDepth * skinLodFade * (1.0 - 0.65 * skinTrailWet), 0.55, 1.25)`, makes pores matte and cell domes slightly glossier, and fades with the same LOD factor.

## 7. Seamless cylindrical UV filtering at theta = pi

The body mesh is a cylindrical (u, theta) grid whose UV seam lies on the posterior spine (`theta = pi`, columns 0 and `SEG_V`; see [Theory-Parametric-Anatomy.md](Theory-Parametric-Anatomy.md)). `uv.x` is `vFrac` (around the body) and `uv.y` is `u` (height). Three measures keep the seam invisible (AGENTS.md 6.1 rule 6):

1. **Periodic hashing**: `skinHash22P` and `skinVoronoiP` wrap x by `periodX = freqX` (integer), so the cell pattern is identical on both sides.
2. **Wrapped UV derivatives** in the tangent frame: after `dFdx(vSkinUv)` / `dFdy(vSkinUv)`, values with `x > 0.5` get `-1.0` and `x < -0.5` get `+1.0`, so a quad straddling the seam sees a small step instead of a jump of about 1.
3. **Circular-harmonic `fwidth`**: the LOD footprint uses `fwidth` of `(cos(2*pi*u), sin(2*pi*u)) / (2*pi)` rather than of `uv.x`. The harmonic pair is continuous across the wrap, so no spurious large footprint (and hence no vertical LOD strip with faded pores) appears at the seam.

The mesh normals at the seam are handled geometrically: `stitchSeamColumns` averages the normals of columns 0 and `SEG_V` after `computeVertexNormals()`.

## 8. Wet film and sebum coupling

Wetness is a state value, not a texture, plus a dynamic trail map.

- `uWetness` is `state.fluid.wetness` (slider `slider-wetness`, 0 to 1), set in `updateFluidAppearance()` (~line 2335) together with `uFluidType` (0 none, 1 sweat, 2 oil, 3 serum). The same function also drives the stock material: `skinMaterial.roughness = lerp(state.skinOptics.roughness, 0.11, wetness)`, `skinMaterial.clearcoat = wetness * 0.90`, `skinMaterial.clearcoatRoughness = lerp(0.36, 0.05, wetness)`, so image-based reflections also get glossier. Dry skin keeps `clearcoat = 0`.
- `uFluidTrailMap` is a 256 x 256 `CanvasTexture` (`fluidTrailCanvas`, `TRAIL_TEX_SIZE`) in UV space. The droplet simulation writes moving rivulet segments (alpha up to 0.85, line width 1.0 to 5.2 px) and evaporates them periodically; in the modular studio ([`src/fluids/wetTrailCanvas.ts`](../../src/fluids/wetTrailCanvas.ts) + [`src/main.ts`](../../src/main.ts)), the red channel is maintained in a `256×256` `Uint8Array` synced via `ImageData` so evaporation decays cleanly to `0` across Chromium/Skia versions; see [Theory-Bio-Fluids.md](Theory-Bio-Fluids.md). It is sampled only when `uSkinViewMode == 0 && uFluidType > 0`: `skinTrailWet = clamp(texture2D(uFluidTrailMap, vSkinUv).r, 0.0, 1.0)`.
- Albedo darkens under the film: `diffuseColor.rgb *= mix(1.0, 0.87, skinTrailWet * 0.72)`.
- `localWetFilm = clamp(uWetness + skinTrailWet * 0.85, 0.0, 1.0)` is the single wetness value used everywhere downstream.
- Effects of `localWetFilm`: roughness `mBase` moves towards 0.10; Fresnel F0 moves from 0.028 to 0.052; bump amplitude drops by up to 42 percent; `specGain` rises by `0.95 * localWetFilm` and `0.45 * skinTrailWet`; the roughness widening term is reduced by `0.65 * skinTrailWet`; the diffuse loses energy through `energyConservation`.
- `uSebumSpec` is the dry-skin oil level that sets the base `specGain`, `specMod` and `energyConservation`; wet and oily states add to it rather than replacing it.

## 9. Vellus sheen

Peach fuzz is a custom shader term and not `MeshPhysicalMaterial.sheen`, because in three.js r128 `.sheen` expects a `THREE.Color` or `null` and throws if given a number (AGENTS.md 6.1 rule 3).

- Rim: `vellusRim = pow(max(1.0 - ndv, 0.0001), 4.2) * (0.12 * uVellusSheen) * rimGate`, added to `reflectedLight.indirectDiffuse` with `vellusColor = mix(diffuseColor.rgb * 1.35 + vec3(0.04, 0.03, 0.025), vec3(0.95, 0.88, 0.82), 0.28)`.
- `rimGate = clamp(rimLightCatch, 0.12, 1.0)` where `rimLightCatch += max(dot(N_macro, L_dir) + 0.35, 0.0) * 0.35` per light, so the sheen only appears where a light actually reaches the rim.
- Glints: `pow(max(skinMicro.w, 0.0001), 16.0) * pow(max(ndh, 0.0001), 32.0) * skinLodFade * (0.38 * uVellusSheen) * g1`, added into `totalKsSpec`.
- Ambient is kept grounded: `reflectedLight.indirectDiffuse *= 0.72` before adding the rim terms.

## 10. Announced stock-material fallback

Some GPUs fail to compile the injected program. v3.7 does not fall back silently.

- `skinMaterial.customProgramCacheKey` returns `'biomorph-multilayer-skin-v3-7-fluid-film-sss'` so the custom program is cached separately.
- After `renderer.compile(scene, camera)`, `checkSkinPrograms()` (~line 4223) scans `renderer.info.programs` for `diagnostics.runnable === false`. A thrown compile error is also caught.
- `restoreSafeSkin(reason)` (~line 4210) sets `skinMaterial.onBeforeCompile = function () {}`, changes the cache key to `'biomorph-skin-safe-v1'`, raises `bumpScale` to 0.016 (the stock bump map has to carry the detail now), raises roughness to at least 0.5, sets `needsUpdate`, unhides the `STD SKIN` HUD badge (`#hud-shader-fallback`) and calls `showToast('Multilayer skin shader failed on this GPU — using standard skin')`.
- The fallback is plain `MeshPhysicalMaterial` with vertex colours and map, with dry `clearcoat = 0` preserved; wetness still drives clearcoat through `updateFluidAppearance()`. `scripts/smoke.mjs` simulates a link failure and checks the badge and toast.

## 11. Uniform reference

`skinShaderUniforms` (~line 1214). Sliders are in the Skin Optics panel unless noted; ranges come from the `<input>` attributes.

| Uniform | Driven by (default) | Effect in the shader |
| :--- | :--- | :--- |
| `uSssStrength` | `slider-sss`, `state.skinOptics.sssStrength` (0.78; 0 to 1.4) | Blend from single Lambert to the six-lobe profile; above 1.0 adds warm over-scatter; scales `bloodTint` and `sssRim`. |
| `uPoreDepth` | `slider-pore-depth`, `poreDepth` (0.55; 0 to 1.4) | Master amplitude of pore AO, mottling, bump (`bumpAmp`), `microSpecMask` and `filteredVar`. At <= 0.001 the whole microstructure is skipped. |
| `uPoreScale` | `slider-pore-scale`, `poreScale` (1.00x; 0.5 to 2.2) | Voronoi frequency (`freqX1 = max(24, floor(66*scale+0.5))`), central-difference step and LOD footprint scale. |
| `uSebumSpec` | `slider-sebum`, `sebumSpec` (0.72; 0 to 1.6) | Base specular gain, indirect specular modulation and energy loss. |
| `uSkinRoughness` | `slider-roughness`, `roughness` (0.46; 0.16 to 0.88) | `mBase` for the Beckmann lobe, before wetness and pore-variance widening. Also the stock `skinMaterial.roughness`. |
| `uVellusSheen` | `slider-vellus`, `vellusSheen` (0.40; 0 to 1.4) | Rim fuzz `vellusRim` and the micro-glint amplitude. |
| `uWetness` | `slider-wetness`, `state.fluid.wetness` (0.0; 0 to 1) | Global film in `localWetFilm`; also stock roughness and clearcoat. |
| `uFluidType` | Fluid buttons, `state.fluid.type` (0 none, 1 sweat, 2 oil, 3 serum) | Enables trail sampling when > 0; type 3 uses the warm `specTint`. |
| `uFluidTrailMap` | `fluidTrailTex` (256 x 256 canvas, red channel) | Per-texel local wetness `skinTrailWet`: albedo darkening, extra wet film, less pore widening. |
| `uSkinViewMode` | `setViewMode()`: 0 for `anatomical`, 1 otherwise | Bypasses the whole custom skin path (microstructure, SSS, specular, trail) for heatmap and wireframe views. |
| `uTexMix` | `slider-tex-mix`, `state.texture.texMix` (0.85; 0 to 1) | Blend of an external or preset albedo into `diffuseColor`; the slider is disabled until a skin map is active. |
| `uHasCustomTex` | `applyTexturePreset()` and the texture upload handlers | 1 selects the `uTexMix` blend path; 0 uses the stock `diffuseColor *= sampled` path. |

## 12. Planned Phase 3 (`v3.8`) separate fabric material & wet translucency

Phase 3 keeps the single `skinMaterial` and its seven GLSL injection hooks completely untouched (`AGENTS.md` §6.4). Cloth rendering adds a separate linear-space `clothMaterial` (`clothShader.ts`) using analytical weave/knit `(dHdu, dHdv)` derivatives, qualitative Oren-Nayar diffuse + custom GLSL Charlie microfiber sheen, and wet-fabric translucency driven by Bio-Fluid `wetTrail` absorption that blends linear-space dermis and `areolaColor` tones beneath soaked fabric ([Theory-Cloth-Simulation.md](Theory-Cloth-Simulation.md)).

## Sources

See [Sources](Sources.md) for the full list. Entries used here:

- NVIDIA GPU Gems 3, Chapter 14: Eugene d'Eon and David Luebke (2007), *Advanced Techniques for Realistic Real-Time Skin Rendering* (six-Gaussian profile weights; strict linear-space pipeline).
- Kelemen / Szirmay-Kalos (2001) analytic specular, as summarised in the same GPU Gems 3 entry (Beckmann NDF, Schlick Fresnel, F0 = 0.028, eta = 1.4).
- Multiscale microfacet NDF and bump filtering: Tobias Zirr and Anton Kaplanyan; Jan Kautz and Hans-Peter Seidel; Toksvig variance conservation.
- MPFB2 (MakeHuman Plugin for Blender 2): reference for dermal mottling, sulci cutis and capillary undertone.
- CRYENGINE 5 Shader and PBS Documentation: `HumanSkin` architecture and PBS calibration reference.

Project rules: [AGENTS.md](../../AGENTS.md) section 6 and `docs/REPO_BOOTSTRAP.md` section 6.

## Related

- [Theory-Cloth-Simulation.md](Theory-Cloth-Simulation.md)
- [Theory-Soft-Body-Physics.md](Theory-Soft-Body-Physics.md)
- [Theory-Bio-Fluids.md](Theory-Bio-Fluids.md)
- [Theory-Parametric-Anatomy.md](Theory-Parametric-Anatomy.md)
- [Findings-Guardrails.md](Findings-Guardrails.md)
