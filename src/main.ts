// Modular BioMorph 3D v3.8 studio entrypoint wiring anatomy, viscoelastic & volumetric physics, NeDO cloth, bio-fluids, shaders, and UI.
import * as THREE from 'three';
import { createMeshBuffers, SEG_U, SEG_V } from './anatomy/meshBuffers';
import { rebuildMorphology } from './anatomy/morphology';
import { updateVertexColors } from './anatomy/vertexColors';
import { createTactileAudio } from './audio/tactileAudio';
import { ClothEngine } from './cloth/clothEngine';
import { createNedoGpuSolver } from './cloth/webgpu/nedoGpuSolver';
import { attachDebugHook } from './debugHook';
import {
  createBioFluidSimulation,
  MAX_DROPLETS,
  TRAIL_SEGMENTS,
  updateBioFluids,
} from './fluids/hydrodynamics';
import { sampleSurfaceContinuous } from './fluids/surfaceSampler';
import { createWetTrailCanvas, TRAIL_TEX_SIZE, type WetTrailCanvas } from './fluids/wetTrailCanvas';
import { captureSettings, parseSettings, type StudioSettings } from './io/stateSerializer';
import { createContactReticle, createInteractionController } from './physics/interaction';
import { applyBiomechPulse, settleSoftTissue, stepSoftBodyPhysics } from './physics/softBodySolver';
import { VolumetricNedoBodySolver } from './physics/volumetricNedoBody';
import { createCameraOrbit } from './rendering/cameraOrbit';
import {
  createClothMesh,
  createClothShader,
  createPullTetherLine,
  syncClothMeshGeometry,
} from './rendering/clothShader';
import { frameAnatomy, resizeViewport } from './rendering/framing';
import { createProceduralMapStore } from './rendering/proceduralMaps';
import { createScene } from './rendering/sceneSetup';
import { createSkinShader } from './rendering/skinShader';
import { createTexturePresetController } from './rendering/texturePresets';
import {
  createStudioStore,
  resolvePhysicsSolverMode,
  STUDIO_VERSION,
} from './state/studioState';
import { bindSidebarAndToolbar } from './ui/sidebar';
import { createSnapshotsShelf } from './ui/snapshotsShelf';
import { createUISyncController } from './ui/sync';
import { createToastController } from './ui/toast';

function bootstrap(): void {
  const versionBadge = document.getElementById('app-version-badge');
  if (versionBadge) {
    versionBadge.textContent = STUDIO_VERSION;
  }

  const bootEl = document.getElementById('boot-status');
  const bootText = document.getElementById('boot-status-text');
  const viewportEl = document.getElementById('viewport-container');

  function setBoot(message: string, isError: boolean): void {
    if (bootText) {
      bootText.textContent = message;
      bootText.className = isError
        ? 'text-sm font-medium text-rose-300'
        : 'text-sm font-medium text-slate-200';
    }
    if (bootEl && isError) {
      bootEl.style.background = '#0b101b';
    }
  }

  function hideBoot(): void {
    if (bootEl && bootEl.parentNode) {
      bootEl.parentNode.removeChild(bootEl);
    }
  }

  window.addEventListener('error', (event) => {
    setBoot(
      `Mesh failed to build: ${event && event.message ? event.message : 'script error'}`,
      true,
    );
  });

  if (!viewportEl) {
    setBoot('Viewport container missing.', true);
    return;
  }

  const toast = createToastController();
  const store = createStudioStore();

  const handles = createScene({ viewportEl });
  if (!handles) {
    setBoot('WebGL could not start on this device.', true);
    return;
  }

  const orbit = createCameraOrbit(handles.camera);
  const mapStore = createProceduralMapStore();
  const tactileAudio = createTactileAudio();

  // Dynamic UV-space wet-trail film. Software red-channel buffer decays cleanly to 0 without Skia RGBA8 stall.
  const fluidTrailCanvas = document.createElement('canvas');
  fluidTrailCanvas.width = TRAIL_TEX_SIZE;
  fluidTrailCanvas.height = TRAIL_TEX_SIZE;
  const fluidTrailCtx = fluidTrailCanvas.getContext('2d');
  const imgData = fluidTrailCtx
    ? fluidTrailCtx.createImageData(TRAIL_TEX_SIZE, TRAIL_TEX_SIZE)
    : null;
  if (imgData) {
    for (let i = 3; i < imgData.data.length; i += 4) {
      imgData.data[i] = 255;
    }
  }
  const fluidTrailTex = new THREE.CanvasTexture(fluidTrailCanvas);
  fluidTrailTex.wrapS = THREE.RepeatWrapping;
  fluidTrailTex.wrapT = THREE.ClampToEdgeWrapping;
  fluidTrailTex.minFilter = THREE.LinearFilter;
  fluidTrailTex.magFilter = THREE.LinearFilter;
  fluidTrailTex.generateMipmaps = false;

  let wetTrail: WetTrailCanvas;
  function syncCanvasFromRed(): void {
    if (!fluidTrailCtx || !imgData) return;
    const red = wetTrail.getRedChannel();
    const data = imgData.data;
    for (let i = 0; i < red.length; i++) {
      const p4 = i * 4;
      const r = red[i] ?? 0;
      data[p4] = r;
      data[p4 + 1] = r;
      data[p4 + 2] = r;
    }
    fluidTrailCtx.putImageData(imgData, 0, 0);
  }
  wetTrail = createWetTrailCanvas({
    onUpdate: () => {
      syncCanvasFromRed();
      fluidTrailTex.needsUpdate = true;
    },
  });
  wetTrail.clear();

  const initialState = store.get();
  const initialMaps = mapStore.getProceduralSkinMaps(initialState.texture.preset);
  const skinRig = createSkinShader({
    initialMaps,
    trailTexture: fluidTrailTex,
    initialOptics: initialState.skinOptics,
    initialFluid: {
      type: initialState.fluid.type,
      wetness: initialState.fluid.wetness,
    },
    initialTexMix: initialState.texture.texMix,
    initialHasCustomTex: initialState.texture.hasCustomDiffuse,
    initialViewMode: initialState.viewMode,
    onFallback: () => {
      const badge = document.getElementById('hud-shader-fallback');
      if (badge) badge.classList.remove('hidden');
      toast.showToast('Multilayer skin shader failed on this GPU — using standard skin');
    },
  });

  const buffers = createMeshBuffers();
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
  const positionAttr = new THREE.BufferAttribute(buffers.positions, 3);
  const normalAttr = new THREE.BufferAttribute(buffers.normals, 3);
  const uvAttr = new THREE.BufferAttribute(buffers.uvs, 2);
  const colorAttr = new THREE.BufferAttribute(buffers.colors, 3);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('normal', normalAttr);
  geometry.setAttribute('uv', uvAttr);
  geometry.setAttribute('color', colorAttr);

  const bodyMesh = new THREE.Mesh(geometry, skinRig.material);
  bodyMesh.frustumCulled = false;
  bodyMesh.name = 'biomorph-body';
  handles.scene.add(bodyMesh);

  const contactReticle = createContactReticle();
  handles.scene.add(contactReticle);

  const clothEngine = new ClothEngine();
  const volumetricBody = new VolumetricNedoBodySolver();
  const clothRig = createClothShader({
    onFallback: () => toast.showToast('Fabric weave shader fell back to safe material'),
  });
  const clothMesh = createClothMesh(clothRig.material);
  handles.scene.add(clothMesh);
  const pullTether = createPullTetherLine();
  handles.scene.add(pullTether.line);
  let lastMeanClothWetness = 0;

  const dropletGeo = new THREE.SphereGeometry(0.0058, 14, 10);
  const dropletMat = new THREE.MeshPhysicalMaterial({
    color: 0xeef8ff,
    roughness: 0.03,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    reflectivity: 0.92,
    envMapIntensity: 1.35,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  const dropletInstanced = new THREE.InstancedMesh(dropletGeo, dropletMat, MAX_DROPLETS);
  dropletInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  dropletInstanced.frustumCulled = false;
  handles.scene.add(dropletInstanced);

  const trailGeo = new THREE.SphereGeometry(0.0046, 10, 8);
  const trailMat = new THREE.MeshPhysicalMaterial({
    color: 0xeef8ff,
    roughness: 0.04,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    reflectivity: 0.88,
    envMapIntensity: 1.25,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  const trailInstanced = new THREE.InstancedMesh(
    trailGeo,
    trailMat,
    MAX_DROPLETS * TRAIL_SEGMENTS,
  );
  trailInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trailInstanced.frustumCulled = false;
  handles.scene.add(trailInstanced);

  const fluidSim = createBioFluidSimulation({
    wetTrail,
    dropletSink: dropletInstanced,
    trailSink: trailInstanced,
  });

  function syncGarmentAndMesh(forceRebuild = false): void {
    const state = store.get();
    clothEngine.syncGarment(state.cloth, state.part, buffers, state.anatomy, forceRebuild);
    const activeCloth = clothEngine.getCloth();
    if (!activeCloth) {
      lastMeanClothWetness = 0;
    } else {
      clothRig.syncFromCloth(
        activeCloth,
        lastMeanClothWetness,
        state.viewMode,
        state.cloth.showClothHeatmap,
      );
    }
    syncClothMeshGeometry(clothMesh, activeCloth);
  }

  function resetClothDrape(): void {
    clothEngine.resetDrape(buffers);
    lastMeanClothWetness = 0;
    const state = store.get();
    const activeCloth = clothEngine.getCloth();
    if (activeCloth) {
      clothRig.syncFromCloth(activeCloth, 0, state.viewMode, state.cloth.showClothHeatmap);
    }
    syncClothMeshGeometry(clothMesh, activeCloth);
    onUpdateVertexColors();
  }

  function triggerClothAudio(intensity: number): void {
    const state = store.get();
    tactileAudio.triggerClothRustle(
      intensity,
      state.audioEnabled,
      Math.max(state.fluid.wetness, lastMeanClothWetness),
    );
  }

  function onUpdateVertexColors(): void {
    const state = store.get();
    updateVertexColors(buffers, state.texture.baseHex, state.viewMode);
    colorAttr.needsUpdate = true;
    const activeCloth = clothEngine.getCloth();
    if (activeCloth) {
      clothRig.syncFromCloth(
        activeCloth,
        lastMeanClothWetness,
        state.viewMode,
        state.cloth.showClothHeatmap,
      );
    }
  }

  function runRebuildMorphology(preserveMotion: boolean): void {
    const state = store.get();
    rebuildMorphology(
      buffers,
      state.part,
      state.anatomy,
      state.texture.baseHex,
      state.viewMode,
      preserveMotion,
    );
    positionAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    geometry.computeBoundingSphere();
    syncGarmentAndMesh(!preserveMotion);
    if (resolvePhysicsSolverMode(state.physics) === 'nedo-volumetric') {
      volumetricBody.syncAnatomy(buffers, state.part, state.anatomy, !preserveMotion);
    }
  }

  function runSettle(): void {
    const state = store.get();
    clothEngine.resetDrape(buffers);
    lastMeanClothWetness = 0;
    syncClothMeshGeometry(clothMesh, clothEngine.getCloth());
    volumetricBody.settle();
    settleSoftTissue(buffers, state.physics.gravity, state.texture.baseHex, state.viewMode);
    positionAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
  }

  function triggerAudio(intensity: number): void {
    const state = store.get();
    tactileAudio.triggerTactileAudio(intensity, {
      audioEnabled: state.audioEnabled,
      stiffness: state.physics.stiffness,
      wetness: state.fluid.wetness,
    });
  }

  function runPulse(): void {
    const state = store.get();
    applyBiomechPulse(buffers, state.physics, state.anatomy);
    triggerAudio(0.82);
    toast.showToast('Biomechanical impulse wave applied');
  }

  function stepBioFluids(dt: number): void {
    const state = store.get();
    updateBioFluids(fluidSim, buffers, dt, state.fluid, state.physics.gravity);
  }

  const interaction = createInteractionController({
    domElement: handles.renderer.domElement,
    camera: handles.camera,
    bodyMesh,
    clothMesh,
    getActiveCloth: () => clothEngine.getCloth(),
    contactReticle,
    orbit,
    getTool: () => store.get().tool,
    getPhysics: () => store.get().physics,
    onTactileAudio: triggerAudio,
    onClothAudio: triggerClothAudio,
  });

  function stepClothOnly(dt: number): void {
    const state = store.get();
    const isSymmetric = Math.abs(state.anatomy.breastAsymmetry) < 1e-6;
    const stepRes = clothEngine.step(buffers, dt, state.cloth, state.physics.gravity, {
      symmetricBody: isSymmetric,
      pull: interaction.toClothPullInput(),
      moisture: {
        wetAbsorption: state.cloth.wetAbsorption,
        ambientFluidWetness: state.fluid.wetness,
        fluidActive: state.fluid.type !== 'none',
        trailRedChannel: wetTrail.getRedChannel(),
        trailSize: TRAIL_TEX_SIZE,
      },
    });
    if (stepRes.moisture) {
      lastMeanClothWetness = stepRes.moisture.meanWetness;
    }
    const activeCloth = clothEngine.getCloth();
    if (activeCloth) {
      clothRig.syncFromCloth(
        activeCloth,
        lastMeanClothWetness,
        state.viewMode,
        state.cloth.showClothHeatmap,
      );
    }
    syncClothMeshGeometry(clothMesh, activeCloth);
    const tether = interaction.getClothTetherPoints();
    pullTether.update(tether.active && activeCloth !== null, tether.from, tether.to);
    uiSync.syncClothBackendBadge(stepRes.backend);
  }

  function runStepPhysics(dt: number): void {
    const state = store.get();
    stepClothOnly(dt);
    const clothReactionForces = clothEngine.getReactionForces();
    const peaks =
      resolvePhysicsSolverMode(state.physics) === 'nedo-volumetric'
        ? volumetricBody.step(
            buffers,
            state.part,
            dt,
            {
              physics: state.physics,
              anatomy: state.anatomy,
              viewMode: state.viewMode,
              baseHex: state.texture.baseHex,
              clothReactionForces,
              symmetricBody: Math.abs(state.anatomy.breastAsymmetry) < 1e-6,
            },
            interaction.toSolverInput(),
          )
        : stepSoftBodyPhysics(
            buffers,
            dt,
            {
              physics: state.physics,
              anatomy: state.anatomy,
              viewMode: state.viewMode,
              baseHex: state.texture.baseHex,
              clothReactionForces,
            },
            interaction.toSolverInput(),
          );
    interaction.applySolverPeaks(peaks);
    positionAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    if (state.viewMode === 'heatmap') {
      colorAttr.needsUpdate = true;
    }
  }

  const uiSync = createUISyncController({
    store,
    skinRig,
    dropletMat,
    trailMat,
    onClearTrails: () => wetTrail.clear(),
    onUpdateVertexColors,
    getClothBackend: () => clothEngine.getBackend(),
  });

  const texturePresets = createTexturePresetController({
    store,
    mapStore,
    skinRig,
    onSyncTexMix: () => uiSync.syncTexMixAvailability(),
    showToast: toast.showToast,
  });

  function captureCurrentSettings(): StudioSettings {
    return captureSettings(store.get(), orbit.toSettings());
  }

  function applyStudioSettings(raw: unknown): boolean {
    const parsed = parseSettings(raw, store.get(), orbit.toSettings());
    if (!parsed) return false;
    const next = parsed.state;
    store.set('part', next.part);
    store.set('viewMode', next.viewMode);
    store.patch('anatomy', next.anatomy);
    store.patch('physics', next.physics);
    store.patch('cloth', next.cloth);
    store.patch('fluid', next.fluid);
    store.patch('skinOptics', next.skinOptics);
    store.patch('texture', {
      preset: next.texture.preset,
      texMix: next.texture.texMix,
      baseHex: next.texture.baseHex,
    });
    texturePresets.applyTexturePreset(next.texture.preset || 'clean');
    uiSync.setViewMode(next.viewMode || 'anatomical');
    uiSync.syncSkinOpticsUI();
    uiSync.syncAllUI();
    runRebuildMorphology(false);
    if (parsed.camera) {
      orbit.applySettings(parsed.camera);
    }
    return true;
  }

  const snapshotsShelf = createSnapshotsShelf({
    store,
    buffers,
    fluidSim,
    dropletGeo,
    trailGeo,
    captureCurrentSettings,
    applySettings: applyStudioSettings,
    showToast: toast.showToast,
    getClothExportSource: () => clothEngine.getExportSource(),
  });

  bindSidebarAndToolbar({
    store,
    orbit,
    interaction,
    uiSync,
    texturePresets,
    snapshotsShelf,
    fluidSim,
    onRebuildMorphology: runRebuildMorphology,
    onSyncGarment: syncGarmentAndMesh,
    onResetCloth: resetClothDrape,
    onPulse: runPulse,
    onSettle: runSettle,
    onClearFluidTrailMap: () => wetTrail.clear(),
    onInitAudio: (enabled) => tactileAudio.initAudio(enabled),
    onTriggerAudio: triggerAudio,
    showToast: toast.showToast,
  });

  const onResize = (): void => resizeViewport(viewportEl, handles.camera, handles.renderer);
  onResize();
  frameAnatomy(viewportEl, handles.camera, orbit);
  orbit.update();

  window.addEventListener('resize', onResize);
  if (typeof ResizeObserver !== 'undefined') {
    const viewportObserver = new ResizeObserver(() => onResize());
    viewportObserver.observe(viewportEl);
  }

  texturePresets.applyTexturePreset('clean');
  uiSync.setViewMode('anatomical');
  uiSync.syncSkinOpticsUI();
  uiSync.syncAllUI();
  runRebuildMorphology(false);
  snapshotsShelf.renderShelf();

  geometry.computeBoundingSphere();
  const bodyBounds = geometry.boundingSphere;
  const meshReady = Boolean(
    bodyBounds && Number.isFinite(bodyBounds.radius) && bodyBounds.radius > 0.08,
  );
  if (!meshReady) {
    setBoot('Anatomy mesh came out empty.', true);
  } else {
    try {
      handles.renderer.compile(handles.scene, handles.camera);
      skinRig.checkPrograms(handles.renderer);
    } catch (err) {
      skinRig.restoreSafeSkin(err instanceof Error ? err.message : String(err));
    }
    hideBoot();
    toast.showToast('BioMorph 3D ready — poke the tissue');
    void createNedoGpuSolver().then((gpuSolver) => {
      if (gpuSolver) {
        clothEngine.setGpuSolver(gpuSolver);
        uiSync.syncClothBackendBadge(clothEngine.getBackend());
      }
    });
  }

  attachDebugHook({
    state: store.get(),
    geometry,
    positions: buffers.positions,
    restPos: buffers.restPos,
    SEG_U,
    SEG_V,
    rebuildMorphology: runRebuildMorphology,
    stepSoftBodyPhysics: runStepPhysics,
    applyBiomechPulse: runPulse,
    settleSoftTissue: runSettle,
    velocities: buffers.velocities,
    updateBioFluids: stepBioFluids,
    updateFluidAppearance: uiSync.updateFluidAppearance,
    sampleSurfaceContinuous: (u, v, outPos, outNorm, outTu, outTv) =>
      sampleSurfaceContinuous(buffers, u, v, outPos, outNorm, outTu, outTv),
    droplets: fluidSim.droplets,
    MAX_DROPLETS,
    fluidTrailCanvas,
    captureSettings: captureCurrentSettings,
    applySettings: applyStudioSettings,
    buildOBJ: snapshotsShelf.buildCurrentOBJ,
    buildMTL: snapshotsShelf.buildCurrentMTL,
    orbitState: orbit.state,
    renderer: handles.renderer,
    skinMaterial: skinRig.material,
    get skinShaderFallback(): boolean {
      return skinRig.isFallback();
    },
    clothEngine,
    clothMaterial: clothRig.material,
    clothMesh,
    volumetricBody,
    stepCloth: stepClothOnly,
  });

  let lastFrame = performance.now();
  let fpsStamp = lastFrame;
  let fpsFrames = 0;
  const animate = (now: number): void => {
    window.requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    runStepPhysics(dt);
    stepBioFluids(dt);
    const pressureEl = document.getElementById('hud-pressure');
    const dispEl = document.getElementById('hud-disp');
    if (pressureEl) {
      pressureEl.textContent = `${interaction.state.peakPressureKPa.toFixed(1)} kPa`;
    }
    if (dispEl) {
      dispEl.textContent = `${interaction.state.peakDispMm.toFixed(1)} mm`;
    }
    fpsFrames += 1;
    if (now - fpsStamp >= 500) {
      const fpsEl = document.getElementById('hud-fps');
      if (fpsEl) {
        fpsEl.textContent = String(Math.round((fpsFrames * 1000) / (now - fpsStamp)));
      }
      fpsFrames = 0;
      fpsStamp = now;
    }
    handles.renderer.render(handles.scene, handles.camera);
    skinRig.checkPrograms(handles.renderer);
    clothRig.checkPrograms(handles.renderer);
  };
  window.requestAnimationFrame(animate);
}

bootstrap();
