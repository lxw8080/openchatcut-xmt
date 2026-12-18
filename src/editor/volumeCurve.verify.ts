import assert from 'node:assert/strict';
import { clipPeakVolume } from './keyframes';
import { withClipVolume } from './reducerClipActions';
import { continuousAudioPlayerRuns } from './transitionAudio';
import { MAX_ITEM_VOLUME } from './volumeLimits';
import type { TimelineItem } from './types';

const base: TimelineItem = {
  id: 'a1', track: 'A1', startFrame: 0, durationInFrames: 120, kind: 'audio', name: 'vo', src: '/a.wav',
  volume: 1,
  keyframes: { volume: [{ frame: 0, value: 0.5 }, { frame: 60, value: 1.0 }, { frame: 119, value: 0.25 }] },
};

// Scaling up preserves shape and honors XMT 800% ceiling (not upstream's 200%).
assert.equal(clipPeakVolume(base), 1);
const boosted = withClipVolume(base, 4);
assert.equal(boosted.volume, 4);
assert.deepEqual(boosted.keyframes?.volume?.map((k) => k.value), [2, 4, 1]);
assert.equal(clipPeakVolume(boosted), 4);

const maxBoosted = withClipVolume(base, MAX_ITEM_VOLUME);
assert.equal(clipPeakVolume(maxBoosted), MAX_ITEM_VOLUME);

// Muting to 0 then raising restores audible curve instead of staying silent.
const muted = withClipVolume(base, 0);
assert.deepEqual(muted.keyframes?.volume?.map((k) => k.value), [0, 0, 0]);
const restored = withClipVolume(muted, 1.5);
assert.deepEqual(restored.keyframes?.volume?.map((k) => k.value), [1.5, 1.5, 1.5]);

// Short muted clip inside continuous same-source run gets dropped from audio players.
const v1: TimelineItem = { id: 'v1', track: 'V1', startFrame: 0, durationInFrames: 30, kind: 'video', name: 'v', src: '/v.mp4', volume: 1 };
const v2: TimelineItem = { id: 'v2', track: 'V1', startFrame: 30, durationInFrames: 11, kind: 'video', name: 'v', src: '/v.mp4', volume: 0 };
const v3: TimelineItem = { id: 'v3', track: 'V1', startFrame: 41, durationInFrames: 30, kind: 'video', name: 'v', src: '/v.mp4', volume: 1 };
const runs = continuousAudioPlayerRuns([v1, v2, v3]);
assert.deepEqual(runs.map((r) => r.map((x) => x.id)), [['v1'], ['v3']]);

console.log('volumeCurve.verify: OK');
