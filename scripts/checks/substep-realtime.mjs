// In-page regression check for #22: simulated time must track wall time at low frame rates.
// The same mirror-symmetric displacement patch is relaxed for 1 s of simulated time at 60 fps
// (60 steps) and at 25 fps (25 steps); the displacement fields must agree. Compared at 0.4 s and 1 s.
// Tolerance 2 mm on a 25 mm patch: the integrator is first-order in dt, so 1/60 s vs 2 x 0.02 s differ
// a little even when both run in real time, while a solver that loses ~40% of wall time at 25 fps
// misses by far more.
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkSubstepRealtime() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];
  if (!b.settleSoftTissue || !b.velocities) return ['window.__biomorph.settleSoftTissue / velocities are missing'];

  const TOL_M = 0.002;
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
    const pos = b.positions;
    const vel = b.velocities;

    // Symmetric patch: up to +25 mm along z on a small torso patch, mirrored onto the other side exactly.
    const jc = Math.round(U * 0.5);
    const ic = Math.round(V * 0.25);
    for (let j = jc - 3; j <= jc + 3; j++) {
      for (let di = -3; di <= 3; di++) {
        const w = Math.exp(-(di * di + (j - jc) * (j - jc)) / 4);
        const p = (j * (V + 1) + (ic + di)) * 3;
        const q = (j * (V + 1) + (V - (ic + di))) * 3;
        pos[p + 2] += 0.025 * w;
        pos[q + 2] = pos[p + 2];
      }
    }
    const start = Float32Array.from(pos);

    const run = (steps, dt, snapAt) => {
      pos.set(start);
      vel.fill(0);
      const snaps = [];
      for (let s = 1; s <= steps; s++) {
        b.stepSoftBodyPhysics(dt);
        if (snapAt.includes(s)) snaps.push(Float32Array.from(pos));
      }
      return { snaps, mirror: mirrorErr() };
    };
    const a = run(60, 1 / 60, [24, 60]); // 0.4 s and 1.0 s
    const c = run(25, 1 / 25, [10, 25]); // 0.4 s and 1.0 s
    const names = ['0.4 s', '1.0 s'];
    for (let k = 0; k < 2; k++) {
      let maxDiff = 0;
      for (let n = 0; n < start.length; n++) maxDiff = Math.max(maxDiff, Math.abs(a.snaps[k][n] - c.snaps[k][n]));
      if (!(maxDiff < TOL_M)) failures.push(`at ${names[k]}: 60 fps vs 25 fps displacement differs by ${(maxDiff * 1000).toFixed(2)} mm (limit ${TOL_M * 1000} mm)`);
    }
    if (!(a.mirror < MAX_MIRROR_ERR)) failures.push(`60 fps run: L/R mirror error ${a.mirror}`);
    if (!(c.mirror < MAX_MIRROR_ERR)) failures.push(`25 fps run: L/R mirror error ${c.mirror}`);
  } finally {
    b.rebuildMorphology(false);
    b.applySettings(saved);
  }
  return failures;
}
