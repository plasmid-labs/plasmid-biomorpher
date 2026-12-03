#include <beginnormal_vertex>
float skinNormLen = length(objectNormal);
vec3 safeObjNorm = skinNormLen > 0.00001 ? (objectNormal / skinNormLen) : vec3(0.0, 1.0, 0.0);
vSkinMacroNormal = normalize(normalMatrix * safeObjNorm);
vSkinUv = uv;
