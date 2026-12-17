#include <color_fragment>
vec2 clothMicro = evalClothWeave(vClothUv, uWeaveType, uWeaveScale);
if (uClothViewMode < 0.5) {
  float yarnShade = mix(0.88, 1.05, clothMicro.y);
  diffuseColor.rgb *= yarnShade;
}
