// In-page regression check for #15: an extreme Grab must not stretch grid edges past ~3x rest length.
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkGrabEdgeStretch() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];

  const MAX_RATIO = 3.0;
  const MAX_MIRROR_ERR = 1e-5;
  const MIN_REST_M = 0.01;
  const U = b.SEG_U;
  const V = b.SEG_V;
  const saved = b.captureSettings();

  try {
    b.applySettings(Object.assign({}, saved, {
      part: 'torso',
      physics: Object.assign({}, saved.physics, { stiffness: 6, force: 2, radius: 0.55 }),
    }));
    b.rebuildMorphology(false);
    const pos = b.positions;
    const rest = b.restPos;

    // Mirror-symmetric synthetic grab, re-imposed every step like a held cursor: a small torso patch
    // pushed 0.45 m along +Z with a sharp falloff.
    const impose = () => {
      const jc = Math.round(U * 0.5);
      const ic = Math.round(V * 0.25);
      const R = 2;
      for (let j = Math.max(1, jc - R); j <= Math.min(U - 1, jc + R); j++) {
        for (let di = -R; di <= R; di++) {
          const w = Math.exp(-(di * di + (j - jc) * (j - jc)) / 0.5);
          const i = ic + di;
          const p = (j * (V + 1) + i) * 3;
          pos[p + 2] = rest[p + 2] + 0.45 * w;
        }
      }
      // Mirror the left half onto the right half exactly (x negated, y/z shared) and sync the seam column.
      for (let j = 0; j <= U; j++) {
        for (let i = 0; i <= V; i++) {
          const p = (j * (V + 1) + i) * 3;
          const q = (j * (V + 1) + (V - i)) * 3;
          if (i < V - i) {
            pos[q] = -pos[p]; pos[q + 1] = pos[p + 1]; pos[q + 2] = pos[p + 2];
          } else if (i === V - i) {
            pos[p] = 0;
          }
        }
        const a = (j * (V + 1)) * 3;
        const e = (j * (V + 1) + V) * 3;
        pos[e] = pos[a]; pos[e + 1] = pos[a + 1]; pos[e + 2] = pos[a + 2];
      }
  
    };
    for (let s = 0; s < 30; s++) { impose(); b.stepSoftBodyPhysics(1 / 60); }

    let maxRatio = 0;
    let bad = 0;
    const edge = (p, q) => {
      const r = Math.hypot(rest[q] - rest[p], rest[q + 1] - rest[p + 1], rest[q + 2] - rest[p + 2]);
      if (r < MIN_REST_M) return;
      const ratio = Math.hypot(pos[q] - pos[p], pos[q + 1] - pos[p + 1], pos[q + 2] - pos[p + 2]) / r;
      if (!Number.isFinite(ratio)) { bad++; maxRatio = Infinity; return; }
      if (ratio > maxRatio) maxRatio = ratio;
      if (ratio > MAX_RATIO) bad++;
    };
    for (let j = 0; j <= U; j++) {
      for (let i = 0; i < V; i++) {
        const p = (j * (V + 1) + i) * 3;
        edge(p, (j * (V + 1) + i + 1) * 3);
        if (j < U) edge(p, ((j + 1) * (V + 1) + i) * 3);
      }
    }
    if (!(maxRatio <= MAX_RATIO)) {
      failures.push(`extreme grab: max edge stretch ${maxRatio.toFixed(2)}x rest (limit ${MAX_RATIO}x), ${bad} edges over`);
    }

    let m = 0;
    for (let j = 0; j <= U; j++) {
      for (let i = 0; i <= V; i++) {
        const p = (j * (V + 1) + i) * 3;
        const q = (j * (V + 1) + (V - i)) * 3;
        m = Math.max(m, Math.abs(pos[p] + pos[q]), Math.abs(pos[p + 1] - pos[q + 1]), Math.abs(pos[p + 2] - pos[q + 2]));
      }
    }
    if (!(m < MAX_MIRROR_ERR)) failures.push(`extreme grab: L/R mirror error ${m} (expected < ${MAX_MIRROR_ERR})`);
  } finally {
    b.rebuildMorphology(false);
    b.applySettings(saved);
  }
  return failures;
}
