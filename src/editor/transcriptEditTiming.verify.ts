// Transcript/word-edit timing: a word op must never re-time a CONTINUOUS clip, a split
// must partition the transcript in the clip's own coordinate space, and a speed change
// must round-trip to the original cut. Reducer-level, deterministic.
// npx tsx src/editor/transcriptEditTiming.verify.ts
import assert from 'node:assert/strict';
import { reduce } from './reduce';
import { mediaWindowWords } from '../transcript/edit';
import { sourceSpanForSpeed } from './sourceLimit';
import type { TimelineItem, TimelineState } from './types';
import type { TranscriptWord } from '../transcript/types';

const fps = 30;
const words = (n: number): TranscriptWord[] =>
  Array.from({ length: n }, (_, i) => ({ text: `w${i}`, start: i * 1000, end: i * 1000 + 900 }));

const item = (over: Partial<TimelineItem>): TimelineItem => ({
  id: 'v', track: 'V1', startFrame: 0, durationInFrames: 300, kind: 'video',
  name: 'v', src: 'x', ...over,
});
const stateOf = (items: TimelineItem[]): TimelineState => ({
  fps, width: 1920, height: 1080, selectedId: null,
  trackOrder: ['V1', 'A1'],
  tracks: { V1: { kind: 'video' }, A1: { kind: 'audio' } },
  items,
});
const byId = (s: TimelineState, id: string): TimelineItem => s.items.find((it) => it.id === id)!;
const txt = (it: TimelineItem): string => (it.transcript ?? []).map((w) => w.text).join(',');
const captionText = (it: TimelineItem): string =>
  mediaWindowWords(it.transcript ?? [], fps, it).map((w) => w.text).join(',');

{
  const s = stateOf([item({ transcript: [{ text: 'hello', start: 500, end: 900 }, { text: 'world', start: 1000, end: 7900 }] })]);
  const out = reduce(s, { type: 'cleanScript', id: 'v', removeFillers: false });
  assert.equal(byId(out, 'v').durationInFrames, 300, 'video clean_script keeps the clip length');
  assert.equal(byId(out, 'v').srcInFrame ?? 0, 0, 'video srcInFrame untouched');
}
{
  const s = stateOf([item({ transcript: words(10) })]);
  const out = reduce(s, { type: 'cleanScript', id: 'v', removeFillers: true, silenceFrames: 4 });
  assert.equal(byId(out, 'v').durationInFrames, 300, 'video silence cap keeps the clip length');
  assert.equal(byId(out, 'v').silenceFrames, 4, 'the cap itself is still recorded on the clip');
}
{
  const s = stateOf([item({ transcript: words(10) })]);
  const out = reduce(s, { type: 'toggleWord', id: 'v', idx: 2 });
  const v = byId(out, 'v');
  assert.equal(v.durationInFrames, 300, 'video word delete keeps the clip length');
  assert.deepEqual(v.deletedWordIdx, [2], 'the word is still recorded as deleted');
  assert.equal(captionText(v), 'w0,w1,w2,w3,w4,w5,w6,w7,w8,w9');
  assert.equal(byId(reduce(out, { type: 'clearEdits', id: 'v' }), 'v').durationInFrames, 300);
  assert.deepEqual(byId(reduce(out, { type: 'clearEdits', id: 'v' }), 'v').deletedWordIdx, []);
}
{
  const s = stateOf([item({ id: 'a', track: 'A1', kind: 'audio', transcript: words(10) })]);
  assert.equal(byId(reduce(s, { type: 'toggleWord', id: 'a', idx: 2 }), 'a').durationInFrames, 264);
  const cleaned = reduce(stateOf([item({ id: 'a', track: 'A1', kind: 'audio', transcript: words(10) })]),
    { type: 'cleanScript', id: 'a', removeFillers: false, silenceFrames: 4 });
  assert.ok(byId(cleaned, 'a').durationInFrames < 300);
}

{
  const s = reduce(stateOf([item({ transcript: words(10) })]), { type: 'toggleWord', id: 'v', idx: 2 });
  const split = reduce(s, { type: 'split', id: 'v', atFrame: 120, newId: 'v2' });
  const left = byId(split, 'v');
  const right = byId(split, 'v2');
  assert.deepEqual([left.durationInFrames, right.durationInFrames], [120, 180]);
  assert.equal(txt(left), 'w0,w1,w2,w3');
  assert.equal(txt(right), 'w4,w5,w6,w7,w8,w9');
  assert.equal(captionText(left), 'w0,w1,w2,w3');
  assert.equal(captionText(right), 'w4,w5,w6,w7,w8,w9');
  assert.deepEqual(left.deletedWordIdx, [2]);
}
{
  const W: TranscriptWord[] = [
    { text: 'a', start: 0, end: 900 }, { text: 'b', start: 1000, end: 1900 },
    { text: 'c', start: 2000, end: 2900 }, { text: 'd', start: 3000, end: 3900 },
  ];
  const s = reduce(stateOf([item({ id: 'a', track: 'A1', kind: 'audio', durationInFrames: 117, transcript: W })]),
    { type: 'toggleWord', id: 'a', idx: 1 });
  assert.equal(byId(s, 'a').durationInFrames, 84);
  const split = reduce(s, { type: 'split', id: 'a', atFrame: 40, newId: 'a2' });
  assert.equal(txt(byId(split, 'a')), 'a,b,c');
  assert.equal(txt(byId(split, 'a2')), 'd');
  assert.equal(byId(split, 'a2').srcInFrame, 0);
}

{
  let s = stateOf([item({ id: 'a', startFrame: 0, durationInFrames: 90 }), item({ id: 'b', startFrame: 90, durationInFrames: 60 })]);
  const up: number[] = []; for (let i = 21; i <= 80; i++) up.push(i / 20);
  const down: number[] = []; for (let i = 80; i >= 20; i--) down.push(i / 20);
  for (const rate of [...up, ...down]) s = reduce(s, { type: 'setSpeed', id: 'a', rate });
  assert.equal(byId(s, 'a').durationInFrames, 90);
  assert.equal(byId(s, 'a').playbackRate, 1);
  assert.equal(sourceSpanForSpeed(byId(s, 'a')), 90);
  assert.equal(byId(s, 'b').startFrame, 90);
}
{
  let s = stateOf([item({ id: 'a', durationInFrames: 90 }), item({ id: 'b', startFrame: 90, durationInFrames: 60 })]);
  s = reduce(s, { type: 'setSpeed', id: 'a', rate: 4 });
  assert.equal(byId(s, 'a').durationInFrames, 23);
  assert.equal(byId(s, 'a').speedSpan, 90);
  s = reduce(s, { type: 'setSpeed', id: 'a', rate: 1 });
  assert.equal(byId(s, 'a').durationInFrames, 90);
}
{
  let s = stateOf([item({ id: 'a', durationInFrames: 90 })]);
  s = reduce(s, { type: 'setSpeed', id: 'a', rate: 2 });
  assert.equal(byId(s, 'a').durationInFrames, 45);
  s = reduce(s, { type: 'retime', id: 'a', durationInFrames: 30 });
  assert.equal(sourceSpanForSpeed(byId(s, 'a')), 60);
  s = reduce(s, { type: 'setSpeed', id: 'a', rate: 1 });
  assert.equal(byId(s, 'a').durationInFrames, 60);
}
{
  let s = stateOf([item({ id: 'a', durationInFrames: 90, playbackRate: 1.05 })]);
  assert.equal(sourceSpanForSpeed(byId(s, 'a')), 94.5);
  s = reduce(s, { type: 'setSpeed', id: 'a', rate: 0.25 });
  assert.equal(byId(s, 'a').durationInFrames, 378);
}

console.log('transcriptEditTiming.verify: OK');
