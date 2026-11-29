// In-page regression check for #21: Settle must place vertices at the solver's gravity-shifted anchor,
// so a few idle steps afterwards move nothing (< 0.01 mm) at any gravity.
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkSettleAnchor() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];
  if (!b.settleSoftTissue) return ['window.__biomorph.settleSoftTissue is missing'];

  const MAX_MOTION_M = 0.00001; // 0.01 mm
  const saved = b.captureSettings();
  try {
    for (const gravity of [0, 1, 2.5]) {
      b.applySettings(Object.assign({}, saved, { physics: Object.assign({}, saved.physics, { gravity }) }));
      b.rebuildMorphology(false);
      b.settleSoftTissue();
      const start = Float32Array.from(b.positions);
      for (let s = 0; s < 30; s++) b.stepSoftBodyPhysics(1 / 60);
      let maxMove = 0;
      for (let k = 0; k < start.length; k++) maxMove = Math.max(maxMove, Math.abs(b.positions[k] - start[k]));
      if (!(maxMove < MAX_MOTION_M)) {
        failures.push(`gravity ${gravity}: max vertex motion after Settle + 30 idle steps ${(maxMove * 1000).toFixed(4)} mm (limit 0.01 mm)`);
      }
    }
  } finally {
    b.rebuildMorphology(false);
    b.applySettings(saved);
  }
  return failures;
}
