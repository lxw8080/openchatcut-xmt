// xmt fork 增加 1440p：预设是绝对短边目标，1080 与 2160 之间的一切都会被
// exportResolutionForCanvas 下捕到 1080p —— canvas_size 放大到 2560×1440 的
// 画布在导出时会被静默缩回 1920×1080，导出正好撤销了画布存在的意义。
export const EXPORT_RESOLUTIONS = { '480p': 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160 } as const;
export type ExportResolution = keyof typeof EXPORT_RESOLUTIONS;

export const EXPORT_FPS_OPTIONS = [24, 25, 30, 50, 60] as const;

/**
 * The export rate closest to a timeline's own. A 59.94 or 23.976 timeline
 * (possible through MCP) then exports at 60 or 24 instead of dropping to the
 * 30 fps default; ties go to the higher rate so no frames are merged away.
 */
export function nearestExportFps(timelineFps: number): number {
  if (!Number.isFinite(timelineFps) || timelineFps <= 0) return 30;
  return EXPORT_FPS_OPTIONS.reduce<number>((best, option) => {
    const distance = Math.abs(option - timelineFps);
    const bestDistance = Math.abs(best - timelineFps);
    return distance < bestDistance || (distance === bestDistance && option > best) ? option : best;
  }, EXPORT_FPS_OPTIONS[0]);
}

export const MAX_RENDER_SCALE = 16;
/** Hardware H.264 encoders (NVENC, VideoToolbox, QSV, WebCodecs GPU) cap each dimension at 4096. */
export const H264_HARDWARE_MAX_DIMENSION = 4096;
const SERVER_SCALE_TOLERANCE = 0.1;

interface ExportDimensions {
  width: number;
  height: number;
  scale: number;
}

export interface ServerExportDimensions extends ExportDimensions {
  representable: boolean;
}

interface SafeRenderPlan {
  browser: ExportDimensions;
  server: ServerExportDimensions;
}

const canvasDimension = (value: unknown, fallback: number): number => {
  const dimension = Number(value);
  return Number.isFinite(dimension) && dimension > 0 ? dimension : fallback;
};

function greatestCommonDivisor(a: number, b: number): number {
  let left = Math.abs(a);
  let right = Math.abs(b);
  while (right > 0) {
    const next = left % right;
    left = right;
    right = next;
  }
  return left || 1;
}

function withinHardwareCap(width: number, height: number): boolean {
  return width <= H264_HARDWARE_MAX_DIMENSION && height <= H264_HARDWARE_MAX_DIMENSION;
}

function exactScale(
  width: number,
  height: number,
  candidateWidth: number,
  candidateHeight: number,
  seed: number,
): number | null {
  for (const base of [seed, candidateWidth / width, candidateHeight / height]) {
    for (let nudge = 0; nudge <= 8; nudge += 1) {
      for (const direction of nudge === 0 ? [0] : [1, -1]) {
        const scale = base * (1 + direction * nudge * Number.EPSILON);
        if (width * scale === candidateWidth && height * scale === candidateHeight) return scale;
      }
    }
  }
  return null;
}

function serverRenderPlan(width: number, height: number, targetScale: number): ServerExportDimensions {
  const divisor = greatestCommonDivisor(width, height);
  const unitWidth = width / divisor;
  const unitHeight = height / divisor;
  const ideal = targetScale * divisor;
  let best: ExportDimensions | null = null;
  let bestDistance = Infinity;
  for (let step = Math.max(1, Math.floor(ideal) - 24); step <= Math.ceil(ideal) + 24; step += 1) {
    const candidateWidth = unitWidth * step;
    const candidateHeight = unitHeight * step;
    if (candidateWidth % 2 !== 0 || candidateHeight % 2 !== 0) continue;
    const scale = exactScale(width, height, candidateWidth, candidateHeight, step / divisor);
    if (scale === null || scale > MAX_RENDER_SCALE) continue;
    const distance = Math.abs(scale - targetScale);
    if (best && distance > bestDistance) continue;
    if (best && distance === bestDistance) {
      const bestOnHardware = withinHardwareCap(best.width, best.height);
      const candidateOnHardware = withinHardwareCap(candidateWidth, candidateHeight);
      if (bestOnHardware && !candidateOnHardware) continue;
      if (bestOnHardware === candidateOnHardware && scale < best.scale) continue;
    }
    best = { width: candidateWidth, height: candidateHeight, scale };
    bestDistance = distance;
  }
  if (!best) return { width, height, scale: 1, representable: false };
  return { ...best, representable: bestDistance <= targetScale * SERVER_SCALE_TOLERANCE };
}

function browserRenderPlan(width: number, height: number, targetScale: number): ExportDimensions {
  const baseWidth = Math.max(2, Math.ceil(width * targetScale));
  const baseHeight = Math.max(2, Math.ceil(height * targetScale));
  const nearestWidth = Math.max(2, Math.round(baseWidth / 2) * 2);
  const nearestHeight = Math.max(2, Math.round(baseHeight / 2) * 2);
  let best: ExportDimensions | null = null;
  let bestDistance = Infinity;
  for (let widthOffset = -32; widthOffset <= 32; widthOffset += 2) {
    const candidateWidth = nearestWidth + widthOffset;
    if (candidateWidth < 2) continue;
    for (let heightOffset = -32; heightOffset <= 32; heightOffset += 2) {
      const candidateHeight = nearestHeight + heightOffset;
      if (candidateHeight < 2) continue;
      const lower = Math.max((candidateWidth - 1) / width, (candidateHeight - 1) / height);
      const upper = Math.min(candidateWidth / width, candidateHeight / height);
      if (lower >= upper) continue;
      const scale = targetScale > lower && targetScale < upper ? targetScale : (lower + upper) / 2;
      if (scale > MAX_RENDER_SCALE) continue;
      if (Math.ceil(width * scale) !== candidateWidth || Math.ceil(height * scale) !== candidateHeight) continue;
      const distance = Math.abs(scale - targetScale);
      if (best && distance >= bestDistance) continue;
      best = { width: candidateWidth, height: candidateHeight, scale };
      bestDistance = distance;
    }
  }
  return best ?? { width: baseWidth, height: baseHeight, scale: targetScale };
}

function renderPlan(
  state: { width?: unknown; height?: unknown },
  resolution?: ExportResolution,
): SafeRenderPlan {
  const width = Math.max(2, Math.round(canvasDimension(state.width, 1920)));
  const height = Math.max(2, Math.round(canvasDimension(state.height, 1080)));
  if (!resolution) {
    const native = { width, height, scale: 1 };
    return { browser: native, server: { ...native, representable: true } };
  }
  const targetScale = Math.min(MAX_RENDER_SCALE, EXPORT_RESOLUTIONS[resolution] / Math.min(width, height));
  return {
    browser: browserRenderPlan(width, height, targetScale),
    server: serverRenderPlan(width, height, targetScale),
  };
}

/** Resolution preset -> exact server render scale, based on the shorter canvas side. */
export function exportScale(
  state: { width?: unknown; height?: unknown },
  resolution?: ExportResolution,
): number {
  return renderPlan(state, resolution).server.scale;
}

export function serverScaledExportDimensions(
  state: { width?: unknown; height?: unknown },
  resolution?: ExportResolution,
): ServerExportDimensions {
  return renderPlan(state, resolution).server;
}

export function scaledExportDimensions(
  state: { width?: unknown; height?: unknown },
  resolution?: ExportResolution,
): ExportDimensions {
  const { width, height, scale } = renderPlan(state, resolution).server;
  return { width, height, scale };
}

export function webScaledExportDimensions(
  state: { width?: unknown; height?: unknown },
  resolution?: ExportResolution,
): ExportDimensions {
  return renderPlan(state, resolution).browser;
}
