// Runs inside the page via page.evaluate (self-contained). Returns failure strings; empty = pass.
export default async function checkFeminineOnlySliders() {
  const B = window.__biomorph;
  if (!B) return ['debug hook window.__biomorph missing'];
  const fails = [];
  const saved = JSON.parse(JSON.stringify(B.captureSettings()));
  const $ = (id) => document.getElementById(id);
  const setSlider = (id, v) => { const el = $(id); el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const femIds = ['slider-breast-spacing', 'slider-breast-ptosis', 'slider-breast-symmetry', 'btn-center-symmetry'];
  const freeIds = ['slider-chest-volume', 'slider-chest-offset-x', 'slider-gender'];
  const expect = (ids, disabled, tag) => {
    for (const id of ids) if ($(id).disabled !== disabled) fails.push(`${tag}: ${id} disabled=${$(id).disabled}, expected ${disabled}`);
  };
  const rowOf = (id) => $(id).closest('[data-fem-only]');
  try {
    setSlider('slider-gender', 0);
    expect(femIds, false, 'gender 0');
    expect(freeIds, false, 'gender 0');
    for (const id of femIds) {
      const row = rowOf(id);
      if (!row || row.classList.contains('opacity-50')) fails.push(`gender 0: ${id} row missing or dimmed`);
    }

    setSlider('slider-gender', 1);
    expect(femIds, true, 'gender 1');
    expect(freeIds, false, 'gender 1');
    for (const id of femIds) {
      const row = rowOf(id);
      if (!row || !row.classList.contains('opacity-50') || !row.classList.contains('cursor-not-allowed')) fails.push(`gender 1: ${id} row not styled disabled`);
    }

    const snap = () => Float32Array.from(B.restPos);
    const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
    B.rebuildMorphology(false);
    const base = snap();
    const keys = [['breastSpacing', 0], ['breastSpacing', 1], ['breastPtosis', 0], ['breastPtosis', 1], ['breastAsymmetry', -0.35], ['breastAsymmetry', 0.35]];
    const before = { breastSpacing: B.state.anatomy.breastSpacing, breastPtosis: B.state.anatomy.breastPtosis, breastAsymmetry: B.state.anatomy.breastAsymmetry };
    for (const [k, v] of keys) {
      B.state.anatomy[k] = v;
      B.rebuildMorphology(false);
      const d = maxDiff(base, snap());
      if (d !== 0) fails.push(`gender 1: ${k}=${v} moved restPos by ${d}`);
    }
    Object.assign(B.state.anatomy, before);

    // Just inside the feminine range (gender 0.98) the controls stay enabled.
    setSlider('slider-gender', 0.98);
    expect(femIds, false, 'gender 0.98');

    // Feminine profile via applySettings keeps stored values and enables.
    const prof = JSON.parse(JSON.stringify(saved));
    Object.assign(prof.anatomy, { gender: 0, breastSpacing: 0.31, breastPtosis: 0.77, breastAsymmetry: 0.09 });
    B.applySettings(prof);
    expect(femIds, false, 'applySettings feminine');
    const a = B.state.anatomy;
    if (a.breastSpacing !== 0.31 || a.breastPtosis !== 0.77 || a.breastAsymmetry !== 0.09) fails.push('applySettings: stored breast values changed');
    if (Number($('slider-breast-spacing').value) !== 0.31 || Number($('slider-breast-ptosis').value) !== 0.77) fails.push('applySettings: slider DOM values do not match state');

    // Masculine applySettings disables but preserves stored values.
    const masc = JSON.parse(JSON.stringify(prof));
    masc.anatomy.gender = 1;
    B.applySettings(masc);
    expect(femIds, true, 'applySettings masculine');
    if (B.state.anatomy.breastSpacing !== 0.31 || B.state.anatomy.breastPtosis !== 0.77) fails.push('masculine applySettings reset stored values');
    $('btn-center-symmetry').click();
    if (B.state.anatomy.breastAsymmetry !== 0.09) fails.push('disabled snap button changed breastAsymmetry');

    document.querySelector('[data-gender-quick="0"]').click();
    expect(femIds, false, 'quick feminine button');
    document.querySelector('[data-gender-quick="1"]').click();
    expect(femIds, true, 'quick masculine button');
    expect(['slider-chest-volume', 'slider-chest-offset-x'], false, 'quick masculine button');
    if (B.state.anatomy.breastSpacing !== 0.31) fails.push('quick buttons reset stored breastSpacing');
  } finally {
    B.applySettings(saved);
  }
  return fails;
}
