// Dynamic UV-space wet-trail film canvas and software red-channel mirror (index.html §6 & §8, L1191–1211, L2299–2315, L2399–2410).
import { clamp } from '../core/math';
import type { FluidType } from '../state/studioState';

export const TRAIL_TEX_SIZE = 256;

export interface WetTrailContext2D {
  globalCompositeOperation: string;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

export interface WetTrailCanvas {
  readonly width: number;
  readonly height: number;
  clear(): void;
  paintWetTrailSegment(
    vPrev: number,
    uPrev: number,
    vCurr: number,
    uCurr: number,
    widthPx: number,
    alpha: number,
  ): boolean;
  stepEvaporation(dt: number, fluidType: FluidType): boolean;
  resetEvaporationTimer(): void;
  markNeedsUpdate(): void;
  getRedChannel(): Uint8Array;
  countPaintedPixels(): number;
  maxRed(): number;
}

export interface CreateWetTrailCanvasOptions {
  size?: number;
  ctx?: WetTrailContext2D | null;
  onUpdate?: () => void;
}

export function createWetTrailCanvas(options?: CreateWetTrailCanvasOptions): WetTrailCanvas {
  const size = options?.size ?? TRAIL_TEX_SIZE;
  const ctx = options?.ctx ?? null;
  const onUpdate = options?.onUpdate;

  const red = new Uint8Array(size * size);
  let trailEvapTimer = 0;

  if (ctx) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, size, size);
  }

  function clear(): void {
    red.fill(0);
    if (ctx) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
    }
    onUpdate?.();
  }

  function paintWetTrailSegment(
    vPrev: number,
    uPrev: number,
    vCurr: number,
    uCurr: number,
    widthPx: number,
    alpha: number,
  ): boolean {
    if (alpha <= 0.01) return false;
    const dv = vCurr - vPrev;
    if (Math.abs(dv) > 0.5) return false; // Skip horizontal UV seam wrap line

    const x0 = vPrev * size;
    const y0 = (1.0 - uPrev) * size;
    const x1 = vCurr * size;
    const y1 = (1.0 - uCurr) * size;

    const clampedAlpha = clamp(alpha, 0, 0.85);
    const clampedWidth = clamp(widthPx, 1.0, 5.2);
    const radius = clampedWidth * 0.5;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - radius - 1));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1) + radius + 1));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - radius - 1));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1) + radius + 1));

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const rowOffset = py * size;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const t = lenSq > 0 ? clamp(((cx - x0) * dx + (cy - y0) * dy) / lenSq, 0, 1) : 0;
        const dist = Math.hypot(cx - (x0 + t * dx), cy - (y0 + t * dy));
        const cov = clamp(radius + 0.5 - dist, 0, 1);
        if (cov <= 0) continue;

        const a = clampedAlpha * cov;
        const idx = rowOffset + px;
        const oldVal = red[idx] ?? 0;
        red[idx] = Math.round(oldVal * (1 - a) + 255 * a);
      }
    }

    if (ctx) {
      ctx.strokeStyle = `rgba(255, 255, 255, ${clampedAlpha.toFixed(3)})`;
      ctx.lineWidth = clampedWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    return true;
  }

  function stepEvaporation(dt: number, fluidType: FluidType): boolean {
    if (fluidType === 'none') return false;

    trailEvapTimer += dt;
    const evapRate = fluidType === 'sweat' ? 0.022 : 0.011;
    if (trailEvapTimer > 0.05) {
      const fadeAlpha = evapRate * (trailEvapTimer / 0.05);
      const retain = Math.max(0, 1 - fadeAlpha);
      for (let i = 0; i < red.length; i++) {
        const current = red[i] ?? 0;
        if (current > 0) {
          red[i] = Math.floor(current * retain);
        }
      }
      if (ctx) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = `rgba(0, 0, 0, ${fadeAlpha.toFixed(4)})`;
        ctx.fillRect(0, 0, size, size);
      }
      trailEvapTimer = 0;
      onUpdate?.();
      return true;
    }
    return false;
  }

  function resetEvaporationTimer(): void {
    trailEvapTimer = 0;
  }

  function markNeedsUpdate(): void {
    onUpdate?.();
  }

  function getRedChannel(): Uint8Array {
    return red;
  }

  function countPaintedPixels(): number {
    let count = 0;
    for (let i = 0; i < red.length; i++) {
      if ((red[i] ?? 0) > 0) count++;
    }
    return count;
  }

  function maxRed(): number {
    let maxVal = 0;
    for (let i = 0; i < red.length; i++) {
      const val = red[i] ?? 0;
      if (val > maxVal) maxVal = val;
    }
    return maxVal;
  }

  return {
    width: size,
    height: size,
    clear,
    paintWetTrailSegment,
    stepEvaporation,
    resetEvaporationTimer,
    markNeedsUpdate,
    getRedChannel,
    countPaintedPixels,
    maxRed,
  };
}
