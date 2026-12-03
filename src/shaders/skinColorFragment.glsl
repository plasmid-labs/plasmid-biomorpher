#include <color_fragment>
vec4 skinMicro = vec4(0.0);
float skinLodFade = 0.0;
float skinTrailWet = 0.0;
if (uSkinViewMode == 0 && uFluidType > 0) {
  skinTrailWet = clamp(texture2D(uFluidTrailMap, vSkinUv).r, 0.0, 1.0);
  diffuseColor.rgb *= mix(1.0, 0.87, skinTrailWet * 0.72);
}
if (uSkinViewMode == 0 && uPoreDepth > 0.001) {
  float twopi = 6.28318530718;
  vec2 harmU = vec2(cos(vSkinUv.x * twopi), sin(vSkinUv.x * twopi)) / twopi;
  vec2 dTex = vec2(length(fwidth(harmU)) * 132.0, fwidth(vSkinUv.y) * 208.0) * uPoreScale;
  float footprint = max(dTex.x, dTex.y);
  skinLodFade = 1.0 - smoothstep(0.95, 3.40, footprint);

  if (skinLodFade > 0.01) {
    skinMicro = evalSkinMicrostructure(vSkinUv, uPoreScale);
    float poreAO = (skinMicro.y * 0.155 + skinMicro.z * 0.055) * uPoreDepth * skinLodFade;
    float melaninMicro = (skinMicro.w - 0.5) * 0.055 * uPoreDepth * skinLodFade;
    diffuseColor.rgb *= clamp(1.0 - poreAO + melaninMicro, 0.72, 1.10);
  }
}
