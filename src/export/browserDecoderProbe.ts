import { withExportProbeDeadline } from './browserExportProbe';

/** Verify the failed source seek before permitting a whole-movie retry. The
 * caller owns/disposes the input; this helper owns every returned sample. */
export async function verifyExportVideoSeek(
  sink: { getSample: (seconds: number) => Promise<{ close: () => void } | null> },
  seconds: number,
  signal?: AbortSignal,
  timeoutMs = 8_000,
): Promise<void> {
  await withExportProbeDeadline(async () => {
    const sample = await sink.getSample(seconds);
    try {
      signal?.throwIfAborted();
      if (!sample) throw new Error(`源视频 ${seconds.toFixed(3)} 秒未能解出画面`);
    } finally { sample?.close(); }
  }, { signal, timeoutMs, code: 'browser_decode_seek_timeout',
    message: `源视频 ${seconds.toFixed(3)} 秒实解验证超时` });
}

// UrlSource normally checks response.ok *after* its retry loop. Reject failed
// GETs inside fetchFn so the same worker retries the same Range and pin. Keep
// the existing URL-bearing errors for variant recovery (404/416) in the host.
export function exportMediaFetch(signal?: AbortSignal): typeof fetch {
  return async (input, init) => {
    signal?.throwIfAborted();
    const request = input instanceof Request ? input : undefined;
    const method = init?.method ?? request?.method ?? 'GET';
    if (method !== 'GET') return fetch(input, init);
    const worker = init?.signal ?? request?.signal;
    const combined = signal && worker && AbortSignal.any ? AbortSignal.any([worker, signal]) : worker ?? signal;
    const response = await fetch(input, { ...init, signal: combined });
    if (response.ok) return response;
    const status = response.status;
    const path = new URL(request?.url ?? String(input), window.location.href);
    const asset = path.pathname.match(/^\/library\/api\/assets\/(\d+)\/stream$/);
    if (asset && (status === 416 || (status === 404 && path.searchParams.has('fp')))) {
      return response;
    }
    void response.body?.cancel().catch(() => {});
    const label = asset ? `素材 ${asset[1]} ` : '导出媒体';
    throw Object.assign(new Error(`${label}读取失败（HTTP ${status}），请检查服务连接后重试`), {
      name: 'ExportMediaHttpError', status,
    });
  };
}
