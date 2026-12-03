#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vUv );
  if (uSkinViewMode == 0 && uHasCustomTex == 1) {
    vec3 blendedMap = mix(vec3(1.0), sampledDiffuseColor.rgb, clamp(uTexMix, 0.0, 1.0));
    diffuseColor.rgb *= blendedMap;
  } else {
    diffuseColor *= sampledDiffuseColor;
  }
#endif
