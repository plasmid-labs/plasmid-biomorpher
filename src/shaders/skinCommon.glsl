#include <common>
uniform float uSssStrength;
uniform float uPoreDepth;
uniform float uPoreScale;
uniform float uSebumSpec;
uniform float uSkinRoughness;
uniform float uVellusSheen;
uniform float uWetness;
uniform int uFluidType;
uniform sampler2D uFluidTrailMap;
uniform int uSkinViewMode;
uniform float uTexMix;
uniform int uHasCustomTex;
varying vec2 vSkinUv;
varying vec3 vSkinMacroNormal;

// Periodic 2D hash across toroidal X boundary (zero UV seam discontinuity)
vec2 skinHash22P(vec2 p, float periodX) {
  vec2 wp = vec2(mod(p.x, periodX), p.y);
  vec3 p3 = fract(vec3(wp.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Periodic Voronoi cellular skin microstructure (returns x: f1, y: edgeF2-F1, z: cellRand)
vec3 skinVoronoiP(vec2 x, float periodX) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md1 = 8.0;
  float md2 = 8.0;
  float cellId = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = skinHash22P(n + g, periodX);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md1) {
        md2 = md1;
        md1 = d;
        cellId = o.x * 0.65 + o.y * 0.35;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  return vec3(sqrt(md1), sqrt(md2) - sqrt(md1), cellId);
}

// Synthesizes 2-octave stratum corneum cells, sulci cutis, dermal pores & Langer lines
// Returns: x = micro height, y = pore funnel mask, z = sulcus crease mask, w = cell variation
vec4 evalSkinMicrostructure(vec2 uv, float scale) {
  float freqX1 = max(24.0, floor(66.0 * scale + 0.5));
  float freqY1 = freqX1 * 1.56;
  vec2 p1 = vec2(uv.x * freqX1, uv.y * freqY1);
  vec3 v1 = skinVoronoiP(p1, freqX1);

  float freqX2 = freqX1 * 2.0;
  float freqY2 = freqY1 * 2.0;
  vec2 p2 = vec2(uv.x * freqX2 + 11.3, uv.y * freqY2 + 7.1);
  vec3 v2 = skinVoronoiP(p2, freqX2);

  float dome1 = smoothstep(0.02, 0.34, v1.y) * (1.0 - 0.32 * v1.x);
  float sulcus1 = 1.0 - smoothstep(0.015, 0.14, v1.y);
  float sulcus2 = 1.0 - smoothstep(0.015, 0.16, v2.y);

  // Dermal pore funnel localized near Voronoi junctions & subtle Langer striations
  float poreMask = (1.0 - smoothstep(0.02, 0.24, v1.x)) * smoothstep(0.32, 0.85, v1.z);
  float langer = sin(uv.x * 6.2831853 * freqX1 * 0.35 + uv.y * freqY1 * 0.95) * 0.08;

  float microH = dome1 * 0.52 - sulcus1 * 0.28 - sulcus2 * 0.11 - poreMask * 0.62 + langer;
  float sulcusMask = clamp(sulcus1 * 0.72 + sulcus2 * 0.28, 0.0, 1.0);
  return vec4(microH, poreMask, sulcusMask, v1.z);
}

// Kelemen / Szirmay-Kalos Specular BRDF with Beckmann NDF & Schlick Fresnel (F0 = 0.028)
float ksSkinSpecularBRDF(vec3 N, vec3 V, vec3 L, float m, float wetAmt) {
  float ndl = dot(N, L);
  float ndv = dot(N, V);
  if (ndl <= 0.0 || ndv <= 0.0) return 0.0;
  vec3 H = normalize(L + V);
  float ndh = clamp(dot(N, H), 0.001, 1.0);
  float vdh = clamp(dot(V, H), 0.0, 1.0);

  float F0 = mix(0.028, 0.052, wetAmt);
  float fresnel = F0 + (1.0 - F0) * pow(max(1.0 - vdh, 0.0001), 5.0);

  float m2 = max(m * m, 0.0049);
  float nh2 = ndh * ndh;
  float tan2 = (1.0 - nh2) / max(nh2, 0.001);
  float beckmann = exp(-tan2 / m2) / (3.14159265 * m2 * nh2 * nh2);

  vec3 hUnnorm = L + V;
  float hDotH = max(dot(hUnnorm, hUnnorm), 0.14);
  return clamp((beckmann * fresnel) / hDotH, 0.0, 6.0);
}
