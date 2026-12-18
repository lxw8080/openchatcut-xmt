import {
  backgroundFillFilter,
  type BackgroundFillAppearance,
} from './backgroundFill';
import type { ClipFilters } from './types';

let mipScratchA: HTMLCanvasElement | null = null;
let mipScratchB: HTMLCanvasElement | null = null;

function getMipScratch(slot: 'a' | 'b', width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let canvas = slot === 'a' ? mipScratchA : mipScratchB;
  if (!canvas) {
    canvas = document.createElement('canvas');
    if (slot === 'a') mipScratchA = canvas;
    else mipScratchB = canvas;
  }
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

export function supportsCanvas2dFilter(ctx: CanvasRenderingContext2D): boolean {
  const proto = Object.getPrototypeOf(ctx);
  return Boolean(proto && 'filter' in proto);
}

/** Draw a blurred + dimmed cover backdrop into a target 2D canvas.
 *  Uses native Canvas2D CSS filter when supported (Chrome, Edge, Firefox, Safari 18+),
 *  and falls back to a two-stage bilinear pyramid blur + alpha dimming overlay on
 *  older WebKit engines (e.g. iOS Safari <= 17) where ctx.filter is a no-op. */
export function drawBlurredCoverToCanvas(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  appearance: BackgroundFillAppearance,
  filters?: ClipFilters,
): void {
  if (sourceWidth <= 0 || sourceHeight <= 0) return;
  const bw = ctx.canvas.width;
  const bh = ctx.canvas.height;
  if (bw <= 0 || bh <= 0) return;
  const coverScale = Math.max(bw / sourceWidth, bh / sourceHeight) * appearance.overscanScale;
  const dw = sourceWidth * coverScale;
  const dh = sourceHeight * coverScale;
  const dx = (bw - dw) / 2;
  const dy = (bh - dh) / 2;
  if (supportsCanvas2dFilter(ctx)) {
    ctx.save();
    ctx.clearRect(0, 0, bw, bh);
    ctx.filter = backgroundFillFilter(appearance, filters);
    ctx.drawImage(source, dx, dy, dw, dh);
    ctx.restore();
    return;
  }
  const totalBlur = Math.max(0, appearance.blurPx + (filters?.blur ?? 0));
  ctx.save();
  ctx.clearRect(0, 0, bw, bh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, dx, dy, dw, dh);
  if (totalBlur >= 1) {
    const step1Div = Math.max(2, Math.min(6, totalBlur * 0.35));
    const w1 = Math.max(4, Math.round(bw / step1Div));
    const h1 = Math.max(4, Math.round(bh / step1Div));
    const w2 = Math.max(3, Math.round(w1 / 2.5));
    const h2 = Math.max(3, Math.round(h1 / 2.5));
    const c1 = getMipScratch('a', w1, h1);
    const c2 = getMipScratch('b', w2, h2);
    const ctx1 = c1?.getContext('2d');
    const ctx2 = c2?.getContext('2d');
    if (c1 && c2 && ctx1 && ctx2) {
      ctx1.imageSmoothingEnabled = true;
      ctx1.imageSmoothingQuality = 'high';
      ctx2.imageSmoothingEnabled = true;
      ctx2.imageSmoothingQuality = 'high';
      ctx1.clearRect(0, 0, w1, h1);
      ctx1.drawImage(ctx.canvas, 0, 0, w1, h1);
      ctx2.clearRect(0, 0, w2, h2);
      ctx2.drawImage(c1, 0, 0, w2, h2);
      ctx1.clearRect(0, 0, w1, h1);
      ctx1.drawImage(c2, 0, 0, w1, h1);
      ctx.clearRect(0, 0, bw, bh);
      ctx.drawImage(c1, 0, 0, bw, bh);
    }
  }
  const brightness = Math.max(0, (filters?.brightness ?? 1) * appearance.brightness);
  if (brightness < 0.999) {
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, 1 - brightness)})`;
    ctx.fillRect(0, 0, bw, bh);
  }
  ctx.restore();
}
