// In-page regression check for Phase 3 (v3.8) NeDO cloth drape, two-way tissue reaction,
// moisture wicking, Cloth OBJ/MTL export, and volumetric Neo-Hookean soft-body solver.
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkClothDrape() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];
  if (!b.clothEngine || !b.clothMesh || !b.volumetricBody) {
    return ['Phase 3 debug hook fields (clothEngine, clothMesh, volumetricBody) are missing'];
  }

  const saved = b.captureSettings();
  try {
    const setupSettings = Object.assign({}, saved, {
      part: 'torso',
      anatomy: Object.assign({}, saved.anatomy, {
        gender: 0,
        chestVolume: 1.3,
        breastAsymmetry: 0,
        chestOffsetX: 0,
      }),
      cloth: Object.assign({}, saved.cloth, {
        garment: 'bralette',
        fabric: 'compression-lycra',
        fitScale: 0.90,
      }),
      fluid: Object.assign({}, saved.fluid, {
        type: 'sweat',
        wetness: 0.45,
        secretionRate: 0.5,
      }),
    });

    if (!b.applySettings(setupSettings)) {
      failures.push('applySettings failed to apply symmetric clothed torso setup');
      return failures;
    }

    for (let s = 0; s < 45; s++) {
      b.stepSoftBodyPhysics(1 / 60);
      b.updateBioFluids(1 / 60);
    }

    if (b.clothMesh.visible !== true) {
      failures.push('clothMesh.visible should be true when bralette is active');
    }

    const activeCloth = b.clothEngine.getCloth();
    if (!activeCloth || !(activeCloth.positions.length > 0)) {
      failures.push('clothEngine.getCloth() returned null or empty positions');
    } else {
      let badClothCoord = 0;
      for (let k = 0; k < activeCloth.positions.length; k++) {
        if (!Number.isFinite(activeCloth.positions[k])) badClothCoord++;
      }
      if (badClothCoord > 0) {
        failures.push(`cloth positions contain ${badClothCoord} non-finite coordinates`);
      }

      let maxWet = 0;
      for (let k = 0; k < activeCloth.wetness.length; k++) {
        if (activeCloth.wetness[k] > maxWet) maxWet = activeCloth.wetness[k];
      }
      if (!(maxWet > 0)) {
        failures.push(`expected cloth wetness wicking > 0 under sweat fluid, got ${maxWet}`);
      }
    }

    const backendEl = document.getElementById('hud-cloth-backend');
    if (!backendEl || backendEl.classList.contains('hidden')) {
      failures.push('#hud-cloth-backend is missing or still hidden when bralette is active');
    } else if (!/(WebGPU|CPU)/i.test(backendEl.textContent || '')) {
      failures.push(`unexpected #hud-cloth-backend text: "${backendEl.textContent}"`);
    }

    const reactionForces = b.clothEngine.getReactionForces();
    if (!reactionForces) {
      failures.push('clothEngine.getReactionForces() returned undefined while bralette active');
    } else {
      let maxReaction = 0;
      for (let k = 0; k < reactionForces.length; k++) {
        const a = Math.abs(reactionForces[k]);
        if (a > maxReaction) maxReaction = a;
      }
      if (!(maxReaction > 0)) {
        failures.push('expected non-zero two-way body reaction forces from fitted bralette');
      }
    }

    const obj = b.buildOBJ({
      deformed: true,
      normals: true,
      droplets: false,
      garment: true,
      baseName: 't',
    });
    if (!/^o BioMorph_Garment$/m.test(obj)) {
      failures.push('cloth OBJ export missing "o BioMorph_Garment"');
    }
    if (!/^usemtl BioMorph_Fabric$/m.test(obj)) {
      failures.push('cloth OBJ export missing "usemtl BioMorph_Fabric"');
    }

    const mtl = b.buildMTL({ garment: true });
    if (!/^newmtl BioMorph_Fabric$/m.test(mtl)) {
      failures.push('cloth MTL export missing "newmtl BioMorph_Fabric"');
    }

    const volumetricSettings = Object.assign({}, b.captureSettings(), {
      physics: Object.assign({}, saved.physics, { solverMode: 'nedo-volumetric' }),
    });
    if (!b.applySettings(volumetricSettings)) {
      failures.push('applySettings failed to switch solverMode to nedo-volumetric');
    } else {
      for (let s = 0; s < 20; s++) {
        b.stepSoftBodyPhysics(1 / 60);
      }
      let badBodyCoord = 0;
      for (let k = 0; k < b.positions.length; k++) {
        if (!Number.isFinite(b.positions[k])) badBodyCoord++;
      }
      if (badBodyCoord > 0) {
        failures.push(`nedo-volumetric positions contain ${badBodyCoord} non-finite coordinates`);
      }
      if (!b.volumetricBody.getTetMesh()) {
        failures.push('volumetricBody.getTetMesh() was not initialized in nedo-volumetric mode');
      }
    }
  } finally {
    b.applySettings(saved);
    b.rebuildMorphology(false);
  }

  return failures;
}
