// Viewport resize and HUD-aware anatomy framing (index.html §19).
import type * as THREE from 'three';
import { clamp } from '../core/math';
import type { OrbitController } from './cameraOrbit';

export interface FramingBand {
  top: number;
  bottom: number;
}

export interface AnatomyFraming {
  dist: number;
  targetY: number;
}

/**
 * Pure vertical band calculation for the viewport region not covered by top HUD overlays
 * and the bottom toolbar. Falls back to the full viewport if overlays leave <= 38% height.
 */
export function computeFramingBand(
  viewportHeight: number,
  viewportTop: number,
  topOverlayBottoms: readonly number[],
  bottomBarTop: number | null,
): FramingBand {
  const gap = 8;
  let top = 0;
  let bottom = viewportHeight;
  for (const overlayBottom of topOverlayBottoms) {
    top = Math.max(top, overlayBottom - viewportTop + gap);
  }
  if (bottomBarTop !== null) {
    bottom = Math.min(bottom, bottomBarTop - viewportTop - gap);
  }
  // Overlays can't be measured (hidden) or would leave too little room: use the full viewport.
  if (!(bottom - top > viewportHeight * 0.38)) {
    return { top: 0, bottom: viewportHeight };
  }
  return { top, bottom };
}

/**
 * Pure framing calculation fitting the default anatomy (~1.82 tall x 1.25 wide)
 * into the free vertical band and centering its target vertically within that band.
 */
export function computeAnatomyFraming(
  width: number,
  height: number,
  fovDeg: number,
  band: FramingBand,
): AnatomyFraming {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const aspect = w / h;
  const vFov = (fovDeg * Math.PI) / 180;
  const tanHalfV = Math.tan(vFov * 0.5);
  const bandH = band.bottom - band.top;
  const distH = ((1.82 * 0.5) / tanHalfV) * (h / bandH);
  const hFov = 2 * Math.atan(tanHalfV * Math.max(0.4, aspect));
  const distW = (1.25 * 0.5) / Math.tan(hFov * 0.5);
  const dist = clamp(Math.max(distH, distW), 2.2, 5.2);
  // Aim above the body centre by the band's pixel offset so the body sits mid-band.
  const worldPerPx = (2 * dist * tanHalfV) / h;
  const bandOffsetPx = (band.top + band.bottom) * 0.5 - h * 0.5;
  return {
    dist,
    targetY: 0.02 + bandOffsetPx * worldPerPx,
  };
}

export function measureFramingBand(viewportEl: HTMLElement, h: number): FramingBand {
  const vRect = viewportEl.getBoundingClientRect();
  const topOverlayBottoms: number[] = [];
  for (const id of ['hud-top-left', 'hud-top-right']) {
    const el = document.getElementById(id);
    if (el) topOverlayBottoms.push(el.getBoundingClientRect().bottom);
  }
  const bar = document.getElementById('hud-toolbar');
  const bottomBarTop = bar ? bar.getBoundingClientRect().top : null;
  return computeFramingBand(h, vRect.top, topOverlayBottoms, bottomBarTop);
}

export function frameAnatomy(
  viewportEl: HTMLElement,
  camera: THREE.PerspectiveCamera,
  orbit: OrbitController,
): void {
  const w = Math.max(1, viewportEl.clientWidth);
  const h = Math.max(1, viewportEl.clientHeight);
  const band = measureFramingBand(viewportEl, h);
  const { dist, targetY } = computeAnatomyFraming(w, h, camera.fov, band);
  orbit.setDefaultFraming(dist, targetY);
}

export function resizeViewport(
  viewportEl: HTMLElement,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
): void {
  const width = viewportEl.clientWidth;
  const height = viewportEl.clientHeight;
  if (width < 2 || height < 2) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}
