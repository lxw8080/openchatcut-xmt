/** Adapt the pinned browser renderer without changing the DOM fallback. */
export function adaptDrawableCanvas(replaceOnce: (before: string, after: string) => void) {
  // VideoFrame takes its own snapshot. Avoid allocating and copying a second
  // full-size canvas for each frame. Keep the isolated canvas for stills
  // and consumers that can hold on to a layer after the frame is submitted.
  replaceOnce('    const pageResponsivenessController = createPageResponsivenessController({',
    '    if (htmlInCanvasContext && !onArtifact && !onFrame) htmlInCanvasContext.snapshotOnly = true;\n    const pageResponsivenessController = createPageResponsivenessController({');
  replaceOnce('  const offscreen = new OffscreenCanvas(scaledWidth, scaledHeight);\n  const offCtx = offscreen.getContext("2d");',
    '  if (htmlInCanvasContext.snapshotOnly) return ctx;\n  const offscreen = new OffscreenCanvas(scaledWidth, scaledHeight);\n  const offCtx = offscreen.getContext("2d");');
  for (const target of ['innerTarget', 'outerTarget']) {
    const applyTransform = target + '.style.transform = transform.toString();';
    replaceOnce(applyTransform, 'if (transform) ' + applyTransform);
  }
  for (const [canvas, target] of [['inner', 'innerTarget'], ['outer', 'outerTarget'], ['layoutCanvas', 'div']]) {
    const append = canvas + '.appendChild(' + target + ');';
    replaceOnce(append, target + '.setAttribute("drawable", "");\n  ' + append);
  }
  // Chrome's drawable canvas API replaced layoutSubtree with content=drawable.
  // Keep the nested pixel probe and the legacy property on older engines.
  for (const canvas of ['outer', 'inner', 'layoutCanvas']) {
    const legacy = canvas + '.layoutSubtree = true;';
    replaceOnce(legacy, legacy + '\n  ' + canvas + '.setAttribute("content", "drawable");');
  }
  replaceOnce('canvas.layoutSubtree === true', 'canvas.layoutSubtree === true || canvas.getAttribute("content") === "drawable"');
  // Accelerated child canvases can disappear from Chrome DOM snapshots even
  // after the pixel probe passes. Keep media on the original compositor.
  replaceOnce('    if (containsUrlMaskImage(element)) {', `    if (document.hidden || element.querySelector("canvas,video,img,iframe")) {
      onHtmlInCanvasLayerOutcome({ native: false, reason: "Native canvas paint unavailable", shouldWarn: false });
    } else if (containsUrlMaskImage(element)) {`);
  // A hidden tab can stop delivering rAF between two nested paints.
  replaceOnce('    await new Promise((resolve) => requestAnimationFrame(() => resolve()));',
    '    await waitForPaint(layoutCanvas);');
  replaceOnce(`  return new Promise((resolve) => {
    layoutCanvas.addEventListener("paint", () => resolve(), { once: true });
    layoutCanvas.requestPaint();
  });`, `  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      layoutCanvas.removeEventListener("paint", painted);
      document.removeEventListener("visibilitychange", unavailable);
    };
    const painted = () => { cleanup(); resolve(); };
    const unavailable = () => { cleanup(); reject(new Error("Native paint unavailable")); };
    const timer = setTimeout(unavailable, 500);
    if (document.hidden) return unavailable();
    layoutCanvas.addEventListener("paint", painted);
    document.addEventListener("visibilitychange", unavailable);
    try { layoutCanvas.requestPaint(); } catch (error) { cleanup(); reject(error); }
  });`);
}
