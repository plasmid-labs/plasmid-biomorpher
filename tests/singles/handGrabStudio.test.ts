import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const htmlPath = join(root, 'singles/v3.6-hand-grab/index.html');
const html = readFileSync(htmlPath, 'utf8');
const head = html.slice(0, html.indexOf('</head>'));
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
const inlineScript = scriptMatch?.[1] ?? '';

interface DebugHook {
  version: string;
  state: {
    mode: string;
    autoDemo: boolean;
    part: string;
    graspPose: string;
    gripClosure: number;
    wristTwistDeg: number;
    approachDepth: number;
    stiffnessKPa: number;
    poisson: number;
    frictionMu: number;
    pressureModel: 'hertz' | 'winkler';
    substeps: number;
    visMode: string;
    showContacts: boolean;
    telemetry: {
      peakKPa: number;
      totalForceN: number;
      activeContacts: number;
      torqueNCm: number;
      maxTorqueNCm: number;
      isSlipping: boolean;
      kineticEnergyMJ: number;
      residualMM: number;
      maxDispMM: number;
      stabilityState: string;
    };
  };
  softBody: {
    pos: Float32Array;
    restPos: Float32Array;
    normals: Float32Array;
    voronoiArea: Float32Array;
    bulgeTarget: Float32Array;
    strainMap: Float32Array;
    colors: Float32Array;
    indices: Uint32Array;
    geometry: THREE.BufferGeometry;
  };
  SEG_U: number;
  SEG_V: number;
  stepXPBDPhysics: (dt: number) => void;
  updateHandPose: (dt: number) => void;
  rebuildRestShape: (resetDeformation: boolean) => void;
  signedVolume: (pos: Float32Array) => number;
  buildOBJ: (deformed?: boolean) => string;
  buildSnapshotJSON: () => string;
  applyCalibrationPreset: (key: string) => void;
}

function createFakeStudioRuntime(): DebugHook {
  class FakeElement {
    id = '';
    tagName = 'DIV';
    value = '0';
    textContent = '';
    innerHTML = '';
    width = 276;
    height = 44;
    clientWidth = 276;
    clientHeight = 44;
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    attrs: Record<string, string> = {};
    classes = new Set<string>();
    children: FakeElement[] = [];
    classList = {
      add: (...cls: string[]) => cls.forEach((c) => this.classes.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => this.classes.delete(c)),
      toggle: (c: string, force?: boolean) => {
        const next = force === undefined ? !this.classes.has(c) : force;
        if (next) this.classes.add(c);
        else this.classes.delete(c);
        return next;
      },
      contains: (c: string) => this.classes.has(c),
    };
    set className(val: string) {
      this.classes = new Set(val.split(/\s+/).filter(Boolean));
    }
    get className(): string {
      return [...this.classes].join(' ');
    }
    addEventListener(): void {}
    setPointerCapture(): void {}
    setAttribute(k: string, v: string): void {
      this.attrs[k] = v;
    }
    getAttribute(k: string): string | null {
      return this.attrs[k] ?? null;
    }
    appendChild(child: FakeElement): FakeElement {
      this.children.push(child);
      return child;
    }
    remove(): void {}
    click(): void {}
    getContext(): Record<string, (...args: unknown[]) => void> {
      return {
        setTransform: () => {},
        clearRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
      };
    }
  }

  const elements = new Map<string, FakeElement>();
  const getOrCreateEl = (id: string): FakeElement => {
    let el = elements.get(id);
    if (!el) {
      el = new FakeElement();
      el.id = id;
      elements.set(id, el);
    }
    return el;
  };

  // Pre-seed datasets for querySelectorAll groups used in initUI()
  const makeGroup = (selectorKey: string, items: Array<Record<string, string>>): FakeElement[] =>
    items.map((ds) => {
      const el = new FakeElement();
      el.dataset = ds;
      if (selectorKey === 'cal') el.dataset.cal = ds.cal ?? '';
      return el;
    });

  const selectorMap: Record<string, FakeElement[]> = {
    '.tab-btn': makeGroup('tab', [{ tab: 'tab-hand' }, { tab: 'tab-anatomy' }, { tab: 'tab-physics' }]),
    '.tab-pane': [],
    '#tool-modes .tool-btn': makeGroup('mode', [{ mode: 'hand' }, { mode: 'poke' }, { mode: 'orbit' }]),
    '#grasp-presets .chip-btn': makeGroup('pose', [{ pose: 'full' }, { pose: 'pinch' }, { pose: 'tripod' }, { pose: 'palm' }]),
    '#vis-modes .chip-btn': makeGroup('vis', [{ vis: 'skin' }, { vis: 'heatmap' }, { vis: 'strain' }]),
    '#part-presets .chip-btn': makeGroup('part', [{ part: 'torso' }, { part: 'arm' }, { part: 'thigh' }, { part: 'glute' }, { part: 'organ' }]),
    '#pressure-models .chip-btn': makeGroup('model', [{ model: 'hertz' }, { model: 'winkler' }]),
    '#cal-presets .chip-btn': makeGroup('cal', [
      { cal: 'default' }, { cal: 'adipose' }, { cal: 'muscle' },
      { cal: 'liver' }, { cal: 'silicone' }, { cal: 'produce' },
    ]),
  };

  const fakeDoc = {
    body: new FakeElement(),
    getElementById: (id: string) => getOrCreateEl(id),
    querySelectorAll: (sel: string) => selectorMap[sel] ?? [],
    createElement: (tag: string) => {
      const el = new FakeElement();
      el.tagName = tag.toUpperCase();
      return el;
    },
  };

  class FakeWebGLRenderer {
    domElement = new FakeElement();
    outputEncoding = 0;
    physicallyCorrectLights = false;
    shadowMap = { enabled: false, type: 0 };
    toneMapping = 0;
    toneMappingExposure = 1;
    info = { programs: [] };
    setPixelRatio(): void {}
    setSize(): void {}
    compile(): void {}
    render(): void {}
  }

  // Clone mutable THREE namespace with mocked WebGLRenderer
  const fakeThree = { ...THREE, WebGLRenderer: FakeWebGLRenderer };

  const fakeWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { search: '?debug' },
    addEventListener: () => {},
  };
  fakeWindow.window = fakeWindow;

  const context = vm.createContext({
    window: fakeWindow,
    document: fakeDoc,
    THREE: fakeThree,
    Tone: undefined,
    console,
    performance,
    Math,
    Float32Array,
    Uint32Array,
    Uint8Array,
    Map,
    Set,
    Array,
    JSON,
    Date,
    Blob: class {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    requestAnimationFrame: () => 0,
    setTimeout,
    clearTimeout,
  });

  vm.runInContext(inlineScript, context);
  const hook = fakeWindow.__biomorphHandGrab as DebugHook | undefined;
  if (!hook) {
    throw new Error(`__biomorphHandGrab not initialized; error=${getOrCreateEl('error-message').textContent}`);
  }
  return hook;
}

describe('singles/v3.6-hand-grab/index.html static & hygiene gates', () => {
  it('declares exactly one STUDIO_VERSION = v3.6-grab matching title and badge', () => {
    const decls = [...html.matchAll(/const\s+STUDIO_VERSION\s*=\s*'([^']+)'/g)];
    expect(decls).toHaveLength(1);
    expect(decls[0]?.[1]).toBe('v3.6-grab');
    expect(html).toContain('<title>BioMorph 3D v3.6-grab');
    expect(html).toMatch(/id="app-version-badge"[^>]*>v3\.6-grab</);
  });

  it('loads local vendor Three.js and Tone.js with zero CDN scripts and zero placeholders', () => {
    expect(head).toContain('src="../../vendor/three.min.js"');
    expect(head).toContain('src="../../vendor/Tone.min.js"');
    expect(head).not.toMatch(/<script[^>]+src="https?:/);
    expect(html).not.toMatch(/\.\.\.\s*existing code\s*\.\.\./i);
  });

  it('includes compact nav pills inside .brand-bar', () => {
    const brandBar = html.match(/<div class="brand-bar">[\s\S]*?<\/div>\s*<div id="telemetry-card"/);
    expect(brandBar).not.toBeNull();
    expect(brandBar?.[0]).toContain('href="../"');
    expect(brandBar?.[0]).toContain('href="../../"');
  });

  it('never uses blocking window.alert / window.confirm and includes toast banner', () => {
    const code = html.replace(/<!--[\s\S]*?-->/g, '');
    expect(code).not.toMatch(/\b(?:window\.)?(?:alert|confirm)\s*\(/);
    expect(html).toContain('id="toast-banner"');
  });

  it('declares exactly one skinMaterial with sRGBEncoding, convertSRGBToLinear, and clean GLSL', () => {
    expect([...html.matchAll(/(?:const|let|var)\s+skinMaterial\b/g)]).toHaveLength(1);
    expect(html).toContain('THREE.sRGBEncoding');
    expect(html).toContain('.convertSRGBToLinear()');
    expect(html).not.toMatch(/\b(?:vec[234]|float)\s+r[12]\b/);

    // Ensure injected GLSL inside onBeforeCompile uses no scientific float literals
    const shaderCompileMatch = html.match(/skinMaterial\.onBeforeCompile\s*=\s*function\s*\(shader\)\s*\{([\s\S]*?)\};/);
    expect(shaderCompileMatch).not.toBeNull();
    expect(shaderCompileMatch?.[1]).not.toMatch(/(?:\b\d+(?:\.\d*)?|\B\.\d+)[eE][+-]?\d+\b/);
  });

  it('uses outward CCW sagittal mirror winding and posterior spine seam', () => {
    expect(html).toContain('idxList.push(a, b, d)');
    expect(html).toContain('idxList.push(a, d, c)');
    expect(html).toContain('idxList.push(a, b, c)');
    expect(html).toContain('idxList.push(b, d, c)');
    expect(html).toContain('(u - 0.5) * Math.PI * 2');
  });

  it('wires #sw-contacts, #sw-hand-skel, #sw-audio, export buttons, and all 6 calibration presets', () => {
    expect(html).toContain("document.getElementById('sw-contacts')");
    expect(html).toContain("document.getElementById('sw-hand-skel')");
    expect(html).toContain("document.getElementById('sw-audio')");
    expect(html).toContain('id="btn-export-obj"');
    expect(html).toContain('id="btn-export-json"');
    expect(html).toContain('id="btn-toggle-telemetry"');
    expect(html).toMatch(/id="sl-stiff"[^>]*min="4"[^>]*max="140"/);
    for (const key of ['default', 'adipose', 'muscle', 'liver', 'silicone', 'produce']) {
      expect(html).toContain(`${key}:`);
      expect(html).toContain(`data-cal="${key}"`);
    }
  });

  it('performs zero new Uint8Array allocations inside stepXPBDPhysics', () => {
    const fnMatch = inlineScript.match(/function stepXPBDPhysics\(frameDt\)\s*\{([\s\S]*?)\n\s{6}\}\n/);
    expect(fnMatch).not.toBeNull();
    expect(fnMatch?.[1]).not.toContain('new Uint8Array');
  });

  it('adds aria-label attributes to every range slider', () => {
    const sliders = [...html.matchAll(/<input[^>]+type="range"[^>]*>/g)];
    expect(sliders.length).toBeGreaterThanOrEqual(15);
    for (const [tag] of sliders) {
      expect(tag).toContain('aria-label=');
    }
  });
});

describe('v3.6-grab XPBD & anatomical runtime invariants', () => {
  it('produces strictly positive signed volume and stitched posterior seam across all 5 parts', () => {
    const hook = createFakeStudioRuntime();
    for (const part of ['torso', 'arm', 'thigh', 'glute', 'organ']) {
      hook.state.part = part;
      hook.rebuildRestShape(true);
      const vol = hook.signedVolume(hook.softBody.restPos);
      expect(vol).toBeGreaterThan(0.2);

      // Posterior seam vertices (iu=0 and iu=SEG_U) must match identically
      for (let iv = 0; iv <= hook.SEG_V; iv++) {
        const left = iv * (hook.SEG_U + 1);
        const right = left + hook.SEG_U;
        expect(hook.softBody.restPos[left * 3] ?? 0).toBeCloseTo(hook.softBody.restPos[right * 3] ?? 0, 6);
        expect(hook.softBody.restPos[left * 3 + 1] ?? 0).toBeCloseTo(hook.softBody.restPos[right * 3 + 1] ?? 0, 6);
        expect(hook.softBody.restPos[left * 3 + 2] ?? 0).toBeCloseTo(hook.softBody.restPos[right * 3 + 2] ?? 0, 6);
        expect(hook.softBody.normals[left * 3] ?? 0).toBeCloseTo(hook.softBody.normals[right * 3] ?? 0, 5);
        expect(hook.softBody.voronoiArea[left] ?? 0).toBeCloseTo(hook.softBody.voronoiArea[right] ?? 0, 6);
      }
    }
  });

  it('calibrates 28 kPa grasp to 5–35 N normal force, 8–45 kPa peak pressure, and substep invariance', () => {
    const hook = createFakeStudioRuntime();
    const runWithSubsteps = (substeps: number) => {
      hook.state.autoDemo = false;
      hook.applyCalibrationPreset('default');
      hook.state.substeps = substeps;
      hook.state.graspPose = 'full';
      hook.state.gripClosure = 0.72;
      hook.state.approachDepth = 0.095;
      hook.state.wristTwistDeg = 0;
      hook.rebuildRestShape(true);

      for (let f = 0; f < 50; f++) {
        hook.updateHandPose(1 / 60);
        hook.stepXPBDPhysics(1 / 60);
      }
      return {
        forceN: hook.state.telemetry.totalForceN,
        peakKPa: hook.state.telemetry.peakKPa,
        contacts: hook.state.telemetry.activeContacts,
        torqueNCm: hook.state.telemetry.torqueNCm,
      };
    };

    const res6 = runWithSubsteps(6);
    const res12 = runWithSubsteps(12);

    expect(res6.contacts).toBeGreaterThan(5);
    expect(res6.forceN).toBeGreaterThanOrEqual(5);
    expect(res6.forceN).toBeLessThanOrEqual(35);
    expect(res6.peakKPa).toBeGreaterThanOrEqual(8);
    expect(res6.peakKPa).toBeLessThanOrEqual(45);
    // Stationary 0 deg twist must report 0.0 N·cm torque
    expect(res6.torqueNCm).toBeCloseTo(0, 4);

    // Substep invariance: doubling substeps from 6 -> 12 must NOT double force/pressure
    const ratioF = res12.forceN / Math.max(res6.forceN, 0.01);
    const ratioP = res12.peakKPa / Math.max(res6.peakKPa, 0.01);
    expect(ratioF).toBeGreaterThan(0.70);
    expect(ratioF).toBeLessThan(1.35);
    expect(ratioP).toBeGreaterThan(0.70);
    expect(ratioP).toBeLessThan(1.35);
  }, 15000);

  it('couples Hertzian vs Winkler contact laws, generates real twist torque/slip, and diffuses Poisson bulge', () => {
    const hook = createFakeStudioRuntime();
    const measureModel = (model: 'hertz' | 'winkler', twistDeg: number, mu: number) => {
      hook.state.autoDemo = false;
      hook.applyCalibrationPreset('default');
      hook.state.pressureModel = model;
      hook.state.graspPose = 'full';
      hook.state.gripClosure = 0.75;
      hook.state.approachDepth = 0.095;
      hook.state.wristTwistDeg = 0;
      hook.state.frictionMu = mu;
      hook.rebuildRestShape(true);

      for (let f = 0; f < 35; f++) {
        hook.updateHandPose(1 / 60);
        hook.stepXPBDPhysics(1 / 60);
      }
      hook.state.wristTwistDeg = twistDeg;
      for (let f = 0; f < 20; f++) {
        hook.updateHandPose(1 / 60);
        hook.stepXPBDPhysics(1 / 60);
      }
      return { ...hook.state.telemetry };
    };

    const hertz = measureModel('hertz', 28, 0.75);
    const winkler = measureModel('winkler', 28, 0.75);
    expect(hertz.torqueNCm).toBeGreaterThan(0.05);
    expect(winkler.maxTorqueNCm).not.toBeCloseTo(hertz.maxTorqueNCm, 3);
    expect(Math.abs(winkler.peakKPa - hertz.peakKPa)).toBeGreaterThan(0.2);

    const lowMuSlip = measureModel('hertz', 42, 0.12);
    expect(lowMuSlip.isSlipping).toBe(true);

    // Precision Pinch Poisson bulge produces positive outward bulge halos
    hook.applyCalibrationPreset('default');
    hook.state.graspPose = 'pinch';
    hook.state.gripClosure = 0.80;
    hook.state.approachDepth = 0.10;
    hook.state.wristTwistDeg = 0;
    hook.rebuildRestShape(true);
    for (let f = 0; f < 40; f++) {
      hook.updateHandPose(1 / 60);
      hook.stepXPBDPhysics(1 / 60);
    }
    let maxBulge = 0;
    for (let i = 0; i < hook.softBody.bulgeTarget.length; i++) {
      const bVal = hook.softBody.bulgeTarget[i] ?? 0;
      if (bVal > maxBulge) maxBulge = bVal;
    }
    expect(maxBulge).toBeGreaterThan(0.0005);
  }, 15000);

  it('exports valid .OBJ and .JSON stamped with v3.6-grab', () => {
    const hook = createFakeStudioRuntime();
    hook.state.autoDemo = false;
    hook.updateHandPose(1 / 60);
    hook.stepXPBDPhysics(1 / 60);

    const obj = hook.buildOBJ(true);
    expect(obj).toContain('# BioMorph 3D v3.6-grab');
    expect(obj).toContain('v ');
    expect(obj).toContain('vn ');
    expect(obj).toContain('vt ');
    expect(obj).toContain('f ');

    const snap = JSON.parse(hook.buildSnapshotJSON()) as { version: string; telemetry: { activeContacts: number } };
    expect(snap.version).toBe('v3.6-grab');
    expect(typeof snap.telemetry.activeContacts).toBe('number');
  });
});
