import { adaptDrawableCanvas } from './xmtDrawableCanvas';
import type { Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

/** Remotion 4.0.509 probes OPFS even for an explicit arraybuffer capability
 * check. Keep codec checks independent, and bound actual output initialization.
 * This adapter is source-backed; never patch node_modules or shipped hashes. */
export function adaptBrowserExportStorage(code: string): string {
  const replaceOnce = (before: string, after: string) => {
    if (code.split(before).length !== 2) throw new Error(`web-renderer storage adapter drift: ${before}`);
    code = code.replace(before, after);
  };
  adaptDrawableCanvas(replaceOnce);
  replaceOnce('const canUseWebFs = await canUseWebFsWriter();',
    'const canUseWebFs = options.outputTarget === "arraybuffer" ? false : await canUseWebFsWriter();');
  replaceOnce('const canUse = fileHandle.createWritable !== undefined;',
    'const canUse = typeof fileHandle.createWritable === "function" && await fileHandle.createWritable().then((w) => Promise.resolve(w.close()).then(() => true), () => false);');
  for (const [name, next] of [
    ['canUseWebFsWriter', '// src/check-webgl-support.ts'],
    ['cleanupStaleOpfsFiles', 'var createWebFsTarget ='],
    ['createWebFsTarget', '// src/render-media-on-web.tsx'],
  ]) {
    const start = `var ${name} = async () => {`;
    replaceOnce(start, `var ${name} = () => withBrowserOutputStorage(async () => {`);
    // Restrict the closing anchor to the function just replaced.
    const offset = code.indexOf(`var ${name} =`);
    const end = code.indexOf(next, offset);
    if (end < 0) throw new Error(`web-renderer storage adapter missing end: ${name}`);
    const block = code.slice(offset, end);
    if (!block.trimEnd().endsWith('};')) throw new Error(`web-renderer storage adapter invalid end: ${name}`);
    const closing = offset + block.lastIndexOf('};');
    code = code.slice(0, closing) + '});' + code.slice(closing + 2);
  }
  const helper = fileURLToPath(new URL('../src/export/browserExportProbe.ts', import.meta.url));
  const scheduler = fileURLToPath(new URL('../src/gl/waitScheduler.ts', import.meta.url));
  // A failed worker drains current waiters once. Future waits must still
  // settle when animation frames are suspended.
  replaceOnce(
    'pendingResolvers.push(resolve);',
    'if (disposed) setTimeout(resolve, intervalMs); else pendingResolvers.push(resolve);',
  );
  // A completed decoder can release the last handle between two screen
  // refreshes. Wake the poll, never resolve the render directly: another
  // effect can take a handle in the same turn. Keep worker and rAF fallbacks.
  replaceOnce(
    'const delayRenderScope = {\n    remotion_renderReady: true,',
    `let ready = true;
  const delayRenderScope = {
    get remotion_renderReady() { return ready; },
    set remotion_renderReady(value) {
      ready = value;
      if (value) this.notifyReady?.();
    },`,
  );
  // The worker must also advance GL readiness, not just poll delayRender.
  // Cancel losing rAF callbacks so a long hidden export cannot accumulate them.
  replaceOnce(
    `const rafTick = new Promise((res) => {
      requestAnimationFrame(() => res());
    });
    const backgroundSafeTick = keepalive ? Promise.race([rafTick, keepalive.waitForTick()]) : rafTick;
    backgroundSafeTick.then(check);`,
    `let frame;
    const rafTick = new Promise((res) => {
      if (keepalive) scope.notifyReady = res;
      frame = requestAnimationFrame(() => res());
    });
    const backgroundSafeTick = keepalive ? Promise.race([rafTick, keepalive.waitForTick()]) : rafTick;
    backgroundSafeTick.then(() => {
      if (keepalive) delete scope.notifyReady;
      cancelAnimationFrame(frame);
      if (keepalive && document.hidden && !signal?.aborted) pollHiddenRenderChecks();
      check();
    }).catch(reject);`,
  );
  // Keep profile negotiation local to the queued render. Remotion forwards
  // options to internalRenderMediaOnWeb; Mediabunny consumes both fields.
  replaceOnce('  hardwareAcceleration,\n  keyframeIntervalInSeconds,',
    '  hardwareAcceleration,\n  xmtEncoder,\n  keyframeIntervalInSeconds,');
  replaceOnce('          hardwareAcceleration,\n          latencyMode: "quality",',
    `          hardwareAcceleration,
          fullCodecString: xmtEncoder?.fullCodecString,
          bitrateMode: xmtEncoder?.bitrateMode,
          latencyMode: "quality",`);
  // Frame-0 sub-stage observability: only fires on init and the first frame so
  // frames 1..N incur zero overhead while 0% stalls pinpoint the exact blocker.
  replaceOnce(
    'const webFsTarget = outputTarget === "web-fs" ? await createWebFsTarget() : null;',
    'globalThis.__XMT_EXPORT_RENDER_PHASE__?.("webfs-start", { outputTarget, useHtmlInCanvas });\n    const webFsTarget = outputTarget === "web-fs" ? await createWebFsTarget() : null;',
  );
  replaceOnce(
    'await waitForRenderReady();\n        if (signal?.aborted) {\n          throw new Error("renderMediaOnWeb() was cancelled");\n        }\n        const videoSampleSource =',
    'globalThis.__XMT_EXPORT_RENDER_PHASE__?.("wait-ready-init", { scope: delayRenderScope });\n        await waitForRenderReady();\n        if (signal?.aborted) {\n          throw new Error("renderMediaOnWeb() was cancelled");\n        }\n        const videoSampleSource =',
  );
  replaceOnce(
    'await outputWithCleanup.output.start();',
    'globalThis.__XMT_EXPORT_RENDER_PHASE__?.("output-start");\n        await outputWithCleanup.output.start();',
  );
  replaceOnce(
    'for (let frame = realFrameRange[0];frame <= realFrameRange[1]; frame++) {\n          if (signal?.aborted) {\n            throw new Error("renderMediaOnWeb() was cancelled");\n          }\n          timeUpdater.current?.update(frame);\n          await waitForRenderReady();',
    'for (let frame = realFrameRange[0];frame <= realFrameRange[1]; frame++) {\n          if (signal?.aborted) {\n            throw new Error("renderMediaOnWeb() was cancelled");\n          }\n          if (frame === realFrameRange[0]) globalThis.__XMT_EXPORT_RENDER_PHASE__?.("frame0-wait-ready", { scope: delayRenderScope });\n          timeUpdater.current?.update(frame);\n          await waitForRenderReady();',
  );
  replaceOnce(
    'const layer = await createLayer({',
    'if (frame === realFrameRange[0]) globalThis.__XMT_EXPORT_RENDER_PHASE__?.("frame0-create-layer");\n            const layer = await createLayer({',
  );
  replaceOnce(
    'const audio = muted ? null : onlyInlineAudio({',
    'if (frame === realFrameRange[0]) globalThis.__XMT_EXPORT_RENDER_PHASE__?.("frame0-audio-mix");\n          const audio = muted ? null : onlyInlineAudio({',
  );
  replaceOnce(
    'await Promise.all(encodingPromises);',
    'if (frame === realFrameRange[0]) globalThis.__XMT_EXPORT_RENDER_PHASE__?.("frame0-encode");\n          await Promise.all(encodingPromises);',
  );
  replaceOnce(
    'progress.encodedFrames++;',
    'progress.encodedFrames++;\n          if (frame === realFrameRange[0]) globalThis.__XMT_EXPORT_RENDER_PHASE__?.("frame0-done");',
  );
  return `import { pollHiddenRenderChecks } from ${JSON.stringify(scheduler)};\nimport { withBrowserOutputStorage } from ${JSON.stringify(helper)};\n${code}`;
}

export function xmtBrowserExportStorage(): Plugin {
  return {
    name: 'xmt-browser-export-storage', enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/@remotion/web-renderer/dist/esm/index.mjs')) return null;
      return { code: adaptBrowserExportStorage(code), map: null };
    },
  };
}
