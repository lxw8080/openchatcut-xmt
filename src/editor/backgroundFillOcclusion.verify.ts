import assert from 'node:assert/strict';
import {
  BACKGROUND_FILL_DOWNSAMPLE,
  backgroundFillAppearance,
  downsampledBackgroundFillAppearance,
  downsampledBackgroundFillSize,
  isBackgroundFillOccluded,
} from './backgroundFill';
import { drawBlurredCoverToCanvas, supportsCanvas2dFilter } from './backgroundFillCanvas';
import type { TimelineItem } from './types';

function makeVideo(overrides: Partial<TimelineItem> = {}): TimelineItem {
  return {
    id: 'shot-001',
    track: 'V1',
    startFrame: 0,
    durationInFrames: 90,
    name: 'clip',
    kind: 'video',
    src: '/library/api/assets/1/stream',
    backgroundFill: true,
    ...overrides,
  } as TimelineItem;
}

// 1. Portrait 1080x1920 on 1080x1920 (and 1440x2560) portrait canvas -> 100% occluded.
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), true);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1440, canvasH: 2560,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), true);

// 2. Landscape 1920x1080 on 1080x1920 portrait canvas -> NOT occluded (top/bottom blur visible).
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1920, sourceHeight: 1080,
}), false);

// 3. Unknown source dimensions -> never assume occluded.
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10,
}), false);

// 4. Shrink, translate, rotate, borderRadius, crop, fade/opacity, opaqueBackdrop, or GL effect -> NOT occluded.
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ transform: { scale: 0.9 } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ transform: { x: 5 } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ transform: { rotation: 2 } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ transform: { borderRadius: 12 } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ transform: { crop: { top: 0.1 } } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ fadeInFrames: 15 }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 5, sourceWidth: 1080, sourceHeight: 1920,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ fadeInFrames: 15 }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 15, sourceWidth: 1080, sourceHeight: 1920,
}), true);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920, opaqueBackdrop: true,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo(), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920, hasGlEffect: true,
}), false);
assert.equal(isBackgroundFillOccluded({
  item: makeVideo({ filters: { blur: 4 } }), fit: 'contain', canvasW: 1080, canvasH: 1920,
  localFrame: 10, sourceWidth: 1080, sourceHeight: 1920,
}), false, 'foreground blur bleeds transparent edges and must not cull background');

// 5. Downsampled 1/4 blur math matches full-res kernel proportionally.
const full = backgroundFillAppearance(1080, 1920, 50);
const small = downsampledBackgroundFillAppearance(full, BACKGROUND_FILL_DOWNSAMPLE);
assert.equal(small.blurPx, Math.round((full.blurPx / 4) * 100) / 100);
assert.deepEqual(downsampledBackgroundFillSize(1080, 1920), { width: 270, height: 480 });

// 6. Canvas2D filter detection + Safari <= 17 no-filter fallback dims and draws without throwing.
const modernProto = { filter: 'none' };
const modernCtx = Object.assign(Object.create(modernProto), {
  canvas: { width: 270, height: 480 },
  draws: 0,
  fills: [] as string[],
  save() {},
  restore() {},
  clearRect() {},
  drawImage() { this.draws += 1; },
  fillRect() { this.fills.push(String(this.fillStyle)); },
});
assert.equal(supportsCanvas2dFilter(modernCtx as unknown as CanvasRenderingContext2D), true);
drawBlurredCoverToCanvas(modernCtx as unknown as CanvasRenderingContext2D, {} as CanvasImageSource, 1920, 1080, small);
assert.equal(modernCtx.draws, 1);
assert.equal(modernCtx.fills.length, 0);

const legacyProto = {};
const legacyCtx = Object.assign(Object.create(legacyProto), {
  canvas: { width: 270, height: 480 },
  draws: 0,
  fills: [] as string[],
  fillStyle: '',
  imageSmoothingEnabled: false,
  imageSmoothingQuality: 'low',
  save() {},
  restore() {},
  clearRect() {},
  drawImage() { this.draws += 1; },
  fillRect() { this.fills.push(String(this.fillStyle)); },
});
assert.equal(supportsCanvas2dFilter(legacyCtx as unknown as CanvasRenderingContext2D), false);
drawBlurredCoverToCanvas(legacyCtx as unknown as CanvasRenderingContext2D, {} as CanvasImageSource, 1920, 1080, small);
assert.equal(legacyCtx.draws, 1);
assert.equal(legacyCtx.fills.length, 1);
assert.match(legacyCtx.fills[0]!, /^rgba\(0, 0, 0, 0\.28/);

console.log('backgroundFillOcclusion.verify: OK (occlusion culling + 1/4 downsample geometry + Safari fallback)');
