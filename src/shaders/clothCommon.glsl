#include <common>
varying vec2 vClothUv;

uniform float uWeaveScale;
uniform float uWeaveType;
uniform float uCharlieSheen;
uniform float uWetTranslucency;
uniform float uMeanWetness;
uniform float uClothRoughness;
uniform float uClothViewMode;

// Procedural analytical plain-weave / jersey-knit yarn relief height (no r1/r2 identifiers or scientific floats)
vec2 evalClothWeave(vec2 uvCoord, float weaveType, float scaleVal) {
  float twoPi = 6.2831853;
  vec2 p = uvCoord * max(12.0, scaleVal);
  if (weaveType < 0.5) {
    // Plain basket warp/weft interlock
    float cellParity = floor(p.x) + floor(p.y);
    float parityFlip = mod(cellParity, 2.0) * 2.0 - 1.0;
    vec2 f = fract(p) - 0.5;
    float warpThread = cos(clamp(f.x * twoPi, -3.14159, 3.14159));
    float weftThread = cos(clamp(f.y * twoPi, -3.14159, 3.14159));
    float archPhase = sin((p.x + p.y) * 3.14159) * parityFlip * 0.22;
    float heightVal = clamp(0.5 * (warpThread + weftThread) + archPhase, -1.0, 1.0);
    float gapCrevice = smoothstep(-0.35, 0.35, heightVal);
    return vec2(heightVal, gapCrevice);
  }
  // Ribbed jersey knit V-loops
  float loopX = sin(p.x * twoPi + 0.45 * sin(p.y * twoPi * 0.5));
  float loopY = cos(p.y * twoPi * 0.75 + abs(fract(p.x) - 0.5) * 3.14159);
  float knitHeight = clamp(0.58 * loopX + 0.42 * loopY, -1.0, 1.0);
  float knitMask = smoothstep(-0.4, 0.4, knitHeight);
  return vec2(knitHeight, knitMask);
}
