// Re-check scheduling for GL previews waiting on media (a video frame, an image, a .cube LUT).
//
// Waiting used to re-check every animation frame until the media was ready. Media that never becomes ready
// (an offline file, a LUT that never settles) then kept a 60 fps loop running for as long as the clip stayed
// under the playhead, paused or not. Now the first WAIT_FAST_CHECKS re-checks still run every frame, so
// normal loading shows without delay, and later ones every WAIT_SLOW_MS. An export render (`blocking`) keeps
// checking every frame: it holds the render until ready, so a slower check would only slow the export.

export const WAIT_FAST_CHECKS = 30;
export const WAIT_SLOW_MS = 250;

export interface WaitTimers {
  requestFrame: (callback: () => void) => number;
  cancelFrame: (id: number) => void;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
}

const browserTimers: WaitTimers = {
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface WaitScheduler {
  /** Run `callback` at the next re-check. Only one re-check is pending at a time. */
  schedule: (callback: () => void) => void;
  cancel: () => void;
}

// Both ClipFx and GlTransition hold a delayRender handle until their media is
// ready. The web renderer already polls those handles on a worker clock. Reuse
// that clock when Chrome suspends rAF, including a frame queued before hiding.
const pendingRenderChecks = new Set<() => void>();

// Notify only after copying the borrowed frame and leaving the decoder
// callback. The GL check itself verifies the frame key and both inputs.
export function notifyCapturedFrame() {
  if (pendingRenderChecks.size) queueMicrotask(pollHiddenRenderChecks);
}

export function pollHiddenRenderChecks() {
  // A check can enqueue its successor. Run it only on the next tick.
  for (const check of [...pendingRenderChecks]) {
    if (pendingRenderChecks.has(check)) check();
  }
}

export function createWaitScheduler(blocking: boolean, timers: WaitTimers = browserTimers): WaitScheduler {
  let checks = 0;
  let frame = 0;
  let timer: unknown = null;
  let pending: (() => void) | null = null;
  const cancel = () => {
    if (pending) pendingRenderChecks.delete(pending);
    pending = null;
    if (frame) timers.cancelFrame(frame);
    if (timer !== null) timers.clearTimer(timer);
    frame = 0;
    timer = null;
  };
  return {
    schedule(callback) {
      cancel();
      checks += 1;
      if (blocking || checks <= WAIT_FAST_CHECKS) {
        const run = () => {
          if (pending !== run) return;
          cancel();
          callback();
        };
        pending = run;
        if (blocking) pendingRenderChecks.add(run);
        frame = timers.requestFrame(run);
      } else {
        timer = timers.setTimer(() => { timer = null; callback(); }, WAIT_SLOW_MS);
      }
    },
    cancel,
  };
}
