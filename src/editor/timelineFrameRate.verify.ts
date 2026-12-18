import assert from 'node:assert/strict';
import { CURRENT_PROJECT_VERSION } from '../../shared/project-version';
import { nearestExportFps } from '../export/mediaSettings';
import { historyReduce, projectReduce } from './reduce';
import { makeDraft } from './store';
import {
  FRAME_RATE_LOCKED_REASON,
  projectFrameRateLock,
  TIMELINE_FPS_OPTIONS,
  withProjectFrameRate,
} from './timelineFrameRate';
import type { MediaAsset, ProjectDoc, Timeline, TimelineItem } from './types';

const timeline = (id: string, patch: Partial<Timeline> = {}): Timeline => ({
  id,
  name: id,
  order: 0,
  fps: 30,
  width: 1920,
  height: 1080,
  selectedId: null,
  items: [],
  trackOrder: ['track_v1'],
  tracks: { track_v1: { kind: 'video' } },
  ...patch,
});
const asset = (id: string, kind: MediaAsset['kind'], durationInFrames: number): MediaAsset => ({
  id, name: id, kind, src: `/media/uploads/${id}`, durationInFrames,
});
const project = (timelines: Timeline[], assets: MediaAsset[] = []): ProjectDoc => ({
  version: CURRENT_PROJECT_VERSION,
  assets,
  mediaFolders: [],
  timelines,
  activeTimelineId: timelines[0]!.id,
});
const clip: TimelineItem = {
  id: 'clip', track: 'track_v1', startFrame: 0, durationInFrames: 300, name: 'clip', kind: 'solid', props: { color: '#000' },
};

assert.deepEqual([...TIMELINE_FPS_OPTIONS], [24, 25, 30, 50, 60]);
const blank = project([timeline('tl_1')]);
assert.equal(projectFrameRateLock(blank), null);
const sixty = projectReduce(blank, { type: 'tl.setFps', fps: 60 });
assert.equal(sixty.timelines[0]!.fps, 60);

const pooled = project([timeline('tl_1'), timeline('tl_2', { order: 1 })], [
  asset('footage', 'video', 300),
  asset('still', 'image', 150),
  asset('voice', 'audio', 45),
  asset('graphic', 'motion-graphic', 150),
]);
const pooled60 = projectReduce(pooled, { type: 'tl.setFps', fps: 60 });
assert.deepEqual(pooled60.timelines.map((item) => item.fps), [60, 60]);
assert.deepEqual(pooled60.assets.map((item) => item.durationInFrames), [600, 300, 90, 150]);
const pooled24 = projectReduce(pooled, { type: 'tl.setFps', fps: 24 });
assert.deepEqual(pooled24.assets.map((item) => item.durationInFrames), [240, 120, 36, 150]);

const locked: ProjectDoc[] = [
  project([timeline('tl_1', { items: [clip] })]),
  project([timeline('tl_1'), timeline('tl_2', { order: 1, items: [clip] })]),
  project([timeline('tl_1', { markers: [{ id: 'm', scope: 'project', fromFrame: 30, durationFrames: 0, note: '', color: 'red' }] })]),
  project([timeline('tl_1', {
    trackOrder: ['track_v1', 'track_c1'],
    tracks: { track_v1: { kind: 'video' }, track_c1: { kind: 'caption', captions: { enabled: true } as never } },
  })]),
];
for (const doc of locked) {
  assert.equal(projectFrameRateLock(doc), FRAME_RATE_LOCKED_REASON);
  assert.equal(projectReduce(doc, { type: 'tl.setFps', fps: 60 }), doc);
}
for (const fps of [59.94, 29.97, 120, 0, -30, Number.NaN]) {
  assert.equal(withProjectFrameRate(blank, fps), blank);
}
assert.equal(projectReduce(blank, { type: 'tl.setFps', fps: 30 }), blank);

const history = historyReduce({ past: [], present: blank, future: [] }, { type: 'tl.setFps', fps: 50 });
assert.equal(history.present.timelines[0]!.fps, 50);
assert.equal(historyReduce(history, { type: 'undo' }).present.timelines[0]!.fps, 30);

const draft = makeDraft(blank);
draft.commands.setProjectFps(25);
assert.equal(draft.getDoc().timelines[0]!.fps, 25);
assert.deepEqual(draft.takeActions(), [{ type: 'tl.setFps', fps: 25 }]);

const withSequence = makeDraft(sixty);
withSequence.commands.createTimeline();
assert.deepEqual(withSequence.getDoc().timelines.map((item) => item.fps), [60, 60]);

assert.equal(nearestExportFps(60), 60);
assert.equal(nearestExportFps(60000 / 1001), 60);
assert.equal(nearestExportFps(30000 / 1001), 30);
assert.equal(nearestExportFps(24000 / 1001), 24);
assert.equal(nearestExportFps(25), 25);
assert.equal(nearestExportFps(48), 50);
assert.equal(nearestExportFps(55), 60);
assert.equal(nearestExportFps(120), 60);
assert.equal(nearestExportFps(Number.NaN), 30);

console.log('timelineFrameRate.verify: OK');
