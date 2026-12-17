#include <normal_fragment_maps>
if (uClothViewMode < 0.5) {
  vec2 fwCloth = fwidth(vClothUv * max(12.0, uWeaveScale));
  float weavePx = max(fwCloth.x, fwCloth.y);
  float clothLodFade = 1.0 - smoothstep(0.32, 0.92, weavePx);
  if (clothLodFade > 0.01) {
    float epsU = 0.0025 / max(12.0, uWeaveScale) * 96.0;
    float epsV = 0.0025 / max(12.0, uWeaveScale) * 96.0;
    float hU1 = evalClothWeave(vClothUv + vec2(epsU, 0.0), uWeaveType, uWeaveScale).x;
    float hU0 = evalClothWeave(vClothUv - vec2(epsU, 0.0), uWeaveType, uWeaveScale).x;
    float hV1 = evalClothWeave(vClothUv + vec2(0.0, epsV), uWeaveType, uWeaveScale).x;
    float hV0 = evalClothWeave(vClothUv - vec2(0.0, epsV), uWeaveType, uWeaveScale).x;
    float dHdU = (hU1 - hU0) / (2.0 * epsU);
    float dHdV = (hV1 - hV0) / (2.0 * epsV);

    vec3 dPosX = dFdx(vViewPosition);
    vec3 dPosY = dFdy(vViewPosition);
    vec2 dUvX = dFdx(vClothUv);
    vec2 dUvY = dFdy(vClothUv);

    float detCloth = dUvX.x * dUvY.y - dUvX.y * dUvY.x;
    if (abs(detCloth) > 0.0000001) {
      vec3 clothTanU = (dPosX * dUvY.y - dPosY * dUvX.y) / detCloth;
      vec3 clothTanV = (-dPosX * dUvY.x + dPosY * dUvX.x) / detCloth;
      clothTanU = clothTanU - normal * dot(normal, clothTanU);
      clothTanV = clothTanV - normal * dot(normal, clothTanV);
      float lenClothU = length(clothTanU);
      float lenClothV = length(clothTanV);
      if (lenClothU > 0.00001 && lenClothV > 0.00001) {
        clothTanU /= lenClothU;
        clothTanV /= lenClothV;
        float bumpAmp = 0.00022 * clothLodFade * (1.0 - 0.35 * uMeanWetness);
        normal = normalize(normal - (clothTanU * dHdU + clothTanV * dHdV) * bumpAmp);
      }
    }
  }
}
