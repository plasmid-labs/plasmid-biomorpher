// In-page regression check for the neck-muscle and age terms in evaluateAnatomy (head, arm, leg, glutes).
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkAgeMuscleCoverage() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];

  const MIN_MOVE_MM = 2;
  const MAX_MIRROR_ERR = 1e-5;
  const saved = b.captureSettings();

  // Apply a part + anatomy override, rebuild, and return a copy of the rest-pose positions.
  const restFor = (part, anatomy) => {
    b.applySettings({ part, anatomy: Object.assign({}, saved.anatomy, anatomy) });
    return Float32Array.from(b.restPos);
  };
  // Largest per-vertex rest-pose displacement, in millimetres (restPos is in metres).
  const maxMoveMm = (a, c) => {
    let m = 0;
    for (let k = 0; k < a.length; k += 3) {
      const d = Math.hypot(a[k] - c[k], a[k + 1] - c[k + 1], a[k + 2] - c[k + 2]);
      if (!Number.isFinite(d)) return Infinity;
      if (d > m) m = d;
    }
    return m * 1000;
  };
  // L/R mirror error: vertex i and SEG_V - i must sit at (-x, y, z) of each other.
  const mirrorError = (arr) => {
    const V = b.SEG_V;
    let m = 0;
    for (let j = 0; j <= b.SEG_U; j++) {
      for (let i = 0; i <= V; i++) {
        const p = (j * (V + 1) + i) * 3;
        const q = (j * (V + 1) + (V - i)) * 3;
        m = Math.max(m, Math.abs(arr[p] + arr[q]), Math.abs(arr[p + 1] - arr[q + 1]), Math.abs(arr[p + 2] - arr[q + 2]));
      }
    }
    return Number.isFinite(m) ? m : Infinity;
  };

  try {
    // Head neck muscle: muscle 0 vs 1 at the default age.
    const headM0 = restFor('head', { muscle: 0, age: 26 });
    const headM1 = restFor('head', { muscle: 1, age: 26 });
    const headMuscleMove = maxMoveMm(headM0, headM1);
    if (!(headMuscleMove > MIN_MOVE_MM)) {
      failures.push(`head muscle 0 vs 1 moves restPos by ${headMuscleMove.toFixed(2)} mm (expected > ${MIN_MOVE_MM} mm)`);
    }

    // Age 18 vs 75 must visibly move each age-affected part.
    for (const part of ['arm', 'leg', 'head', 'glutes']) {
      const young = restFor(part, { age: 18, muscle: 0.42 });
      const old = restFor(part, { age: 75, muscle: 0.42 });
      const move = maxMoveMm(young, old);
      if (!(move > MIN_MOVE_MM)) {
        failures.push(`${part} age 18 vs 75 moves restPos by ${move.toFixed(2)} mm (expected > ${MIN_MOVE_MM} mm)`);
      }
    }

    // Mirror symmetry at the most extreme settings for every part.
    for (const part of ['torso', 'arm', 'leg', 'head', 'glutes']) {
      const arr = restFor(part, { age: 75, muscle: 1 });
      const err = mirrorError(arr);
      if (!(err < MAX_MIRROR_ERR)) {
        failures.push(`${part} L/R mirror error at age 75 / muscle 1 is ${err} (expected < ${MAX_MIRROR_ERR})`);
      }
    }
  } finally {
    b.applySettings(saved);
  }
  return failures;
}
