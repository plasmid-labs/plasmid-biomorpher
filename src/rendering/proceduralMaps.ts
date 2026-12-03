// Procedural dermis, MPFB pore, and vascular CanvasTextures (index.html §5).
import * as THREE from 'three';

export interface SkinTexturePair {
  albedo: THREE.Texture;
  bump: THREE.Texture;
}

export interface ProceduralMapStore {
  getProceduralSkinMaps(preset: string): SkinTexturePair;
}

function get2DContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable for procedural skin textures');
  }
  return ctx;
}

export function createNeutralWhiteTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const ctx = get2DContext(c);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 4, 4);
  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function createCleanDermisBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = get2DContext(c);
  const img = ctx.createImageData(size, size);
  let seed = 1337;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 122 + Math.floor(rand() * 14);
    img.data[i] = n;
    img.data[i + 1] = n;
    img.data[i + 2] = n;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

export function createProceduralMapStore(): ProceduralMapStore {
  let cleanPair: SkinTexturePair | null = null;
  const cache = new Map<string, SkinTexturePair>();

  function getProceduralSkinMaps(preset: string): SkinTexturePair {
    if (preset === 'clean') {
      if (!cleanPair) {
        cleanPair = {
          albedo: createNeutralWhiteTexture(),
          bump: createCleanDermisBumpTexture(),
        };
      }
      return cleanPair;
    }

    const cached = cache.get(preset);
    if (cached) return cached;

    const size = 512;
    const aCanvas = document.createElement('canvas');
    aCanvas.width = size;
    aCanvas.height = size;
    const aCtx = get2DContext(aCanvas);
    aCtx.fillStyle = '#ffffff';
    aCtx.fillRect(0, 0, size, size);

    const bCanvas = document.createElement('canvas');
    bCanvas.width = size;
    bCanvas.height = size;
    const bCtx = get2DContext(bCanvas);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    let seed = preset === 'mpfb-pores' ? 4201 : 9007;
    const rand = (): number => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    if (preset === 'mpfb-pores') {
      // MPFB2-inspired dermal mottling, subtle melanin variation & high-res skin pores
      for (let i = 0; i < 620; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const r = 8 + rand() * 28;
        const tonePick = rand();
        const grad = aCtx.createRadialGradient(x, y, 0, x, y, r);
        if (tonePick < 0.48) {
          grad.addColorStop(0, 'rgba(205, 132, 112, 0.14)');
        } else if (tonePick < 0.80) {
          grad.addColorStop(0, 'rgba(248, 224, 206, 0.10)');
        } else {
          grad.addColorStop(0, 'rgba(168, 118, 92, 0.12)');
        }
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        aCtx.fillStyle = grad;
        aCtx.beginPath();
        aCtx.arc(x, y, r, 0, Math.PI * 2);
        aCtx.fill();
      }
      for (let i = 0; i < 4200; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const r = 0.75 + rand() * 1.45;
        aCtx.fillStyle = 'rgba(118, 72, 54, 0.15)';
        aCtx.beginPath();
        aCtx.arc(x, y, r, 0, Math.PI * 2);
        aCtx.fill();

        bCtx.fillStyle = 'rgba(34, 34, 34, 0.65)';
        bCtx.beginPath();
        bCtx.arc(x, y, r * 1.2, 0, Math.PI * 2);
        bCtx.fill();
      }
    } else if (preset === 'vascular') {
      // Subcutaneous venous & dermal capillary undertone network
      aCtx.lineCap = 'round';
      for (let i = 0; i < 42; i++) {
        let x = rand() * size;
        let y = rand() * size;
        const isCapillary = i % 3 === 0;
        aCtx.strokeStyle = isCapillary ? 'rgba(176, 94, 96, 0.17)' : 'rgba(92, 128, 152, 0.16)';
        aCtx.lineWidth = isCapillary ? (1.2 + rand() * 1.8) : (2.2 + rand() * 3.4);
        aCtx.beginPath();
        aCtx.moveTo(x, y);
        for (let s = 0; s < 12; s++) {
          x += (rand() - 0.5) * 42;
          y += 12 + rand() * 24;
          aCtx.lineTo(x, y);
        }
        aCtx.stroke();
      }
    }

    const albedo = new THREE.CanvasTexture(aCanvas);
    albedo.encoding = THREE.sRGBEncoding;
    albedo.wrapS = THREE.RepeatWrapping;
    albedo.wrapT = THREE.RepeatWrapping;
    albedo.repeat.set(3, 3);

    const bump = new THREE.CanvasTexture(bCanvas);
    bump.wrapS = THREE.RepeatWrapping;
    bump.wrapT = THREE.RepeatWrapping;
    bump.repeat.set(3, 3);

    const pair: SkinTexturePair = { albedo, bump };
    cache.set(preset, pair);
    return pair;
  }

  return { getProceduralSkinMaps };
}
