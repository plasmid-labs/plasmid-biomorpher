// In-page regression check for wet-trail evaporation at droplet density 0 (issue #19).
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkTrailEvaporationZeroDensity() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];

  const canvas = b.fluidTrailCanvas;
  const ctx = canvas.getContext('2d');
  const maxRed = () => {
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let m = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > m) m = d[i];
    return m;
  };
  const step = (n) => { for (let i = 0; i < n; i++) b.updateBioFluids(1 / 60); };
  const setSecretion = (v) => {
    b.state.fluid.secretionRate = v;
    const el = document.getElementById('slider-secretion');
    if (el) { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }
  };

  const saved = b.captureSettings();
  try {
    // 1. Paint trails with Eccrine Sweat at a non-zero droplet density.
    b.state.fluid.type = 'sweat';
    setSecretion(0.6);
    b.updateFluidAppearance();
    step(120);
    const painted = maxRed();
    if (!(painted > 0)) failures.push(`no red painted into the trail canvas (max red ${painted})`);

    // 2. Droplet density 0 with the fluid type still selected: trails must keep drying.
    setSecretion(0);
    step(60 * 20);
    const residual = maxRed();
    if (residual > 0) failures.push(`wet trails did not evaporate at droplet density 0 (max red ${residual} after 20 s)`);
  } finally {
    b.applySettings(saved);
  }
  return failures;
}
