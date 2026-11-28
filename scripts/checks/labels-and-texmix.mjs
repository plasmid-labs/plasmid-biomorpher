// Runs inside the page via page.evaluate (same pattern as scripts/smoke.mjs).
// Self-contained: no imports, no closures over module variables.
// Returns an array of failure strings; an empty array means pass.
export default async function checkLabelsAndTexMix() {
  const fails = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 50));

  if (!window.__biomorph) {
    return ['window.__biomorph missing (run with ?debug)'];
  }

  // Stiffness label is a unitless spring gain, not a pressure modulus.
  const stiffLabel = document.getElementById('val-stiffness');
  if (!stiffLabel) {
    fails.push('#val-stiffness not found');
  } else if (/kPa/i.test(stiffLabel.textContent)) {
    fails.push(`stiffness label still claims kPa: "${stiffLabel.textContent}"`);
  }

  // Open the Textures tab so the slider and preset buttons are the real UI.
  const texTab = document.querySelector('.tab-btn[data-tab="textures"]');
  const texMix = document.getElementById('slider-tex-mix');
  const texHint = document.getElementById('hint-tex-mix');
  const cleanBtn = document.querySelector('.tex-preset-btn[data-tex-preset="clean"]');
  const mpfbBtn = document.querySelector('.tex-preset-btn[data-tex-preset="mpfb-pores"]');
  if (!texTab || !texMix || !cleanBtn || !mpfbBtn) {
    fails.push('texture tab, slider or preset buttons not found');
    return fails;
  }
  texTab.click();
  await tick();

  // Default preset is Clean v1: no external albedo, so the mix slider is disabled.
  if (!texMix.disabled) fails.push('default (Clean v1): tex-mix slider should be disabled');
  if (texHint && texHint.classList.contains('hidden')) fails.push('default (Clean v1): skin-map hint should be visible');

  // MPFB Pores binds an albedo map, so the slider is enabled.
  mpfbBtn.click();
  await tick();
  if (texMix.disabled) fails.push('after MPFB Pores: tex-mix slider should be enabled');
  if (texHint && !texHint.classList.contains('hidden')) fails.push('after MPFB Pores: skin-map hint should be hidden');

  // Back to Clean v1: disabled again.
  cleanBtn.click();
  await tick();
  if (!texMix.disabled) fails.push('after Clean v1 again: tex-mix slider should be disabled');

  return fails;
}
