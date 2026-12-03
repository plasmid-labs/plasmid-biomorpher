import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  SAFE_SKIN_CACHE_KEY,
  SKIN_SHADER_CACHE_KEY,
  createSkinShader,
} from '../../src/rendering/skinShader';
import { createProceduralMapStore } from '../../src/rendering/proceduralMaps';

function createDummyTextures() {
  return {
    albedo: new THREE.Texture(),
    bump: new THREE.Texture(),
    trail: new THREE.Texture(),
  };
}

describe('proceduralMaps Node safety', () => {
  it('can import and instantiate proceduralMapStore without touching document until queried', () => {
    const store = createProceduralMapStore();
    expect(typeof store.getProceduralSkinMaps).toBe('function');
  });
});

describe('createSkinShader', () => {
  it('initializes skinMaterial with dry clearcoat === 0, vertexColors, bumpScale 0.0018, and derivatives extension', () => {
    const { albedo, bump, trail } = createDummyTextures();
    const rig = createSkinShader({
      initialMaps: { albedo, bump },
      trailTexture: trail,
    });

    expect(rig.material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(rig.material.clearcoat).toBe(0);
    expect(rig.material.vertexColors).toBe(true);
    expect(rig.material.bumpScale).toBe(0.0018);
    expect(rig.material.roughness).toBe(0.46);
    expect(rig.material.metalness).toBe(0);
    expect(rig.material.map).toBe(albedo);
    expect(rig.material.bumpMap).toBe(bump);
    expect(rig.material.customProgramCacheKey()).toBe(SKIN_SHADER_CACHE_KEY);
    expect((rig.material as THREE.MeshPhysicalMaterial & { extensions?: { derivatives?: boolean } }).extensions).toEqual({
      derivatives: true,
    });
    expect(rig.isFallback()).toBe(false);
  });

  it('injects all 7 GLSL chunks and attaches uniforms in onBeforeCompile', () => {
    const { albedo, bump, trail } = createDummyTextures();
    const rig = createSkinShader({
      initialMaps: { albedo, bump },
      trailTexture: trail,
    });

    const mockShader: THREE.Shader = {
      uniforms: { existingUniform: { value: 1 } },
      vertexShader: [
        'void main() {',
        '  #include <common>',
        '  #include <beginnormal_vertex>',
        '}',
      ].join('\n'),
      fragmentShader: [
        'void main() {',
        '  #include <common>',
        '  #include <map_fragment>',
        '  #include <color_fragment>',
        '  #include <normal_fragment_maps>',
        '  #include <lights_fragment_end>',
        '}',
      ].join('\n'),
    };

    const mockRenderer = {} as unknown as THREE.WebGLRenderer;
    rig.material.onBeforeCompile(mockShader, mockRenderer);

    // Uniform attachment
    expect(mockShader.uniforms.existingUniform).toEqual({ value: 1 });
    for (const key of Object.keys(rig.uniforms)) {
      expect(mockShader.uniforms[key]).toBe(rig.uniforms[key as keyof typeof rig.uniforms]);
    }

    // Vertex injections (2)
    expect(mockShader.vertexShader).toContain('#include <common>');
    expect(mockShader.vertexShader).toContain('varying vec3 vSkinMacroNormal;');
    expect(mockShader.vertexShader).toContain('#include <beginnormal_vertex>');
    expect(mockShader.vertexShader).toContain('vSkinUv = uv;');

    // Fragment injections (5)
    expect(mockShader.fragmentShader).toContain('float ksSkinSpecularBRDF');
    expect(mockShader.fragmentShader).not.toContain('#include <map_fragment>');
    expect(mockShader.fragmentShader).toContain('if (uSkinViewMode == 0 && uHasCustomTex == 1)');
    expect(mockShader.fragmentShader).toContain('#include <color_fragment>');
    expect(mockShader.fragmentShader).toContain('skinLodFade');
    expect(mockShader.fragmentShader).toContain('#include <normal_fragment_maps>');
    expect(mockShader.fragmentShader).toContain('localWetFilm');
    expect(mockShader.fragmentShader).toContain('#include <lights_fragment_end>');
    expect(mockShader.fragmentShader).toContain('totalMultipole');
  });

  it('applyFluidAppearance updates uniforms, roughness, clearcoat, and optional trailTexture across fluid types', () => {
    const { albedo, bump, trail } = createDummyTextures();
    const newTrail = new THREE.Texture();
    const rig = createSkinShader({
      initialMaps: { albedo, bump },
      trailTexture: trail,
    });

    const cases = [
      { fluidType: 'none' as const, idx: 0, wetness: 0.0, baseRoughness: 0.46 },
      { fluidType: 'sweat' as const, idx: 1, wetness: 0.44, baseRoughness: 0.46 },
      { fluidType: 'oil' as const, idx: 2, wetness: 0.66, baseRoughness: 0.46 },
      { fluidType: 'serum' as const, idx: 3, wetness: 0.82, baseRoughness: 0.46, trailTexture: newTrail },
    ];

    for (const c of cases) {
      rig.applyFluidAppearance(c);
      expect(rig.uniforms.uFluidType.value).toBe(c.idx);
      expect(rig.uniforms.uWetness.value).toBe(c.wetness);
      expect(rig.material.roughness).toBeCloseTo(c.baseRoughness + (0.11 - c.baseRoughness) * c.wetness, 12);
      expect(rig.material.clearcoat).toBeCloseTo(c.wetness * 0.90, 12);
      expect(rig.material.clearcoatRoughness).toBeCloseTo(0.36 + (0.05 - 0.36) * c.wetness, 12);
    }

    expect(rig.uniforms.uFluidTrailMap.value).toBe(newTrail);

    rig.applyFluidAppearance({ fluidType: 'none', wetness: 0, baseRoughness: 0.46 });
    expect(rig.material.clearcoat).toBe(0);
  });

  it('syncOptics, applyTextureMaps, and setViewMode update material and uniforms accurately', () => {
    const { albedo, bump, trail } = createDummyTextures();
    const customAlbedo = new THREE.Texture();
    const customBump = new THREE.Texture();
    const rig = createSkinShader({
      initialMaps: { albedo, bump },
      trailTexture: trail,
    });

    rig.syncOptics(
      { sssStrength: 1.1, poreDepth: 0.8, poreScale: 1.5, sebumSpec: 0.9, roughness: 0.35, vellusSheen: 0.6 },
      0.45,
    );
    expect(rig.uniforms.uSssStrength.value).toBe(1.1);
    expect(rig.uniforms.uPoreDepth.value).toBe(0.8);
    expect(rig.uniforms.uPoreScale.value).toBe(1.5);
    expect(rig.uniforms.uSebumSpec.value).toBe(0.9);
    expect(rig.uniforms.uSkinRoughness.value).toBe(0.35);
    expect(rig.uniforms.uVellusSheen.value).toBe(0.6);
    expect(rig.uniforms.uTexMix.value).toBe(0.45);

    rig.applyTextureMaps({ albedo: customAlbedo, bump: customBump }, 0.0028, true);
    expect(rig.material.map).toBe(customAlbedo);
    expect(rig.material.bumpMap).toBe(customBump);
    expect(rig.material.bumpScale).toBe(0.0028);
    expect(rig.uniforms.uHasCustomTex.value).toBe(1);

    rig.setViewMode('wireframe');
    expect(rig.material.wireframe).toBe(true);
    expect(rig.uniforms.uSkinViewMode.value).toBe(1);

    rig.setViewMode('heatmap');
    expect(rig.material.wireframe).toBe(false);
    expect(rig.uniforms.uSkinViewMode.value).toBe(1);

    rig.setViewMode('anatomical');
    expect(rig.material.wireframe).toBe(false);
    expect(rig.uniforms.uSkinViewMode.value).toBe(0);
  });

  it('checkPrograms detects non-runnable program and restoreSafeSkin announces fallback once', () => {
    const { albedo, bump, trail } = createDummyTextures();
    const onFallback = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const rig = createSkinShader({
        initialMaps: { albedo, bump },
        trailTexture: trail,
        onFallback,
      });

      const okRenderer = {
        info: {
          programs: [{ diagnostics: { runnable: true } }],
        },
      } as unknown as THREE.WebGLRenderer;

      expect(rig.checkPrograms(okRenderer)).toBe(false);
      expect(onFallback).not.toHaveBeenCalled();

      const failingRenderer = {
        info: {
          programs: [
            { diagnostics: { runnable: true } },
            { diagnostics: { runnable: false, fragmentShader: { log: 'mock fail' } } },
          ],
        },
      } as unknown as THREE.WebGLRenderer;

      expect(rig.checkPrograms(failingRenderer)).toBe(true);
      expect(rig.isFallback()).toBe(true);
      expect(rig.material.customProgramCacheKey()).toBe(SAFE_SKIN_CACHE_KEY);
      expect(rig.material.bumpScale).toBe(0.016);
      expect(rig.material.roughness).toBe(0.5);
      expect(rig.material.clearcoat).toBe(0);

      // Verify onBeforeCompile is cleared to a no-op
      const untouchedShader: THREE.Shader = {
        uniforms: {},
        vertexShader: '#include <common>',
        fragmentShader: '#include <lights_fragment_end>',
      };
      rig.material.onBeforeCompile(untouchedShader, failingRenderer);
      expect(untouchedShader.vertexShader).toBe('#include <common>');
      expect(untouchedShader.fragmentShader).toBe('#include <lights_fragment_end>');

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'BioMorph: multilayer skin shader unavailable, using standard skin.',
        'mock fail',
      );
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(onFallback).toHaveBeenCalledWith('mock fail');

      // Subsequent calls remain idempotent
      rig.restoreSafeSkin('second reason');
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
