import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';
import { exportMediaFetch, verifyExportVideoSeek } from './browserDecoderProbe';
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
// Test the transformed source factory with a real Mediabunny reader. A 502
// must retry the Range on this input, never appear as an unknown container.
const factoryStart = adaptedMedia.indexOf('var getFormatOrNullOrNetworkError');
const factoryEnd = adaptedMedia.indexOf('let xmtProbeHandoff', factoryStart);
const media = await import('mediabunny');
const makeSinks = runInNewContext(adaptedMedia.slice(factoryStart, factoryEnd) + '\nmakeSinks', {
  window: mockWindow, exportMediaFetch, getRetryDelay: evalRetryDelay, isNetworkError: () => false,
  resolveRequestInit: () => undefined, getMaxSourceCacheSize: () => 1024 * 1024,
  Input2: media.Input, UrlSource2: media.UrlSource, ALL_FORMATS2: media.ALL_FORMATS,
  MATROSKA: media.MATROSKA, WEBM: media.WEBM, rememberActualMatroskaTimestamps: () => null,
});
const originalFetch = globalThis.fetch;
const mediaUrl = 'https://example.org/library/api/assets/7/stream?fp=test';
const requests: string[] = [];
const statuses = [502, 206, 403, 404, 416, 502];
try {
  Object.assign(globalThis, { window: { location: { href: mediaUrl } } });
  globalThis.fetch = async (url, init) => {
    requests.push(String(url) + ' ' + new Headers(init?.headers).get('Range'));
    const status = statuses.shift()!;
    if (status !== 206) return new Response('failed', { status });
    // Minimal valid PCM WAV header and one sample, enough for format detection.
    const data = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000', 'hex');
    return new Response(data, { status, headers: { 'Content-Range': 'bytes 0-45/46' } });
  };
  const read = async () => {
    const sinks = makeSinks(mediaUrl);
    try { return await (await sinks.promise).getVideo(); }
    finally { sinks.dispose(); }
  };
  assert.equal(await read(), 'no-video-track');
  assert.deepEqual(requests, Array(2).fill(mediaUrl + ' bytes=0-'));
  await assert.rejects(read(), /素材 7.*HTTP 403/);
  await assert.rejects(read(), /Error fetching .*fp=test: 404/);
  await assert.rejects(read(), /Error fetching .*fp=test: 416/);
  mockWindow.__XMT_EXPORTING__ = false;
  assert.equal(await read(), 'unknown-container-format', 'preview keeps upstream behavior');
  assert.equal(requests.length, 6);
} finally {
  mockWindow.__XMT_EXPORTING__ = true;
  globalThis.fetch = originalFetch;
  Reflect.deleteProperty(globalThis, 'window');
}
for (const status of [408, 502, 503, 504, 401, 403, 404, 416, 500]) {
  const error = { name: 'ExportMediaHttpError', status };
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => evalRetryDelay(i + 1, error)),
    [408, 502, 503, 504].includes(status) ? [0.5, 1, 2, 4, 4, 4, null] : Array(7).fill(null));
}
const retryAbort = new AbortController();
retryAbort.abort();
mockWindow.__XMT_EXPORT_SIGNAL__ = retryAbort.signal;
assert.equal(evalRetryDelay(1, { name: 'ExportMediaHttpError', status: 502 }), null);
await assert.rejects(exportMediaFetch(retryAbort.signal)(mediaUrl), { name: 'AbortError' });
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

// Validate xmtOpenExportSource single-stream handoff, immediate dispose on hardware timeout, and shouldVerifySeeks skip.
const openBlockStart = adaptedMedia.indexOf('let xmtProbeHandoff = null;');
const openBlockEnd = adaptedMedia.indexOf('if (typeof globalThis !== "undefined") {', openBlockStart);
assert.ok(openBlockStart > 0 && openBlockEnd > openBlockStart, 'missing xmtOpenExportSource block');
const openBlockJs = (await transform(adaptedMedia.slice(openBlockStart, openBlockEnd), { loader: 'js' })).code;
let createdInputs = 0;
let aliveInputs = 0;
let maxConcurrentAliveInputs = 0;
const seekCalls: number[] = [];
let failFirstHardware = false;
class FakeUrlSource { constructor(public src: string, public opts: unknown) {} }
class FakeInput {
  disposed = false;
  constructor() {
    createdInputs += 1;
    aliveInputs += 1;
    maxConcurrentAliveInputs = Math.max(maxConcurrentAliveInputs, aliveInputs);
  }
  async getPrimaryVideoTrack() { return { id: 'v1' }; }
  async getFirstTimestamp() { return 0; }
  async getPrimaryAudioTrack() { return null; }
  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      aliveInputs -= 1;
    }
  }
}
class FakeVideoSampleSink {
  constructor(public track: unknown, public candidate: { hardwareAcceleration?: string }) {}
  async *samples() {
    if (failFirstHardware && this.candidate?.hardwareAcceleration === 'prefer-hardware') {
      failFirstHardware = false;
      throw new Error('hardware decode stalled');
    }
    yield { close() {} };
  }
  async getSample(t: number) {
    seekCalls.push(t);
    return { close() {} };
  }
}
let selectedMode = 'hardware';
const handoffWindow = {
  __XMT_EXPORTING__: true,
  __XMT_EXPORT_ACCELERATION__: {
    hasDecoderRoute: () => false,
    selectDecoder: async ({ probe }: { probe: (c: { hardwareAcceleration: string }, s: AbortSignal) => Promise<unknown> }) => {
      try {
        await probe({ hardwareAcceleration: 'prefer-hardware' }, new AbortController().signal);
        selectedMode = 'hardware';
        return { hardwareAcceleration: 'prefer-hardware' };
      } catch {
        assert.equal(aliveInputs, 0, 'failed hardware probe must dispose its Input BEFORE software probe starts');
        await probe({ hardwareAcceleration: 'prefer-software' }, new AbortController().signal);
        selectedMode = 'software';
        return { hardwareAcceleration: 'prefer-software' };
      }
    },
  },
};
const evalOpenSource = runInNewContext(
  `${openBlockJs}\nxmtOpenExportSource`,
  {
    window: handoffWindow,
    AbortController,
    performance,
    console,
    ALL_FORMATS2: [],
    UrlSource2: FakeUrlSource,
    Input2: FakeInput,
    VideoSampleSink: FakeVideoSampleSink,
    AudioSampleSink: class {},
    makeSinks: () => { throw new Error('makeSinks must not be called when handoff succeeds'); },
    getRetryDelay: () => null,
    exportMediaFetch,
    verifyExportVideoSeek,
  },
) as (src: string, signal?: AbortSignal, opts?: unknown) => Promise<{ seeksVerified: boolean }>;

// Happy path: 1 Input opened total for 16-frame probe + 2 cut-point seeks, 0 leaked after return.
const res1 = await evalOpenSource('/library/api/assets/1/stream?fp=v1', new AbortController().signal, {
  seekTimes: [4.5, 12.25],
  checkAudio: false,
  shouldVerifySeeks: () => selectedMode === 'hardware',
});
assert.equal(res1.seeksVerified, true);
assert.equal(createdInputs, 1, 'hardware happy path must open only ONE Input');
assert.deepEqual(seekCalls, [4.5, 12.25]);
assert.equal(aliveInputs, 0, 'handoff Input must be disposed on exit');

// Software fallback path: failed hardware Input disposed before software Input opens, and raw seeks skipped when shouldVerifySeeks returns false.
createdInputs = 0;
maxConcurrentAliveInputs = 0;
seekCalls.length = 0;
failFirstHardware = true;
const res2 = await evalOpenSource('/library/api/assets/2/stream?fp=v1', new AbortController().signal, {
  seekTimes: [18.0, 42.0],
  checkAudio: false,
  shouldVerifySeeks: () => selectedMode === 'hardware',
});
assert.equal(res2.seeksVerified, false, 'seeks must be deferred until after device.prepare transcode');
assert.equal(createdInputs, 2);
assert.equal(maxConcurrentAliveInputs, 1, 'two Inputs must never stay alive concurrently across candidates');
assert.deepEqual(seekCalls, []);
assert.equal(aliveInputs, 0);

console.log('browserDecoderProbe.verify: OK (exact seek, missing frame, cancellation, timeout, late sample cleanup, UrlSource Load failed retry, preflight throttling, single-stream handoff & dispose)');
