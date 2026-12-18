// Split-with-reorder + word-restore verification.
// npx tsx src/editor/transcriptSplitRestore.verify.ts
import assert from 'node:assert/strict';
import { reduce } from './reduce';
import { keptSegments } from '../transcript/edit';
import type { TimelineItem, TimelineState } from './types';
import type { TranscriptWord } from '../transcript/types';

const fps = 30;
const words = (n: number): TranscriptWord[] =>
  Array.from({ length: n }, (_, i) => ({ text: `w${i}`, start: i * 1000, end: i * 1000 + 900 }));

const item = (over: Partial<TimelineItem>): TimelineItem => ({
  id: 'a', track: 'A1', startFrame: 0, durationInFrames: 297, kind: 'audio',
  name: 'a', src: 'x', ...over,
});
const stateOf = (items: TimelineItem[]): TimelineState => ({
  fps, width: 1920, height: 1080, selectedId: null,
  trackOrder: ['V1', 'A1'],
  tracks: { V1: { kind: 'video' }, A1: { kind: 'audio' } },
  items,
});
const byId = (s: TimelineState, id: string): TimelineItem => s.items.find((it) => it.id === id)!;
const txt = (it: TimelineItem): string => (it.transcript ?? []).map((w) => w.text).join(',');

const renderedSpans = (it: TimelineItem): string =>
  keptSegments(it.transcript ?? [], new Set(it.deletedWordIdx ?? []), fps, 0,
    {
      playOrder: it.transcriptPlayOrder,
      maxGapFrames: it.silenceFrames,
      gapCapsMs: it.gapCapsMs,
      window: { startFrame: it.srcInFrame ?? 0, durFrames: it.durationInFrames },
    })
    .map((seg) => `${seg.srcStartFrame}-${seg.srcEndFrame}`).join(' ');

{
  const s = stateOf([item({ durationInFrames: 291, transcript: words(10), transcriptPlayOrder: [5, 6, 7, 0, 1, 2, 3, 4, 8, 9] })]);
  const out = reduce(s, { type: 'split', id: 'a', atFrame: 120, newId: 'a2' });
  const left = byId(out, 'a');
  const right = byId(out, 'a2');
  assert.deepEqual([left.durationInFrames, right.durationInFrames], [120, 171]);
  assert.equal(left.durationInFrames + right.durationInFrames, 291);
  assert.equal(renderedSpans(left), '150-237 0-33');
  assert.equal(renderedSpans(right), '33-147 240-297');
  assert.deepEqual(left.transcriptPlayOrder, [5, 6, 7, 0, 1]);
  assert.deepEqual(right.transcriptPlayOrder, [0, 1, 2, 3, 7, 8]);
}
{
  const s = stateOf([item({ durationInFrames: 291, transcript: words(10), transcriptPlayOrder: [5, 6, 7, 0, 1, 2, 3, 4, 8, 9] })]);
  const out = reduce(s, { type: 'split', id: 'a', atFrame: 87, newId: 'a2' });
  assert.equal(renderedSpans(byId(out, 'a')), '150-237');
  assert.equal(renderedSpans(byId(out, 'a2')), '0-147 240-297');
  assert.deepEqual(byId(out, 'a').transcriptPlayOrder, [5, 6, 7]);
  assert.equal(byId(out, 'a').srcInFrame, 0);
}
{
  const s = stateOf([item({ durationInFrames: 291, transcript: words(10), transcriptPlayOrder: [5, 6, 7, 0, 1, 2, 3, 4, 8, 9] })]);
  const out = reduce(s, { type: 'split', id: 'a', atFrame: 234, newId: 'a2' });
  assert.equal(renderedSpans(byId(out, 'a')), '150-237 0-147');
  assert.equal(renderedSpans(byId(out, 'a2')), '240-297');
  assert.equal(byId(out, 'a2').transcriptPlayOrder, undefined);
  assert.equal(byId(out, 'a2').srcInFrame, 0);
}
{
  const s = stateOf([item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) })]);
  const out = reduce(s, { type: 'split', id: 'a', atFrame: 120, newId: 'a2' });
  assert.deepEqual([byId(out, 'a').durationInFrames, byId(out, 'a2').durationInFrames], [120, 150]);
  assert.equal(txt(byId(out, 'a')), 'w0,w1,w2,w3,w4');
  assert.deepEqual(byId(out, 'a').deletedWordIdx, [0]);
  assert.equal(txt(byId(out, 'a2')), 'w5,w6,w7,w8,w9');
  assert.deepEqual(byId(out, 'a2').deletedWordIdx, []);
  assert.equal(byId(out, 'a2').srcInFrame, 0);
}
{
  const s = stateOf([item({ durationInFrames: 291, transcript: words(10), transcriptPlayOrder: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] })]);
  const out = reduce(s, { type: 'split', id: 'a', atFrame: 120, newId: 'a2' });
  assert.equal(renderedSpans(byId(out, 'a')), '0-117');
  assert.equal(renderedSpans(byId(out, 'a2')), '120-291');
}
{
  const a = item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 270, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const s = stateOf([a, b]);
  const out = reduce(s, { type: 'toggleWord', id: 'a', idx: 0 });
  assert.notEqual(out, s);
  assert.equal(byId(out, 'a').durationInFrames, 297);
  assert.deepEqual(byId(out, 'a').deletedWordIdx, []);
  assert.equal(byId(out, 'b').startFrame, 297);
}
{
  const a = item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 400, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const out = reduce(stateOf([a, b]), { type: 'toggleWord', id: 'a', idx: 0 });
  assert.equal(byId(out, 'a').durationInFrames, 297);
  assert.equal(byId(out, 'b').startFrame, 400);
}
{
  const a = item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 280, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const c = { ...item({ id: 'c', startFrame: 400, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const out = reduce(stateOf([a, b, c]), { type: 'toggleWord', id: 'a', idx: 0 });
  assert.equal(byId(out, 'a').durationInFrames, 297);
  assert.equal(byId(out, 'b').startFrame, 307);
  assert.equal(byId(out, 'c').startFrame, 400);
}
{
  const a = item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 270, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const out = reduce(stateOf([a, b]), { type: 'clearEdits', id: 'a' });
  assert.equal(byId(out, 'a').durationInFrames, 297);
  assert.equal(byId(out, 'b').startFrame, 297);
}
{
  const a = item({ durationInFrames: 297, transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 297, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const out = reduce(stateOf([a, b]), { type: 'toggleWord', id: 'a', idx: 0 });
  assert.equal(byId(out, 'a').durationInFrames, 267);
  assert.equal(byId(out, 'b').startFrame, 297);
}
// Contiguous chain of followers must cascade-push so overlap guard does not reject the word restore.
{
  const a = item({ durationInFrames: 270, deletedWordIdx: [0], transcript: words(10) });
  const b = { ...item({ id: 'b', startFrame: 270, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const c = { ...item({ id: 'c', startFrame: 330, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const d = { ...item({ id: 'd', startFrame: 500, durationInFrames: 60 }), transcript: undefined, deletedWordIdx: undefined };
  const s = stateOf([a, b, c, d]);
  const out = reduce(s, { type: 'toggleWord', id: 'a', idx: 0 });
  assert.notEqual(out, s);
  assert.equal(byId(out, 'a').durationInFrames, 297);
  assert.equal(byId(out, 'b').startFrame, 297);
  assert.equal(byId(out, 'c').startFrame, 357);
  assert.equal(byId(out, 'd').startFrame, 500);
}

console.log('transcriptSplitRestore.verify: OK');
