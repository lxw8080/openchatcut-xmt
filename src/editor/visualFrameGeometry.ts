import type { AspectFit } from './types';

export interface VisualFrameSize {
  width: number;
  height: number;
}

export interface VisualFrameRect extends VisualFrameSize {
  x: number;
  y: number;
}

const finitePositive = (value: number, fallback: number): number => (
  Number.isFinite(value) && value > 0 ? value : fallback
);

/** The full source frame after object-fit, including cover overflow. */
export function renderedVisualFrameRect(
  canvas: VisualFrameSize,
  source: VisualFrameSize,
  fit: AspectFit,
): VisualFrameRect {
  const canvasWidth = finitePositive(canvas.width, 0);
  const canvasHeight = finitePositive(canvas.height, 0);
  if (!canvasWidth || !canvasHeight) return { x: 0, y: 0, width: 0, height: 0 };
  const sourceWidth = finitePositive(source.width, canvasWidth);
  const sourceHeight = finitePositive(source.height, canvasHeight);
  const scale = fit === 'cover'
    ? Math.max(canvasWidth / sourceWidth, canvasHeight / sourceHeight)
    : Math.min(canvasWidth / sourceWidth, canvasHeight / sourceHeight);
  // Whole composition pixels so Crop Top/Bottom and the orange box step 1px.
  // Unrounded contain of 16:9 on 9:16 is y=656.25, h=607.5 — browsers paint that
  // box on integers while the overlay kept the fractions, so the cut drifted.
  const width = Math.round(sourceWidth * scale);
  const height = Math.round(sourceHeight * scale);
  return {
    x: Math.round((canvasWidth - width) / 2),
    y: Math.round((canvasHeight - height) / 2),
    width,
    height,
  };
}

/**
 * The visible source rectangle inside the composition before clip transforms.
 * `contain` keeps the source aspect; `cover` exposes the canvas-sized crop.
 */
export function visibleVisualFrameRect(
  canvas: VisualFrameSize,
  source: VisualFrameSize,
  fit: AspectFit,
): VisualFrameRect {
  const rendered = renderedVisualFrameRect(canvas, source, fit);
  return fit === 'cover'
    ? { x: 0, y: 0, width: finitePositive(canvas.width, 0), height: finitePositive(canvas.height, 0) }
    : rendered;
}

/**
 * Replaced media inside {@link visibleVisualFrameRect} must preserve its
 * intrinsic aspect ratio: clips without explicit `item.width`/`item.height`
 * (e.g. XMT generated shots) fall back to the full canvas box, where `fill`
 * stretches 16:9 footage vertically into a 9:16 portrait canvas. Keeping
 * `contain` fills the exact box when dimensions match and never distorts when
 * dimensions are absent or mismatched.
 */
export function objectFitInsideVisualFrame(fit: AspectFit): 'cover' | 'contain' {
  return fit === 'cover' ? 'cover' : 'contain';
}

/** CSS normalizes over-large radii too, but resolving here keeps preview/export geometry explicit. */
export function clampVisualBorderRadius(
  borderRadius: number,
  frame: VisualFrameSize,
): number {
  if (!Number.isFinite(borderRadius) || borderRadius <= 0) return 0;
  return Math.min(borderRadius, Math.max(0, Math.floor(Math.min(frame.width, frame.height) / 2)));
}
