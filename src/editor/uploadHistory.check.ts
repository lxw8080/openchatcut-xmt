import assert from 'node:assert/strict';
import { historyReduce, type History } from './reducerHistory';
import { buildCommands } from './storeCommandBuilder';
import type { ProjectDoc, MediaAsset } from './types';

const empty: ProjectDoc = {
  version: 3, activeTimelineId: 'root', assets: [], mediaFolders: [],
  timelines: [{ id: 'root', name: 'Main', order: 0, fps: 30, width: 640, height: 360,
    items: [], selectedId: null, trackOrder: ['V1'], tracks: { V1: { kind: 'video' } } }],
};
const asset: MediaAsset = { id: 'a', name: 'sample', kind: 'video', src: 'blob:pending', durationInFrames: 60 };
const src = '/media/uploads/1.mp4';
function setup() {
  let history: History = { past: [], present: empty, future: [] };
  const commands = buildCommands(action => { history = historyReduce(history, action); }, () => history.present);
  commands.addAsset(asset);
  commands.addMediaItem(asset);
  return { commands, current: () => history };
}

for (const undoCount of [0, 1, 2]) {
  const { commands, current } = setup();
  for (let i = 0; i < undoCount; i++) commands.undo();
  commands.settleMediaUpload(asset.id, { src });
  commands.settleMediaUpload(asset.id, { src, durationInFrames: 60, durationFps: 30 });
  assert.equal(current().past.length, 2 - undoCount);
  assert.equal(current().future.length, undoCount);
  assert.ok(!JSON.stringify(current()).includes('blob:'));
  for (let i = 0; i < undoCount; i++) commands.redo();
  assert.equal(current().present.assets[0]?.src, src);
  assert.equal(current().present.timelines[0]?.items[0]?.src, src);
  commands.relinkMediaAsset(asset.id, { src: '/media/uploads/other.mp4' });
  commands.undo();
  assert.equal(current().present.assets[0]?.src, src);
  commands.undo();
  commands.undo();
  assert.equal(current().present.assets.length, 0);
}

const { commands, current } = setup();
commands.addSolidItem();
commands.undo();
commands.settleMediaUpload(asset.id, null);
assert.ok(!JSON.stringify(current()).includes('blob:'));
commands.redo();
assert.equal(current().present.timelines[0]?.items[0]?.kind, 'solid');
