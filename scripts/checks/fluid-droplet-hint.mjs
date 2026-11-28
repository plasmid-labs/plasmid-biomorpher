// In-page regression check for the Bio-Fluids droplet hint (issues #6, #7, #8).
// Passed to Playwright page.evaluate(), so it must be self-contained: no imports,
// no closures over module variables. Requires the page to be opened with ?debug.
// Returns an array of failure strings; an empty array means pass.
export default async function checkFluidDropletHint() {
  const failures = [];
  const b = window.__biomorph;
  if (!b) return ['window.__biomorph is missing (open the page with ?debug)'];

  const hint = document.getElementById('fluid-droplet-hint');
  if (!hint) return ['#fluid-droplet-hint is missing from the page'];
  const hintVisible = () => getComputedStyle(hint).display !== 'none';
  const setRange = (id, value) => {
    const el = document.getElementById(id);
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const fluidButton = (type) => document.querySelector(`.fluid-btn[data-fluid="${type}"]`);

  // 1. Dry / Clean (set explicitly: other checks may have run first), so the hint must be visible.
  const saved = b.captureSettings();
  fluidButton('none').click();
  if (b.state.fluid.type !== 'none') failures.push(`clicking Dry / Clean left type '${b.state.fluid.type}'`);
  if (!hintVisible()) failures.push('hint should be visible in Dry / Clean');

  // 2. Eccrine Sweat with density > 0 produces droplets, so the hint must be hidden.
  setRange('slider-secretion', 0.5);
  fluidButton('sweat').click();
  if (b.state.fluid.type !== 'sweat') failures.push(`clicking Eccrine Sweat left type '${b.state.fluid.type}'`);
  if (b.state.fluid.secretionRate <= 0) failures.push('secretion should be > 0 after the Eccrine Sweat preset');
  if (hintVisible()) failures.push('hint should be hidden with Eccrine Sweat and droplet density > 0');

  // 3. Density 0 means no droplets again, so the hint must reappear.
  setRange('slider-secretion', 0);
  if (!hintVisible()) failures.push('hint should be visible again when Active Droplet Density is 0');

  b.applySettings(saved);
  return failures;
}
