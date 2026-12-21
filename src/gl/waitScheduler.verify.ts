import assert from 'node:assert/strict';
import { createWaitScheduler, notifyCapturedFrame, pollHiddenRenderChecks, type WaitTimers } from './waitScheduler';

const frames = new Map<number, () => void>();
let id = 0;
const timers: WaitTimers = {
  requestFrame(callback) {
    frames.set(++id, callback);
    return id;
  },
  cancelFrame(key) { frames.delete(key); },
  setTimer() { throw new Error('unexpected timer'); },
  clearTimer() {},
};
const fx = createWaitScheduler(true, timers);
const transition = createWaitScheduler(true, timers);
const preview = createWaitScheduler(false, timers);
const calls: string[] = [];
preview.schedule(() => calls.push('preview'));
fx.schedule(() => {
  calls.push('fx');
  fx.schedule(() => calls.push('ready'));
});
const stale = frames.get(id)!;
transition.schedule(() => calls.push('transition'));

// Hide with rAF already pending. No preview tick and no recursive spin.
pollHiddenRenderChecks();
assert.deepEqual(calls, ['fx', 'transition']);
assert.equal(frames.size, 2);
stale();
pollHiddenRenderChecks();
assert.deepEqual(calls, ['fx', 'transition', 'ready']);
assert.equal(frames.size, 1);

transition.schedule(() => calls.push('cancelled'));
transition.cancel();
fx.schedule(() => calls.push('foreground'));
frames.get(id)!();
pollHiddenRenderChecks();
assert.deepEqual(calls, ['fx', 'transition', 'ready', 'foreground']);
preview.cancel();
assert.equal(frames.size, 0);
console.log('waitScheduler: hidden GL checks, preview isolation, cancellation and foreground resume passed');

fx.schedule(() => calls.push('captured'));
notifyCapturedFrame();
notifyCapturedFrame();
assert.equal(frames.size, 1, 'must leave decoder callback before touching GL');
await Promise.resolve();
assert.equal(frames.size, 0);
assert.equal(calls.filter((s) => s === 'captured').length, 1);
transition.schedule(() => calls.push('stale'));
notifyCapturedFrame();
transition.cancel();
await Promise.resolve();
assert.equal(calls.includes('stale'), false);
