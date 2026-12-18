import assert from 'node:assert/strict';
import { createFrameCoalescer } from './frameCoalescer';

function fakeFrames() {
  const queued = new Map<number, () => void>();
  let nextHandle = 1;
  return {
    schedule: (callback: () => void) => { queued.set(nextHandle, callback); return nextHandle++; },
    cancel: (handle: number) => { queued.delete(handle); },
    get scheduled() { return queued.size; },
    run() {
      const due = [...queued.values()];
      queued.clear();
      for (const callback of due) callback();
    },
  };
}

{
  const frames = fakeFrames();
  const applied: number[] = [];
  const coalescer = createFrameCoalescer<number>(frames.schedule, frames.cancel);
  for (const x of [10, 20, 30, 40, 50]) coalescer.schedule(x, (v) => applied.push(v));
  assert.equal(frames.scheduled, 1);
  assert.equal(applied.length, 0);
  frames.run();
  assert.deepEqual(applied, [50]);
  assert.equal(coalescer.pending, false);
}

{
  const frames = fakeFrames();
  let latest = 0;
  const coalescer = createFrameCoalescer<number>(frames.schedule, frames.cancel);
  coalescer.schedule(1, () => { latest = 1; });
  coalescer.schedule(2, () => { latest = 2; });
  frames.run();
  assert.equal(latest, 2);
}

{
  const frames = fakeFrames();
  const applied: number[] = [];
  const coalescer = createFrameCoalescer<number>(frames.schedule, frames.cancel);
  coalescer.schedule(99, (v) => applied.push(v));
  coalescer.cancel();
  assert.equal(coalescer.pending, false);
  frames.run();
  assert.equal(applied.length, 0);
}

{
  const frames = fakeFrames();
  const applied: number[] = [];
  const coalescer = createFrameCoalescer<number>(frames.schedule, frames.cancel);
  coalescer.schedule(1, () => { throw new Error('boom'); });
  assert.throws(() => frames.run(), /boom/);
  coalescer.schedule(2, (v) => applied.push(v));
  frames.run();
  assert.deepEqual(applied, [2]);
}

console.log('frameCoalescer.verify: ok');
