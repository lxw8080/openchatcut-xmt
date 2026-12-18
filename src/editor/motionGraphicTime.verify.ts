import assert from 'node:assert/strict';
import { motionGraphicTime, isWindowedMotionGraphic } from './motionGraphicTime';

const parent = { relativeFrom: 4674, durationInFrames: 190 };
const second = motionGraphicTime(parent, { srcInFrame: 160, durationInFrames: 190, designDurationInFrames: 868 })!;
const frameAt = (timelineFrame: number) => timelineFrame - second.relativeFrom;
assert.equal(frameAt(4674), 160);
assert.equal(frameAt(4863), 349);
assert.equal(second.durationInFrames, 868);

const first = motionGraphicTime({ relativeFrom: 4514, durationInFrames: 160 }, { srcInFrame: 0, durationInFrames: 160, designDurationInFrames: 868 })!;
assert.equal(first.relativeFrom, 4514);
assert.equal(first.durationInFrames, 868);

const handled = motionGraphicTime({ relativeFrom: 100, durationInFrames: 200 }, { srcInFrame: 50, durationInFrames: 190, designDurationInFrames: 868 })!;
assert.equal(handled.durationInFrames, 878);

assert.equal(motionGraphicTime(parent, { durationInFrames: 190 }), null);
assert.equal(motionGraphicTime(parent, { srcInFrame: 30, durationInFrames: 190 }), null);
assert.equal(isWindowedMotionGraphic({ kind: 'motion-graphic', designDurationInFrames: 120 }), true);
assert.equal(isWindowedMotionGraphic({ kind: 'motion-graphic' }), false);

console.log('motionGraphicTime.verify: OK');
