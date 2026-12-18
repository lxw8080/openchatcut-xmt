import type { Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

// xmt：Windows 网页导出的逐素材真实解帧预检，接在 @remotion/media 的 sink 工厂上。
//
// 为什么在这里而不在 src/：解码器是 @remotion/media 在 makeSinks() 里替每个素材
// 构造的（`new VideoSampleSink(videoTrack)`），mediabunny 的 hardwareAcceleration
// 偏好只能在那一行传进去；fork 源码碰不到那一行。丢失版 fork 用脚本手术已构建
// 的分片做同一件事（xmt-1/scripts/patch_editor_export_acceleration.mjs 的旧形态），
// 2026-09-12 重建时一度放弃了它——结果是 Windows 上每一次导出都在开跑前死在
// 「编辑器未提供素材预检入口」，再被上游的 server 回退改写成一条 404。
//
// 这份 transform 只动 @remotion/media 的三处锚点，逐字对照丢失版产物里已在
// 线上跑过的注入还原；mediabunny 本体一个字节不碰（它的解码背压曾被误改过，
// xmt 侧的产物检查会拒绝任何注入痕迹）。锚点漂移一律让构建失败——静默跳过
// 看起来是一次健康的构建，实则悄悄丢了 Windows 的整条防线。
//
// 运行时契约（xmt-1/app/static/js/editor-export-acceleration.js）：
//   window.__XMT_EXPORTING__       导出进行中（浏览器渲染主流程置位）
//   window.__XMT_EXPORT_SIGNAL__   本次导出的 AbortSignal
//   window.__XMT_EXPORT_ACCELERATION__.selectDecoder({ source, signal, probe })
//       硬解真实帧 → 软解真实帧 → DecoderProxyRequiredError，返回 mediabunny 的
//       VideoSinkDecoderOptions（{ hardwareAcceleration }）；同一素材只探一次。
//   globalThis.__XMT_EXPORT_OPEN_SOURCE__(src, signal, failedTimeInSeconds?)
//       prepareProject / recoverDecoder 用它逐素材「真的打开一次」：走与正式
//       渲染完全相同的 sink 工厂，探针作为副作用在里面跑完，随后 dispose。
// 三条纪律：所有平台只在导出中生效（预览传 {}，与上游逐字节相同）；
// 音轨探针只 warn 不否决（视频片段在时间线上一律 volume=0，第五类故障）；
// 探针先问轨道真实起点再取样，不在固定时间点取。

const MEDIA_MODULE = /[\\/]@remotion[\\/]media[\\/]dist[\\/]esm[\\/]index\.mjs$/;

const RETRY_DELAY_ANCHOR = [
  'var getRetryDelay = () => {',
  '  return null;',
  '};',
].join('\n');
const RETRY_DELAY_PATCHED = [
  'var getRetryDelay = (previousAttempts, error) => {',
  '  if (typeof window === "undefined" || !window.__XMT_EXPORTING__) return null;',
  '  if (window.__XMT_EXPORT_SIGNAL__?.aborted || error?.name === "AbortError") return null;',
  '  if (previousAttempts > 4) return null;',
  '  const msg = String(error?.message ?? error ?? "");',
  '  if (/Load failed|Failed to fetch|NetworkError|network error|connection was lost|fetch/i.test(msg)) {',
  '    return Math.min(0.25 * (2 ** (previousAttempts - 1)), 2);',
  '  }',
  '  return null;',
  '};',
].join('\n');

const VIDEO_SINK_ANCHOR = '      const sampleSink = new VideoSampleSink(videoTrack);\n';
const VIDEO_SINK_PATCHED = '      const sampleSink = new VideoSampleSink(videoTrack, await xmtSelectDecoderOptions(src, input, videoTrack));\n';

const AUDIO_SINK_ANCHOR = [
  '      return {',
  '        sampleSink: new AudioSampleSink(audioTrack)',
  '      };',
  '',
].join('\n');
const AUDIO_SINK_PATCHED = [
  '      return {',
  '        sampleSink: new AudioSampleSink(audioTrack),',
  '        // xmt：音频探针要先问这条轨真正从哪儿开始（MP4 音轨不保证从 0 起）。',
  '        xmtFirstTimestamp: () => audioTrack.getFirstTimestamp()',
  '      };',
  '',
].join('\n');

// `// src/get-sink.ts` 这行注释在文件里出现两次（esbuild 把同名模块的注释也带进来），
// 所以锚在 makeSinks 的收尾上：钩子必须紧跟在它之后（要引用 makeSinks 本身）。
const GET_SINK_ANCHOR = '    dispose: () => input.dispose()\n  };\n};\n\n// src/get-sink.ts\n';
const GET_SINK_HEAD = '    xmtInput: input,\n    dispose: () => input.dispose()\n  };\n};\n\n';

const OPEN_SOURCE_BLOCK = `// ── xmt：Windows 导出逐素材真实解帧预检（config/xmtDecoderProbe.ts 构建期注入）──
let xmtDirectProbeInput = null;
async function xmtSelectDecoderOptions(src, input, videoTrack) {
  if (typeof window === "undefined" || !window.__XMT_EXPORTING__) return {};
  const runtime = window.__XMT_EXPORT_ACCELERATION__;
  if (!runtime?.selectDecoder) return {};
  const direct = xmtDirectProbeInput && xmtDirectProbeInput.src === src && xmtDirectProbeInput.input === input
    ? xmtDirectProbeInput : null;
  return runtime.selectDecoder({
    source: src,
    signal: window.__XMT_EXPORT_SIGNAL__,
    probe: async (candidate, probeSignal) => {
      // Fast path during xmtOpenExportSource: reuse the already-opened makeSinks
      // Input + parsed videoTrack for the first candidate so we only open ONE
      // HTTP Range stream and download the MP4 moov atom ONCE per asset.
      // If that candidate fails or times out, later candidates get an isolated probeInput.
      const reuseDirect = Boolean(direct && !direct.used && videoTrack);
      if (reuseDirect) direct.used = true;
      let probeInput = reuseDirect ? input : null;
      let track = reuseDirect ? videoTrack : null;
      if (!probeInput) {
        const probeRetryDelay = (attempts, err) => probeSignal?.aborted ? null : getRetryDelay(attempts, err);
        probeInput = new Input2({ formats: ALL_FORMATS2,
          source: new UrlSource2(src, {
            getRetryDelay: probeRetryDelay,
            parallelism: 1,
            maxCacheSize: 8 * 1024 * 1024,
            requestInit: { signal: probeSignal },
          }) });
      }
      let activeIter = null;
      const abort = () => {
        try { void activeIter?.return?.()?.catch?.(() => {}); } catch {}
        if (!reuseDirect) {
          try { probeInput.dispose(); } catch {}
        }
      };
      probeSignal?.addEventListener('abort', abort, { once: true });
      try {
        probeSignal?.throwIfAborted();
        if (!track) track = await probeInput.getPrimaryVideoTrack();
        if (!track) throw new Error('素材没有视频轨');
        const probeSink = new VideoSampleSink(track, candidate);
        const start = await probeInput.getFirstTimestamp([track]);
        let frames = 0;
        const startedAt = performance.now();
        activeIter = probeSink.samples(start, start + 1);
        for await (const sample of activeIter) {
          try { frames += 1; probeSignal?.throwIfAborted(); }
          finally { sample.close(); }
          if (frames >= 16) break;
        }
        if (!frames) throw new Error("真实解帧探针没有产出画面");
        return { frames, elapsedMs: performance.now() - startedAt };
      } finally {
        probeSignal?.removeEventListener('abort', abort);
        try { void activeIter?.return?.()?.catch?.(() => {}); } catch {}
        if (!reuseDirect) {
          try { probeInput.dispose(); } catch {}
        }
      }
    }
  });
}
async function xmtOpenExportSource(src, signal, timeOrOptions) {
  const opts = timeOrOptions && typeof timeOrOptions === "object" ? timeOrOptions : null;
  const seekTimes = opts
    ? (Array.isArray(opts.seekTimes) ? opts.seekTimes.filter((t) => Number.isFinite(t) && t >= 0) : [])
    : (Number.isFinite(timeOrOptions) && timeOrOptions >= 0 ? [timeOrOptions] : []);
  const checkAudio = opts ? opts.checkAudio !== false : true;
  const hadRoute = typeof window !== "undefined"
    && Boolean(window.__XMT_EXPORT_ACCELERATION__?.hasDecoderRoute?.(src));
  const sinks = makeSinks(src, void 0, void 0, { signal });
  const prevDirect = xmtDirectProbeInput;
  xmtDirectProbeInput = { src, input: sinks.xmtInput ?? null, used: false };
  try {
    const resolved = await sinks.promise;
    if (typeof resolved === "string") throw new Error(\`素材打开失败：\${resolved}（\${src}）\`);
    const video = await resolved.getVideo();
    if (typeof video === "string") throw new Error(\`素材视频轨打开失败：\${video}（\${src}）\`);
    // Validate every requested seek timestamp on the same opened VideoSampleSink
    // so we never re-open the file or re-download moov per cut point.
    for (const seekTime of seekTimes) {
      await verifyExportVideoSeek(video.sampleSink, seekTime, signal);
    }
    if (!checkAudio || (seekTimes.length > 0 && hadRoute)) return;
    const audio = await resolved.getAudio(null);
    if (typeof audio === "string") {
      if (audio !== "no-audio-track") {
        console.warn(\`[export] 素材音轨打开失败：\${audio}（\${src}）——视频片段在时间线上是 volume=0，不阻断导出\`);
      }
      return;
    }
    let start = 0;
    try {
      start = await audio.xmtFirstTimestamp();
    } catch {
      start = 0;
    }
    let sample = null;
    try {
      sample = await audio.sampleSink.getSample(start);
    } catch (error) {
      console.warn(\`[export] 音频探针出错（\${src}）\`, error);
    }
    try {
      if (!sample) console.warn(\`[export] 音频探针在 \${start} 处没有产出采样（\${src}）——不阻断导出\`);
    } finally {
      sample?.close();
    }
  } finally {
    xmtDirectProbeInput = prevDirect;
    sinks.dispose();
  }
}
async function xmtProbeExportAudio(src, signal) {
  const sinks = makeSinks(src, void 0, void 0, { signal });
  let activeIter = null;
  const abort = () => {
    try { void activeIter?.return?.()?.catch?.(() => {}); } catch {}
    try { sinks.dispose(); } catch {}
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const resolved = await sinks.promise;
    if (typeof resolved === "string") throw new Error(\`音频打开失败：\${resolved}（\${src}）\`);
    const audio = await resolved.getAudio(null);
    if (typeof audio === "string") {
      if (audio === "no-audio-track") return { frames: 0, elapsedMs: 0 };
      throw new Error(\`音频轨无法解码：\${audio}（\${src}）\`);
    }
    let start = 0;
    try {
      start = await audio.xmtFirstTimestamp();
    } catch {
      start = 0;
    }
    const startedAt = performance.now();
    let frames = 0;
    const from = Math.max(0, start);
    activeIter = audio.sampleSink.samples(from, from + 0.5);
    for await (const sample of activeIter) {
      try {
        frames += 1;
        signal?.throwIfAborted();
      } finally {
        sample.close();
      }
      if (frames >= 1) break;
    }
    if (!frames) throw new Error(\`音频真实解码探针没有产出采样（\${src}）\`);
    return { frames, elapsedMs: performance.now() - startedAt };
  } finally {
    signal?.removeEventListener("abort", abort);
    try { void activeIter?.return?.()?.catch?.(() => {}); } catch {}
    try { sinks.dispose(); } catch {}
  }
}
if (typeof globalThis !== "undefined") {
  globalThis.__XMT_EXPORT_OPEN_SOURCE__ = xmtOpenExportSource;
  globalThis.__XMT_EXPORT_PROBE_AUDIO__ = xmtProbeExportAudio;
}

`;

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + needle.length)) {
    count += 1;
  }
  return count;
}

function replaceExactlyOnce(code: string, anchor: string, replacement: string, what: string): string {
  const occurrences = countOccurrences(code, anchor);
  if (occurrences !== 1) {
    throw new Error(
      `xmtDecoderProbe：@remotion/media 锚点「${what}」命中 ${occurrences} 次（需要恰好 1 次）。`
      + '上游版本变了——对照丢失版注入重新定位锚点，不要放宽匹配。',
    );
  }
  return code.replace(anchor, replacement);
}

export function adaptDecoderProbe(code: string): string {
  let patched = replaceExactlyOnce(code, RETRY_DELAY_ANCHOR, RETRY_DELAY_PATCHED, 'UrlSource 重试策略');
  patched = replaceExactlyOnce(patched, VIDEO_SINK_ANCHOR, VIDEO_SINK_PATCHED, 'VideoSampleSink 构造');
  patched = replaceExactlyOnce(patched, AUDIO_SINK_ANCHOR, AUDIO_SINK_PATCHED, 'AudioSampleSink 返回');
  patched = replaceExactlyOnce(patched, GET_SINK_ANCHOR, GET_SINK_HEAD + OPEN_SOURCE_BLOCK + '// src/get-sink.ts\n', 'makeSinks 收尾');
  const helper = fileURLToPath(new URL('../src/export/browserDecoderProbe.ts', import.meta.url));
  return `import { verifyExportVideoSeek } from ${JSON.stringify(helper)};\n${patched}`;
}

export function xmtDecoderProbe(): Plugin {
  let applied = false;
  return {
    name: 'xmt-decoder-probe',
    // 只管 build：dev 的依赖预打包不经过 transform，buildEnd 在 dev 关服时也会跑。
    apply: 'build',
    transform(code, id) {
      if (!MEDIA_MODULE.test(id)) return null;
      const patched = adaptDecoderProbe(code);
      applied = true;
      return { code: patched, map: null };
    },
    buildEnd(error) {
      // transform 只对进入模块图的文件调用：@remotion/media 若被裁掉，钩子就
      // 悄悄消失了。这里把「没打上」也变成构建失败——但构建已经因为别的原因
      // 失败时让位，否则这句会顶替掉真正的错误（锚点不匹配时正是如此）。
      if (error) return;
      if (!applied) this.error('xmtDecoderProbe：本次构建没有遇到 @remotion/media/dist/esm/index.mjs，Windows 解码预检钩子未注入。');
    },
  };
}
