#include <lights_fragment_end>
if (uSkinViewMode == 0) {
  vec3 V_skin = normalize(vViewPosition);
  vec3 N_micro = normalize(normal);
  vec3 N_macro = normalize(gl_FrontFacing ? vSkinMacroNormal : -vSkinMacroNormal);
  vec3 N_mid = normalize(mix(N_micro, N_macro, 0.42));

  // Exact 6-Gaussian 3-Layer Multipole Diffusion Weights (GPU Gems 3 Fig. 14-13, normalized to white)
  vec3 w1 = vec3(0.233, 0.455, 0.649);
  vec3 w2 = vec3(0.100, 0.336, 0.344);
  vec3 w3 = vec3(0.118, 0.198, 0.000);
  vec3 w4 = vec3(0.113, 0.007, 0.007);
  vec3 w5 = vec3(0.358, 0.004, 0.000);
  vec3 w6 = vec3(0.078, 0.000, 0.000);

  // Multiscale NDF variance conservation (Toksvig / Zirr & Kaplanyan): fold sub-pixel pores into roughness
  float filteredVar = 0.08 * (1.0 - skinLodFade) * clamp(uPoreDepth, 0.0, 1.4) * (1.0 - 0.65 * skinTrailWet);
  float mBase = clamp(mix(uSkinRoughness, 0.10, localWetFilm), 0.07, 0.90);
  float mEff = sqrt(clamp(mBase * mBase + filteredVar, 0.008, 0.85));

  // Spatially varying epidermal lipid reflectance (pores matte, raised cell domes slightly glossier)
  float microSpecMask = clamp(1.0 + (0.24 * skinMicro.x - 0.42 * skinMicro.y) * uPoreDepth * skinLodFade * (1.0 - 0.65 * skinTrailWet), 0.55, 1.25);

  vec3 totalMultipole = vec3(0.0);
  vec3 totalSingle = vec3(0.0);
  vec3 totalBloodBand = vec3(0.0);
  vec3 totalKsSpec = vec3(0.0);
  float rimLightCatch = 0.0;

  #if NUM_DIR_LIGHTS > 0
    for (int li = 0; li < NUM_DIR_LIGHTS; li++) {
      vec3 L_dir = normalize(directionalLights[li].direction);
      vec3 L_col = directionalLights[li].color;

      float dMicro = dot(N_micro, L_dir);
      float dMid = dot(N_mid, L_dir);
      float dMacro = dot(N_macro, L_dir);

      // Energy-balanced wrapped Gaussian lobes (prevent lit-side washout while bleeding warm red into shadow terminator)
      float g1 = max(dMicro, 0.0);
      float g2 = max(dMid, 0.0);
      float g3 = pow(clamp((dMid + 0.14) / 1.14, 0.0001, 1.0), 1.16);
      float g4 = pow(clamp((dMacro + 0.28) / 1.28, 0.0001, 1.0), 1.32);
      float g5 = pow(clamp((dMacro + 0.44) / 1.44, 0.0001, 1.0), 1.52);
      float g6 = pow(clamp((dMacro + 0.60) / 1.60, 0.0001, 1.0), 1.72);

      totalMultipole += L_col * (w1 * g1 + w2 * g2 + w3 * g3 + w4 * g4 + w5 * g5 + w6 * g6);
      totalSingle += L_col * g1;

      // Hemoglobin optical-path enrichment along the shadow terminator (scales naturally with skin tone luminance)
      float termBand = smoothstep(-0.34, 0.08, dMacro) * smoothstep(0.42, -0.02, dMacro);
      totalBloodBand += L_col * termBand;

      rimLightCatch += max(dot(N_macro, L_dir) + 0.35, 0.0) * 0.35;

      float specGain = uSebumSpec + localWetFilm * 0.95 + skinTrailWet * 0.45;
      if (specGain > 0.001) {
        float ksVal = ksSkinSpecularBRDF(N_micro, V_skin, L_dir, mEff, localWetFilm) * g1 * microSpecMask;
        vec3 H_dir = normalize(L_dir + V_skin);
        float ndh = clamp(dot(N_micro, H_dir), 0.0, 1.0);
        float glint = pow(max(skinMicro.w, 0.0001), 16.0) * pow(max(ndh, 0.0001), 32.0) * skinLodFade * (0.38 * uVellusSheen) * g1;
        totalKsSpec += L_col * (ksVal * (0.95 * specGain) + glint);
      }
    }
  #endif

  float ndv = clamp(dot(N_micro, V_skin), 0.0, 1.0);
  float ndvMacro = clamp(dot(N_macro, V_skin), 0.0, 1.0);
  float rhoDtApprox = 0.032 + 0.16 * pow(max(1.0 - ndv, 0.0001), 3.4) * (1.0 - 0.45 * mEff);
  float energyConservation = clamp(1.0 - (uSebumSpec + localWetFilm * 0.65) * rhoDtApprox, 0.72, 1.0);

  // Blend non-scattered Lambert to full 6-Gaussian multipole SSS with hemoglobin terminator warmth
  float sssAmount = clamp(uSssStrength, 0.0, 1.4);
  vec3 sssBlend = mix(totalSingle, totalMultipole, min(sssAmount, 1.0));
  if (sssAmount > 1.0) {
    sssBlend = mix(sssBlend, totalMultipole * vec3(1.06, 0.98, 0.94), sssAmount - 1.0);
  }
  vec3 bloodTint = diffuseColor.rgb * vec3(1.18, 0.34, 0.16) * (0.22 * sssAmount);
  reflectedLight.directDiffuse = (diffuseColor.rgb * sssBlend + bloodTint * totalBloodBand) * energyConservation;

  // Keep ambient shadows grounded (prevent milky grey fill) and add light-gated vellus peach-fuzz sheen
  reflectedLight.indirectDiffuse *= 0.72;
  float rimGate = clamp(rimLightCatch, 0.12, 1.0);
  float sssRim = pow(max(1.0 - ndvMacro, 0.0001), 3.8) * (0.14 * sssAmount) * rimGate;
  vec3 vellusColor = mix(diffuseColor.rgb * 1.35 + vec3(0.04, 0.03, 0.025), vec3(0.95, 0.88, 0.82), 0.28);
  float vellusRim = pow(max(1.0 - ndv, 0.0001), 4.2) * (0.12 * uVellusSheen) * rimGate;
  reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.15, 0.42, 0.22) * sssRim + vellusColor * vellusRim;

  // Pure dielectric white specular (GPU Gems 3 Sec. 14.3.1) + coupled IBL sebum modulation
  vec3 specTint = (uFluidType == 3) ? vec3(1.0, 0.94, 0.84) : vec3(1.0, 0.99, 0.98);
  float specMod = clamp(uSebumSpec + localWetFilm * 0.95 + skinTrailWet * 0.45, 0.0, 2.5);
  reflectedLight.directSpecular = specTint * totalKsSpec;
  reflectedLight.indirectSpecular *= clamp(specMod * 0.70, 0.0, 1.65) * microSpecMask;
}
