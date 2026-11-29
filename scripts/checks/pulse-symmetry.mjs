// In-page regression check for #20: the Pulse impulse must be mirror-symmetric at asymmetry 0 / offset 0.
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkPulseSymmetry() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];
  if (!b.applyBiomechPulse) return ['window.__biomorph.applyBiomechPulse is missing'];

  const MAX_MIRROR_ERR = 1e-5;
  const U = b.SEG_U;
  const V = b.SEG_V;
  const saved = b.captureSettings();
  const mirrorErr = () => {
    const pos = b.positions;
    let m = 0;
    for (let j = 0; j <= U; j++) {
      for (let i = 0; i <= V; i++) {
        const p = (j * (V + 1) + i) * 3;
        const q = (j * (V + 1) + (V - i)) * 3;
        m = Math.max(m, Math.abs(pos[p] + pos[q]), Math.abs(pos[p + 1] - pos[q + 1]), Math.abs(pos[p + 2] - pos[q + 2]));
      }
    }
    return m;
  };

  try {
    b.applySettings(Object.assign({}, saved, {
      anatomy: Object.assign({}, saved.anatomy, { breastAsymmetry: 0, chestOffsetX: 0 }),
    }));
    b.rebuildMorphology(false);
    b.settleSoftTissue();
    b.applyBiomechPulse();
    for (let s = 0; s < 60; s++) {
      b.stepSoftBodyPhysics(1 / 60);
      if (s === 0 || s === 59) {
        const m = mirrorErr();
        if (!(m < MAX_MIRROR_ERR)) failures.push(`pulse step ${s + 1}: L/R mirror error ${m} (expected < ${MAX_MIRROR_ERR})`);
      }
    }
    let moved = 0;
    for (let k = 0; k < b.positions.length; k++) moved = Math.max(moved, Math.abs(b.positions[k] - b.restPos[k]));
    if (!(moved > 0.0005)) failures.push(`pulse barely moved the tissue (max ${moved} m); check is vacuous`);
  } finally {
    b.rebuildMorphology(false);
    b.applySettings(saved);
  }
  return failures;
}
