// WebGL renderer, scene, studio PMREM environment & 3-point lighting (index.html §4).
import * as THREE from 'three';

export interface SceneOptions {
  viewportEl: HTMLElement;
  lowPowerDevice?: boolean;
  devicePixelRatio?: number;
}

export interface SceneHandles {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  envMap: THREE.Texture | null;
  hemiLight: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  fillLight: THREE.DirectionalLight;
  rimLight: THREE.DirectionalLight;
  gridHelper: THREE.GridHelper;
  lowPowerDevice: boolean;
}

/**
 * Phones and small coarse-pointer screens keep the full multilayer skin shader
 * but render with MSAA off and a lower pixel-ratio cap.
 */
export function detectLowPowerDevice(): boolean {
  if (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const coarse = window.matchMedia('(pointer: coarse)');
    return Boolean(coarse && coarse.matches && Math.min(window.innerWidth, window.innerHeight) < 900);
  }
  return false;
}

/** Procedural Studio PMREM Environment Map calibrated for rich linear-space skin contrast. */
export function createStudioEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture | null {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#0a0e18');

    const keyPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(7.5, 7.5),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#fff4e8').multiplyScalar(1.85),
        side: THREE.DoubleSide,
      }),
    );
    keyPanel.position.set(5, 4, 5);
    keyPanel.lookAt(0, 0, 0);
    envScene.add(keyPanel);

    const fillPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(6.5, 6.5),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#b8d4ff').multiplyScalar(0.72),
        side: THREE.DoubleSide,
      }),
    );
    fillPanel.position.set(-6, 2, 3);
    fillPanel.lookAt(0, 0, 0);
    envScene.add(fillPanel);

    const rimPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(8.5, 4.5),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffd6be').multiplyScalar(1.08),
        side: THREE.DoubleSide,
      }),
    );
    rimPanel.position.set(0, 5, -6);
    rimPanel.lookAt(0, 0, 0);
    envScene.add(rimPanel);

    const rt = pmrem.fromScene(envScene, 0.04);
    pmrem.dispose();
    return rt.texture;
  } catch {
    return null;
  }
}

export function createScene(options: SceneOptions): SceneHandles | null {
  const lowPower = options.lowPowerDevice ?? detectLowPowerDevice();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b101b');

  const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !lowPower,
      alpha: false,
      powerPreference: 'high-performance',
    });
  } catch {
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
    } catch {
      return null;
    }
  }
  if (!renderer || !renderer.getContext()) {
    return null;
  }

  const dpr = options.devicePixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  renderer.setPixelRatio(Math.min(dpr, lowPower ? 1.5 : 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.setClearColor(0x0b101b, 1);
  options.viewportEl.appendChild(renderer.domElement);

  const envMap = createStudioEnvMap(renderer);
  scene.environment = envMap;

  // Three-Point Anatomical Studio Lighting (calibrated for true linear-space skin chroma)
  const hemiLight = new THREE.HemisphereLight('#f6f1eb', '#1a1210', 0.24);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight('#fff4ea', 1.38);
  keyLight.position.set(2.8, 3.2, 3.8);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight('#cde0ff', 0.42);
  fillLight.position.set(-3.4, 1.4, 2.2);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight('#ffd8c2', 0.58);
  rimLight.position.set(-0.8, 2.4, -3.6);
  scene.add(rimLight);

  // Subtle Ground Calibration Grid
  const gridHelper = new THREE.GridHelper(4.8, 24, 0x1e3a5f, 0x111a2c);
  gridHelper.position.y = -0.82;
  scene.add(gridHelper);

  return {
    scene,
    camera,
    renderer,
    envMap,
    hemiLight,
    keyLight,
    fillLight,
    rimLight,
    gridHelper,
    lowPowerDevice: lowPower,
  };
}
