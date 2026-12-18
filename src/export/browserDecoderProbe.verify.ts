import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';
import { verifyExportVideoSeek } from './browserDecoderProbe';
import { adaptDecoderProbe } from '../../config/xmtDecoderProbe';
import { assertExportMediaReadable } from './exportMediaPlan';

let closed = 0;
const sample = { close: () => { closed++; } };
await verifyExportVideoSeek({ getSample: async (seconds) => { assert.equal(seconds, 15.364); return sample; } }, 15.364);
assert.equal(closed, 1);
await assert.rejects(verifyExportVideoSeek({ getSample: async () => null }, 25.713), /25\.713.*未能解出/);

for (const cancel of [true, false]) {
  const controller = new AbortController();
  let finish!: (value: typeof sample) => void;
  const probe = verifyExportVideoSeek({ getSample: () => new Promise((resolve) => { finish = resolve; }) },
    32, controller.signal, cancel ? 1000 : 5);
  if (cancel) controller.abort();
  await assert.rejects(probe, cancel ? { name: 'AbortError' } : /32\.000.*超时/);
  finish(sample);
  await new Promise((resolve) => setTimeout(resolve, 0));
}
assert.equal(closed, 3, 'late samples must close after cancellation and timeout');

// Validate adaptDecoderProbe against upstream @remotion/media, including preview=null and export Load failed retry.
const upstreamMedia = readFileSync(new URL('../../node_modules/@remotion/media/dist/esm/index.mjs', import.meta.url), 'utf8');
const adaptedMedia = adaptDecoderProbe(upstreamMedia);
await transform(adaptedMedia, { loader: 'js', format: 'esm' });
assert.throws(() => adaptDecoderProbe(adaptedMedia), /命中 0 次/);
const retryStart = adaptedMedia.indexOf('var getRetryDelay =');
const retryCode = adaptedMedia.slice(retryStart, adaptedMedia.indexOf('var getFormatOrNullOrNetworkError', retryStart));
const mockWindow: { __XMT_EXPORTING__?: boolean; __XMT_EXPORT_SIGNAL__?: AbortSignal } = {};
const evalRetryDelay = runInNewContext(`${retryCode}\ngetRetryDelay`, { window: mockWindow }) as (attempts: number, error: unknown) => number | null;
assert.equal(evalRetryDelay(1, new TypeError('Load failed')), null, 'preview must keep upstream zero-retry behavior');
mockWindow.__XMT_EXPORTING__ = true;
assert.equal(evalRetryDelay(1, new TypeError('Load failed')), 0.25, 'iOS Safari Load failed must retry during export');
assert.equal(evalRetryDelay(2, new TypeError('Failed to fetch')), 0.5);
assert.equal(evalRetryDelay(4, new TypeError('The network connection was lost.')), 2);
assert.equal(evalRetryDelay(5, new TypeError('Load failed')), null, 'retries must remain bounded');
assert.equal(evalRetryDelay(1, Object.assign(new Error('cancelled'), { name: 'AbortError' })), null);
const retryAbort = new AbortController();
retryAbort.abort();
mockWindow.__XMT_EXPORT_SIGNAL__ = retryAbort.signal;
assert.equal(evalRetryDelay(1, new TypeError('Load failed')), null, 'aborted export must stop retrying immediately');

// Validate assertExportMediaReadable deduplicates URLs, bounds concurrency to <=4, and retries transient Load failed.
let activeFetches = 0;
let peakFetches = 0;
const fetchCounts = new Map<string, number>();
const snapshot = {
  items: Array.from({ length: 12 }, (_, idx) => ({
    id: `clip-${idx}`,
    kind: 'video',
    src: `/library/api/assets/${100 + (idx % 6)}/stream`,
  })),
};
await assertExportMediaReadable(snapshot, (async (input: RequestInfo | URL) => {
  const url = String(input);
  const count = (fetchCounts.get(url) ?? 0) + 1;
  fetchCounts.set(url, count);
  activeFetches += 1;
  peakFetches = Math.max(peakFetches, activeFetches);
  await new Promise((resolve) => setTimeout(resolve, 10));
  activeFetches -= 1;
  if (url.endsWith('/102/stream') && count === 1) {
    throw new TypeError('Load failed');
  }
  return new Response(new Uint8Array([0]), { status: 206, headers: { 'content-type': 'video/mp4' } });
}) as typeof fetch);
assert.ok(peakFetches <= 4, `expected <=4 concurrent preflight fetches, got ${peakFetches}`);
assert.equal(fetchCounts.size, 6, 'duplicate asset references must be deduplicated');
assert.equal(fetchCounts.get('/library/api/assets/102/stream'), 2, 'transient Load failed must retry once and succeed');
assert.equal(fetchCounts.get('/library/api/assets/100/stream'), 1);

console.log('browserDecoderProbe.verify: OK (exact seek, missing frame, cancellation, timeout, late sample cleanup, UrlSource Load failed retry, preflight throttling)');
