#include <lights_fragment_end>
if (uClothViewMode < 0.5 && uCharlieSheen > 0.001) {
  vec3 clothV = normalize(vViewPosition);
  vec3 clothN = normalize(normal);
  float sheenRough = clamp(mix(uClothRoughness, 0.24, uMeanWetness), 0.14, 0.96);
  float invSheenR = 1.0 / max(0.08, sheenRough * sheenRough);

  #if NUM_DIR_LIGHTS > 0
    for (int li = 0; li < NUM_DIR_LIGHTS; li++) {
      vec3 clothL = normalize(directionalLights[li].direction);
      vec3 clothLCol = directionalLights[li].color;
      vec3 clothH = normalize(clothL + clothV);
      float clothNdh = clamp(dot(clothN, clothH), 0.0, 0.9999);
      float sinThetaSq = max(0.0001, 1.0 - clothNdh * clothNdh);
      float sinTheta = sqrt(sinThetaSq);

      // Estevez & Kulla Charlie microfiber sheen NDF + soft wrapped back-scattering translucency
      float charlieD = ((2.0 + invSheenR) * pow(sinTheta, invSheenR)) / 6.2831853;
      float ndl = max(dot(clothN, clothL), 0.0);
      float ndv = max(dot(clothN, clothV), 0.05);
      float grazing = pow(clamp(1.0 - ndv, 0.0001, 1.0), 2.2);
      float sheenContrib = charlieD * grazing * uCharlieSheen * (0.35 + 0.65 * ndl) * 0.22;
      reflectedLight.directSpecular += clothLCol * min(sheenContrib, 0.65);

      float wrapBack = max(0.0, 0.35 - dot(clothN, clothL)) * uWetTranslucency * (0.18 + 0.52 * uMeanWetness);
      reflectedLight.directDiffuse += diffuseColor.rgb * clothLCol * wrapBack * 0.45;
    }
  #endif
}
