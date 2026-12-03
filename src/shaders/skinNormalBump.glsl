#include <normal_fragment_maps>
float localWetFilm = clamp(uWetness + skinTrailWet * 0.85, 0.0, 1.0);
if (uSkinViewMode == 0 && uPoreDepth > 0.001 && skinLodFade > 0.01) {
  // Symmetric central-difference analytical UV derivatives (zero pixel-quad aliasing or directional bias)
  float epsU = 0.00065 / max(0.5, uPoreScale);
  float epsV = 0.00042 / max(0.5, uPoreScale);
  float hU1 = evalSkinMicrostructure(vSkinUv + vec2(epsU, 0.0), uPoreScale).x;
  float hU0 = evalSkinMicrostructure(vSkinUv - vec2(epsU, 0.0), uPoreScale).x;
  float hV1 = evalSkinMicrostructure(vSkinUv + vec2(0.0, epsV), uPoreScale).x;
  float hV0 = evalSkinMicrostructure(vSkinUv - vec2(0.0, epsV), uPoreScale).x;
  float dHdU = (hU1 - hU0) / (2.0 * epsU);
  float dHdV = (hV1 - hV0) / (2.0 * epsV);

  vec3 dPosX = dFdx(vViewPosition);
  vec3 dPosY = dFdy(vViewPosition);
  vec2 dUvX = dFdx(vSkinUv);
  vec2 dUvY = dFdy(vSkinUv);

  if (dUvX.x > 0.5) dUvX.x -= 1.0;
  if (dUvX.x < -0.5) dUvX.x += 1.0;
  if (dUvY.x > 0.5) dUvY.x -= 1.0;
  if (dUvY.x < -0.5) dUvY.x += 1.0;

  float det = dUvX.x * dUvY.y - dUvX.y * dUvY.x;
  if (abs(det) > 0.0000001) {
    vec3 skinTanU = (dPosX * dUvY.y - dPosY * dUvX.y) / det;
    vec3 skinTanV = (-dPosX * dUvY.x + dPosY * dUvX.x) / det;
    skinTanU = skinTanU - normal * dot(normal, skinTanU);
    skinTanV = skinTanV - normal * dot(normal, skinTanV);
    float lenU = length(skinTanU);
    float lenV = length(skinTanV);
    if (lenU > 0.00001 && lenV > 0.00001) {
      skinTanU /= lenU;
      skinTanV /= lenV;
      float bumpAmp = 0.00110 * uPoreDepth * skinLodFade * (1.0 - 0.42 * localWetFilm);
      normal = normalize(normal - (skinTanU * dHdU + skinTanV * dHdV) * bumpAmp);
    }
  }
}
