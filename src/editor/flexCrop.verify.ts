import assert from 'node:assert/strict';
import { previewTransformPivot, rotatePreviewTransform, uniformScaleAxesPreviewTransform } from '../components/preview/previewTransform';
import { objectFitInsideVisualFrame } from './visualFrameGeometry';
import {
  flexCropClipPath,
  flexCropEdgeMax,
  flexCropFractionToPx,
  flexCropInsetPatch,
  flexCropMergePatch,
  flexCropPxToFraction,
  flexCropRect,
  flexCropRenderPx,
  flexCropVisibleRect,
  compactFlexCrop,
  hasFlexCrop,
  PREVIEW_CROP_MIN_SPAN,
} from './flexCrop';

assert.equal(hasFlexCrop(undefined), false);
assert.equal(hasFlexCrop({ left: 0, right: 0, top: 0, bottom: 0 }), false);
assert.equal(hasFlexCrop({ left: 0.2 }), true);
assert.equal(compactFlexCrop({ left: 0, right: 0, top: 0, bottom: 0 }), undefined);

assert.deepEqual(flexCropInsetPatch(undefined, 'left', 0.25), { crop: { left: 0.25, top: 0, right: 0, bottom: 0 } });
assert.deepEqual(flexCropInsetPatch({ left: 0.25 }, 'left', 0), { crop: undefined });
assert.deepEqual(flexCropInsetPatch({ left: 0.1, right: 0.2 }, 'top', 0.3), {
  crop: { left: 0.1, top: 0.3, right: 0.2, bottom: 0 },
});

assert.equal(flexCropFractionToPx(0.25, 1920), 480);
assert.equal(flexCropPxToFraction(480, 1920), 0.25);
assert.equal(flexCropFractionToPx(flexCropPxToFraction(1, 1920), 1920), 1, '1px round-trips at 1920');
assert.equal(flexCropRenderPx(100 / 1080, 1080), 100, '100px bottom stays 100px on the canvas');
assert.equal(flexCropRenderPx(7 / 1920, 1920), 7);
{
  const stored = compactFlexCrop({ left: 0, right: 0, top: 100 / 1080, bottom: 100 / 1080 });
  assert.ok(stored);
  assert.equal(flexCropRenderPx(stored.top ?? 0, 1080), 100);
  assert.equal(flexCropRenderPx(stored.bottom ?? 0, 1080), 100);
  const path = flexCropClipPath(stored, 1920, 1080);
  assert.ok(path && path.includes('px') && !path.includes('%'));
}
assert.equal(flexCropClipPath({ bottom: 100 / 1920 }, 1080, 1920), 'inset(0px 0px 100px 0px)');
assert.deepEqual(flexCropRect({ bottom: 100 / 1920, left: 40 / 1080 }, 1080, 1920), {
  x: 40, y: 0, width: 1040, height: 1820,
});
{
  const frame = { x: 0, y: 656, width: 1080, height: 608 };
  assert.deepEqual(flexCropVisibleRect({ top: 0.1, bottom: 0.1 }, 1080, 1920, frame), frame);
  const intoPicture = { top: 0.4, bottom: 0.4 };
  const vis = flexCropVisibleRect(intoPicture, 1080, 1920, frame);
  assert.equal(vis.y, 768);
  assert.equal(vis.y + vis.height, 1152);
  assert.equal(vis.y, flexCropRect(intoPicture, 1080, 1920).y);
}
{
  for (let n = 0; n <= 1920; n++) {
    const stored = n === 0 ? undefined : compactFlexCrop({
      left: 0, right: 0, top: flexCropPxToFraction(n, 1920), bottom: 0,
    });
    assert.equal(flexCropFractionToPx(stored?.top ?? 0, 1920), n);
  }
}
assert.deepEqual(flexCropMergePatch({ left: 0.1 }, { right: 0.2 }), {
  crop: { left: 0.1, top: 0, right: 0.2, bottom: 0 },
});
const maxLeft = flexCropEdgeMax({ right: 0.4 }, 'left');
assert.ok(Math.abs(maxLeft - (1 - 0.4 - PREVIEW_CROP_MIN_SPAN)) < 1e-9);
const clampedLeft = flexCropInsetPatch({ right: 0.8 }, 'left', 0.9).crop?.left;
assert.ok(clampedLeft !== undefined && Math.abs(clampedLeft - flexCropEdgeMax({ right: 0.8 }, 'left')) < 1e-6);

// Translated clips (cropped or uncropped) must scale & rotate around their translated transform origin, not canvas center.
{
  const pivot = previewTransformPivot({ width: 1920, height: 1080 }, { x: 25, y: -20 });
  assert.deepEqual(pivot, { x: 1440, y: 324 });
  const grown = uniformScaleAxesPreviewTransform(
    { scaleX: 1, scaleY: 1 },
    pivot,
    { x: pivot.x + 100, y: pivot.y },
    { x: pivot.x + 200, y: pivot.y },
  );
  assert.equal(grown.scale, 2);
  const rotated = rotatePreviewTransform(0, pivot, { x: pivot.x, y: pivot.y - 100 }, { x: pivot.x + 100, y: pivot.y });
  assert.equal(rotated, 90);
}
// Clips without explicit width/height must never stretch (object-fit: fill) inside a portrait canvas.
assert.equal(objectFitInsideVisualFrame('contain'), 'contain');
assert.equal(objectFitInsideVisualFrame('cover'), 'cover');

console.log('flexCrop.verify: ok');
