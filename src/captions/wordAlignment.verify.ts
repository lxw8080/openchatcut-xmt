// Word ↔ index ↔ ref positional alignment under transcriptPlayOrder (speech
// reorder): resolveCaptionWords sorts by timeline start while indices/refs used
// to enumerate in source order — hiding/overriding word N then hit a DIFFERENT
// word. Also covers wordTimelineFrame (word-click seek projection).
// npx tsx src/captions/wordAlignment.verify.ts
import assert from 'node:assert/strict';
import type { TimelineItem } from '../editor/types';
import type { TranscriptWord } from '../transcript/types';
import { keptWordIndices, retimeWords, wordTimelineFrame } from '../transcript/edit';
import { resolveCaptionWordIndices, resolveCaptionWordRefs, resolveCaptionWords } from './resolve';

const fps = 30;
const W: TranscriptWord[] = [
  { id: 'w0', text: 'A', start: 0, end: 1000 },
  { id: 'w1', text: 'B', start: 1000, end: 2000 },
  { id: 'w2', text: 'C', start: 2000, end: 3000 },
  { id: 'w3', text: 'D', start: 3000, end: 4000 },
];
const encodeWordRef = (scope: readonly string[], generationId: string, wordId: string): string =>
  `cw2.${encodeURIComponent(JSON.stringify([...scope, generationId, wordId]))}`;

{
  const playOrder = [2, 3, 0, 1]; // C D A B
  const words = retimeWords(W, new Set(), fps, 0, { playOrder });
  const indices = keptWordIndices(W, new Set(), fps, { playOrder });
  assert.deepEqual(words.map((w) => w.text), ['C', 'D', 'A', 'B'], 'timeline order follows playOrder');
  assert.deepEqual(indices, [2, 3, 0, 1], 'indices are emitted in the SAME timeline order');
  for (let i = 0; i < words.length; i++) {
    assert.equal(words[i]!.text, W[indices[i]!]!.text, `position ${i}: word ↔ source index aligned`);
  }
}

{
  const item = {
    id: 'clip1', track: 'A1', startFrame: 0, durationInFrames: 120, kind: 'audio',
    name: 'vo', src: '/a.mp3', transcript: W, transcriptGenerationId: 'gen1',
    transcriptPlayOrder: [2, 3, 0, 1],
  } as unknown as TimelineItem;
  const captions = { template: 'plain', sourceItemId: 'clip1' } as never;
  const words = resolveCaptionWords(captions, [item], fps);
  const indices = resolveCaptionWordIndices(captions, [item], fps);
  const refs = resolveCaptionWordRefs(captions, [item], fps);
  assert.equal(words.length, 4);
  assert.equal(indices.length, 4);
  assert.equal(refs.length, 4);
  assert.deepEqual(words.map((w) => w.text), ['C', 'D', 'A', 'B']);
  for (let i = 0; i < words.length; i++) {
    const sourceWord = W[indices[i]!]!;
    assert.equal(words[i]!.text, sourceWord.text, `position ${i}: word ↔ index aligned`);
    assert.equal(refs[i], encodeWordRef(['item', 'clip1'], 'gen1', sourceWord.id!),
      `position ${i}: ref encodes the SAME source word`);
  }
}

{
  const item = {
    id: 'clip1', track: 'A1', startFrame: 100, durationInFrames: 60, kind: 'audio',
    name: 'vo', src: '/a.mp3', transcript: W.slice(0, 3), deletedWordIdx: [1],
  } as unknown as TimelineItem;
  assert.equal(wordTimelineFrame(item, W[0]!, fps), 100, 'first word seeks to clip head');
  assert.equal(wordTimelineFrame(item, W[2]!, fps), 130,
    'word after a deletion seeks to its EDITED position');
  assert.equal(wordTimelineFrame(item, W[1]!, fps), 130,
    'deleted word at a cut seeks to the cut point where playback resumes');
  const projected = retimeWords(W.slice(0, 3), new Set([1]), fps, item.startFrame, {});
  assert.equal(Math.round((projected[1]!.start / 1000) * fps), 130, 'seek matches render projection');
}

{
  const base = {
    id: 'v1', track: 'V1', startFrame: 10, durationInFrames: 100, kind: 'video',
    name: 'v', src: '/v.mp4', transcript: W, srcInFrame: 50,
  } as unknown as TimelineItem;
  assert.equal(wordTimelineFrame(base, W[2]!, fps), 20, 'video window offset honored');
  assert.equal(wordTimelineFrame(base, W[0]!, fps), null, 'word before the trim window is not audible');
  const fast = { ...base, playbackRate: 2 } as TimelineItem;
  assert.equal(wordTimelineFrame(fast, { id: 'x', text: 'X', start: (110 / fps) * 1000, end: (140 / fps) * 1000 }, fps), 40,
    'playbackRate compresses the seek target');
}

console.log('wordAlignment.verify: ALL PASSED');
