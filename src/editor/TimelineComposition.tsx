import { StaticMgMeasure } from './StaticMgMeasure';
import { mgLayoutEnabled } from './mgLayoutGeometry';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame, useRemotionEnvironment } from 'remotion';
import { CaptionsLayer } from '../captions/CaptionsLayer';
import { GlTransition } from '../gl/GlTransition';
import { ALL_FX, registerCustomFx } from '../gl/fx/effects';
import { selectTransitionPreviewAdapter, staticEffectPreviewStatus, staticPreviewFallbackStatus } from '../gl/previewAdapter';
import type { SelectedPreviewStatus, SelectedPreviewStatusListener } from '../gl/previewAdapter';
import { captionsHiddenForRender, captionTrackEntries, CSS_TRANSITION_TYPES, defaultTrackId, isAudioTransition, isRasterMediaKind, isVisualItemKind, timelineTrackIds, trackKind } from './types';
import { previewTextEditFields } from '../components/preview/previewTextEdit';
import { isXmtBackdrop, isXmtGraphicCard } from '../xmt/clipMeta';
import type { AspectFit, CssTransitionType, GlslTransitionType, ProjectDoc, Timeline, TimelineItem, TimelineState, TransitionDirection } from './types';
import { sourceFrameAt } from './sourceLimit';
import { nestedSequenceFrom, resolveTimelineRenderPlan, SequenceGraphError, type SequenceGraphLimits } from './sequenceGraph';
import { PreviewTransitionIn } from './transitionPreview.tsx';
import { previewTransitionType } from './transitionPreview';
import { TimelineReadinessGate } from './TimelineReadinessGate';
import { timelineReadinessKey } from './timelineReadinessKey';
import { isBackgroundFillActive, isBackgroundFillOccluded } from './backgroundFill';
import { ClipWrapper } from './TimelineClipWrapper';
import { GlTransitionVisibility } from './GlTransitionVisibility';
import { updateReadyGlWindows } from './glTransitionVisibilityState';
import { AudioClip, BackgroundFillLayer, ContinuousVideoAudio, drawDownsampledBackgroundFill, MediaFill, SharedBackgroundFillCanvas, SharedVideoVisualGroup, VisualClipSurface } from './TimelineMediaLayer';
import { firstGlEffect } from '../gl/clipEffects';
import { continuousVideoAudioGroups, shareableVisualItem } from './transitionAudio';
import { timelineItemAssetId } from './mediaAssetUsage';
import { ItemLayer, SolidLayer, TextLayer, WatermarkLayer } from './TimelineGraphicLayers';
import { isServerVideoDecoder, ServerVideoDecoderContext, type ServerVideoDecoder } from './serverVideoDecoder';

const GRID = '#000000';

function NestedSequenceLayer({ item, project, parentWidth, parentHeight, fit, frameOffset, browserRenderer, sequenceLimits, muted, mobilePreview = false, measure = false }: {
  item: TimelineItem;
  project?: ProjectDoc;
  parentWidth: number;
  parentHeight: number;
  fit: AspectFit;
  frameOffset: number;
  browserRenderer: boolean;
  sequenceLimits?: SequenceGraphLimits;
  muted: boolean;
  mobilePreview?: boolean;
  measure?: boolean;
}) {
  const parentFrame = useCurrentFrame();
  const localFrame = parentFrame + frameOffset;
  const resolved = useMemo(() => {
    if (!project || !item.timelineId) return null;
    const child = project.timelines.find((timeline) => timeline.id === item.timelineId);
    return child ? {
      child,
      durationInFrames: resolveTimelineRenderPlan(project, child.id, sequenceLimits).durationInFrames,
    } : null;
  }, [item.timelineId, project, sequenceLimits]);
  if (!resolved) {
    throw new SequenceGraphError({
      code: 'SEQUENCE_TIMELINE_MISSING',
      itemId: item.id,
      referencedTimelineId: item.timelineId,
      path: [item.timelineId ?? ''],
    });
  }
  const { child, durationInFrames: childDuration } = resolved;
  const staticProject = measure && project ? { ...project, timelines: project.timelines.map(t => ({ ...t, transitions: [], items: t.items.map(i => ({
    ...i, keyframes: undefined, fadeInFrames: 0, fadeOutFrames: 0,
    props: { ...i.props, motion: 'none', events: [] },
  })) })) } : undefined;
  const staticChild = staticProject?.timelines.find(t => t.id === child.id);
  const sourceFrame = Math.min(childDuration - 1, sourceFrameAt(item, localFrame));
  const dynamicFrom = nestedSequenceFrom(parentFrame, sourceFrame);
  const scale = item.sequenceFit === 'native' ? 1 : fit === 'cover'
    ? Math.max(parentWidth / child.width, parentHeight / child.height)
    : Math.min(parentWidth / child.width, parentHeight / child.height);
  return (
    <>
    {measure && staticChild && <StaticMgMeasure id={item.id} width={parentWidth} height={parentHeight}>
      <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ width: child.width, height: child.height, position: 'relative', flexShrink: 0, transform: `scale(${scale})` }}>
          <TimelineContent state={staticChild} project={staticProject} transparent forceMuted />
        </div>
      </AbsoluteFill>
    </StaticMgMeasure>}
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', overflow: 'hidden' }}>
      <div style={{ width: child.width, height: child.height, position: 'relative', flexShrink: 0, transform: `scale(${scale})` }}>
        <Sequence from={dynamicFrom} durationInFrames={childDuration} layout="none">
          <TimelineContent
            state={child}
            project={project}
            timelineId={child.id}
            transparent
            browserRenderer={browserRenderer}
            sequenceLimits={sequenceLimits}
            forceMuted={muted}
            mobilePreview={mobilePreview}
          />
        </Sequence>
      </div>
    </AbsoluteFill>
    </>
  );
}


// Renders the ENTIRE timeline. Visual tracks composite bottom-up: V1 then V2 on
// top. Audio items (A1/A2) play via <Audio> and produce no picture.
export type TimelineCompositionProps = Record<string, unknown> & {
  state: TimelineState;
  project?: ProjectDoc;
  timelineId?: string;
  sequenceLimits?: SequenceGraphLimits;
  /** Mute all descendant audio when a containing sequence track is muted. */
  forceMuted?: boolean;
  transparent?: boolean;
  /** Use @remotion/media so @remotion/web-renderer can decode media via WebCodecs. */
  browserRenderer?: boolean;
  /** Headless server render only (set by remotion/render.mjs): the video frame decoder. */
  serverVideoDecoder?: ServerVideoDecoder;
  /** Keep every mobile preview media element within the active frame, not its two-second pre-roll. */
  mobilePreview?: boolean;
  /** The selected clip is the Player's explicit full-fidelity GL preview target. */
  selectedItemId?: string | null;
  onSelectedPreviewStatus?: SelectedPreviewStatusListener;
};

function SelectedPreviewStatusReporter({ status, listener }: {
  status: SelectedPreviewStatus;
  listener?: SelectedPreviewStatusListener;
}) {
  useEffect(() => {
    if (!listener) return undefined;
    const snapshot = {
      kind: status.kind,
      targetId: status.targetId,
      adapter: status.adapter,
      phase: status.phase,
      fallbackReason: status.fallbackReason,
    };
    listener(snapshot);
    return () => listener({ ...snapshot, phase: 'inactive' });
  }, [listener, status.kind, status.targetId, status.adapter, status.phase, status.fallbackReason]);
  return null;
}

function VisualMediaSlot({
  item,
  frameOffset,
  fit,
  fillBackground,
  opaqueBackdrop,
  hiddenByCaptions,
  muted,
  groupedAudio,
  gainAt,
  canvasW,
  canvasH,
  browserRenderer,
  onPreviewStatus,
}: {
  item: TimelineItem;
  frameOffset: number;
  fit: AspectFit;
  fillBackground: boolean;
  opaqueBackdrop: boolean;
  hiddenByCaptions: boolean;
  muted: boolean;
  groupedAudio: boolean;
  gainAt: (frame: number) => number;
  canvasW: number;
  canvasH: number;
  browserRenderer: boolean;
  onPreviewStatus?: SelectedPreviewStatusListener;
}) {
  const localFrame = useCurrentFrame() + frameOffset;
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawArgsRef = useRef({ item, canvasW, canvasH });
  drawArgsRef.current = { item, canvasW, canvasH };
  const hasGlEffect = !!firstGlEffect(item);
  const foregroundFit: AspectFit = fillBackground ? 'contain' : fit;
  const occluded = fillBackground && !opaqueBackdrop && isBackgroundFillOccluded({
    item,
    fit: foregroundFit,
    canvasW,
    canvasH,
    localFrame,
    sourceWidth: item.width,
    sourceHeight: item.height,
    opaqueBackdrop,
    hasGlEffect,
  });
  const needsBackground = (fillBackground || opaqueBackdrop) && !occluded;
  const shareForegroundFrame = needsBackground && browserRenderer && item.kind === 'video' && !hasGlEffect;
  const handleVideoFrame = useCallback((frameSource: CanvasImageSource) => {
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const current = drawArgsRef.current;
    drawDownsampledBackgroundFill(canvas, frameSource, current.item, current.canvasW, current.canvasH);
  }, []);
  return (
    <>
      {needsBackground && (shareForegroundFrame
        ? <SharedBackgroundFillCanvas canvasRef={bgCanvasRef} item={item} frameOffset={frameOffset}
            canvasW={canvasW} canvasH={canvasH} opaqueBackdrop={opaqueBackdrop} />
        : <BackgroundFillLayer item={item} frameOffset={frameOffset} canvasW={canvasW}
            canvasH={canvasH} browserRenderer={browserRenderer} opaqueBackdrop={opaqueBackdrop} />)}
      <ClipWrapper item={item} frameOffset={frameOffset} hiddenByCaptions={hiddenByCaptions}>
        {(borderRadius) => (
          <MediaFill item={item} frameOffset={frameOffset} fit={foregroundFit}
            muted={muted} groupedAudio={groupedAudio}
            gainAt={gainAt} canvasW={canvasW} canvasH={canvasH}
            borderRadius={borderRadius} browserRenderer={browserRenderer}
            onVideoFrame={shareForegroundFrame ? handleVideoFrame : undefined}
            onPreviewStatus={onPreviewStatus} />
        )}
      </ClipWrapper>
    </>
  );
}

function TimelineContent({ state, project, transparent, browserRenderer = false, selectedItemId, onSelectedPreviewStatus, sequenceLimits, forceMuted = false, mobilePreview = false }: TimelineCompositionProps) {
  const [readyGlWindows, setReadyGlWindows] = useState<Set<string>>(() => new Set());
  const setGlWindowReady = useCallback((key: string, ready: boolean) => {
    setReadyGlWindows((current) => updateReadyGlWindows(current, key, ready));
  }, []);
  // Non-built-in fx (plugin/submit_shader)def is self-contained with state: synchronously registered into ALL_FX before rendering,
  // The first frame of the subcomponent (MediaFill's firstGlEffect route) is parsed - a fresh browser with headless export
  // There is no memory registry, it all depends on this. Idempotism is guarded; rendering external registries is the only deliberate exception here.
  if (state.fxDefs) {
    for (const def of Object.values(state.fxDefs)) if (!(def.id in ALL_FX)) registerCustomFx(def);
  }
  const isHidden = (t: TimelineItem['track']) => state.tracks?.[t]?.hidden ?? false;
  const isMuted = (t: TimelineItem['track']) => forceMuted || (state.tracks?.[t]?.muted ?? false);
  const trackIds = timelineTrackIds(state);
  const visualTracks = trackIds.filter((id) => trackKind(state, id) === 'video');
  // hidden track = fully disabled (no picture, no sound)
  const visual = state.items.filter((it) => isVisualItemKind(it.kind) && visualTracks.includes(it.track) && !isHidden(it.track));
  // Paint visual bottom-to-top. Timeline rows are stored top-to-bottom.
  const ordered = [...visual].sort((a, b) => a.track === b.track
    ? a.startFrame - b.startFrame
    : visualTracks.indexOf(b.track) - visualTracks.indexOf(a.track));
  const audio = state.items.filter((it) => it.kind === 'audio' && it.src && !isHidden(it.track));
  const captionEntries = captionTrackEntries(state);
  const anchorRanges = state.items.filter((item) => state.tracks?.[item.track]?.role === 'anchor'
    && !isHidden(item.track) && !isMuted(item.track) && !!item.src)
    .map((item) => [item.startFrame, item.startFrame + item.durationInFrames] as const);
  const duckGain = (track: TimelineItem['track'], frame: number): number => {
    const config = state.tracks?.[track];
    if (config?.role !== 'follower' || !anchorRanges.some(([from, to]) => frame >= from && frame < to)) return 1;
    return 10 ** ((config.audioRouting?.duckDepthDb ?? -12) / 20);
  };
  const fit: AspectFit = state.fit ?? 'contain';
  // Preview mounts each clip 2s in advance (freezes first frame + transparency): video elements seek/decode in advance, GL compiles in advance,
  // Eliminate the "last frame stuck" caused by cold start of three media elements at the starting point of the cut point/transition window in the same frame.
  // Headless export renders deterministically frame by frame, preheating will only slow down the export, set to 0.
  const environment = useRemotionEnvironment();
  const premountFrames = environment.isRendering || browserRenderer || mobilePreview ? 0 : Math.round(state.fps * 2);
  const videoAudioGroups = continuousVideoAudioGroups(ordered, state.transitions);
  const groupedVideoIds = new Set(videoAudioGroups.flatMap((group) => group.map((item) => item.id)));

  // In the Player, only the transition into the selected clip pays the dual
  // decoder + WebGL cost. It uses the same GlTransition component as export.
  // Other transitions keep the existing CSS approximation. Non-texturable
  // sources and missing custom shaders are explicit fallback states.
  const byId = new Map(state.items.map((it) => [it.id, it]));
  const texturable = (it?: TimelineItem) => !!it && isRasterMediaKind(it.kind) && it.kind !== 'svg' && it.kind !== 'gif';
  const enabledTransitions = (state.transitions ?? []).filter((t) => t.enabled !== false);
  const visualTransitions = enabledTransitions.filter((t) => !isAudioTransition(t.type));
  type PreviewEdge = { type: CssTransitionType; frames: number; dir: TransitionDirection; line?: boolean; isolated: boolean };
  const entranceOf = new Map<string, PreviewEdge>();
  const extendBefore = new Map<string, number>();
  const extendAfter = new Map<string, number>();
  interface GlWindow { key: string; type: GlslTransitionType | 'custom-shader'; direction: TransitionDirection; from: number; L: number; outgoing: TimelineItem; incoming: TimelineItem; trimOut: number; trimIn: number; customFrag?: string; customUniforms?: Record<string, number>; previewTargetId?: string }
  const glWindows: GlWindow[] = [];
  const staticPreviewStatuses: SelectedPreviewStatus[] = [];
  const selectedEffectItem = environment.isPlayer
    ? state.items.find((item) => item.id === selectedItemId)
    : undefined;
  const selectedEffectStaticStatus = selectedEffectItem
    ? staticEffectPreviewStatus({
        targetId: selectedEffectItem.id,
        effects: selectedEffectItem.effects ?? [],
        registeredEffects: ALL_FX,
        texturable: texturable(selectedEffectItem),
      })
    : null;
  if (selectedEffectStaticStatus) staticPreviewStatuses.push(selectedEffectStaticStatus);
  for (const t of visualTransitions) {
    const half = Math.floor(t.durationInFrames / 2);
    const out = byId.get(t.outgoingItemId);
    const inc = byId.get(t.incomingItemId);
    extendBefore.set(t.incomingItemId, half);
    extendAfter.set(t.outgoingItemId, t.durationInFrames - half);
    const selected = environment.isPlayer && t.incomingItemId === selectedItemId;
    const adapter = selectTransitionPreviewAdapter({
      mode: environment.isPlayer ? 'player' : 'render',
      selected,
      type: t.type,
      texturable: texturable(out) && texturable(inc),
      hasShader: t.type !== 'custom-shader' || !!t.customFrag,
    });
    if (adapter.adapter === 'gl-transition') {
      const from = inc!.startFrame - half; // R = incoming.from - floor(L/2)
      const fallbackType = previewTransitionType(t.type);
      entranceOf.set(t.incomingItemId, {
        type: fallbackType,
        frames: t.durationInFrames,
        dir: t.direction ?? 'left',
        line: t.type === 'clean-line-wipe',
        isolated: false,
      });
      glWindows.push({
        key: t.id,
        type: t.type as GlslTransitionType | 'custom-shader',
        direction: t.direction ?? 'left',
        from,
        L: t.durationInFrames,
        outgoing: out!,
        incoming: inc!,
        trimOut: sourceFrameAt(out!, from - out!.startFrame),
        trimIn: sourceFrameAt(inc!, from - inc!.startFrame),
        previewTargetId: selected ? t.id : undefined,
        // custom-shader carries its GLSL + uniforms from the item to GlTransition
        ...(t.type === 'custom-shader' ? { customFrag: t.customFrag, customUniforms: t.customUniforms } : {}),
      });
      continue;
    }
    const cssType = environment.isPlayer
      ? previewTransitionType(t.type)
      : CSS_TRANSITION_TYPES.has(t.type) ? t.type as CssTransitionType : 'cross-dissolve';
    entranceOf.set(t.incomingItemId, {
      type: cssType,
      frames: t.durationInFrames,
      dir: t.direction ?? 'left',
      line: t.type === 'clean-line-wipe',
      isolated: false,
    });
    if (selected) {
      const status = staticPreviewFallbackStatus({
        kind: 'transition',
        targetId: t.id,
        adapter: adapter.adapter,
        fallbackReason: adapter.fallbackReason,
      });
      if (status) staticPreviewStatuses.push(status);
    }
  }
  const glVisibilityWindows = glWindows.map((window) => ({
    key: window.key,
    from: window.from,
    durationInFrames: window.L,
    itemIds: [window.outgoing.id, window.incoming.id],
  }));

  // Consecutive same-source video clips share ONE decoding video element per
  // group (audio already shares via ContinuousVideoAudio). Any per-clip
  // rendering concern (GL effects, background fill, transitions, denoise)
  // keeps the clip on its own element.
  const sharedVisualGroups = videoAudioGroups.flatMap((group) => {
    // Split each audio-continuous group into shareable runs: a clip with GL
    // effects/transitions/animations keeps its own element and breaks the run.
    const runs: TimelineItem[][] = [];
    for (const item of group) {
      const shareable = shareableVisualItem({
        item,
        hasGlEffect: !!firstGlEffect(item),
        hasBackgroundFill: isBackgroundFillActive(state, item),
        hasExtendBefore: !!extendBefore.get(item.id),
        hasExtendAfter: !!extendAfter.get(item.id),
        hasEntrance: !!entranceOf.get(item.id),
      });
      if (shareable) {
        const run = runs.at(-1);
        if (run) run.push(item);
        else runs.push([item]);
      } else {
        runs.push([]);
      }
    }
    return runs.filter((run) => run.length > 1);
  });
  const sharedVisualIds = new Set(sharedVisualGroups.flatMap((group) => group.map((item) => item.id)));

  return (
    <AbsoluteFill style={{ background: transparent ? undefined : environment.isPlayer && !ordered.length ? GRID : '#000' }}>
      {staticPreviewStatuses.map((status) => (
        <SelectedPreviewStatusReporter
          key={`${status.kind}:${status.targetId}`}
          status={status}
          listener={onSelectedPreviewStatus}
        />
      ))}
      {/* Finish each track (including its transition) before painting higher tracks. */}
      {[...visualTracks].reverse().filter((trackId) => !isHidden(trackId)).map((trackId) => (
        <Fragment key={`visual-track:${trackId}`}>
      {sharedVisualGroups.filter((group) => group[0]!.track === trackId).map((group) => (
        <SharedVideoVisualGroup
          key={`sv:${group[0]!.id}`}
          group={group}
          fit={fit}
          muted={isMuted(group[0]!.track)}
          canvasW={state.width}
          canvasH={state.height}
          premountFor={premountFrames}
          browserRenderer={browserRenderer}
        />
      ))}
      {ordered.filter((item) => item.track === trackId).map((item) => {
        if (sharedVisualIds.has(item.id)) return null;
        const eb = extendBefore.get(item.id) ?? 0;
        const ea = extendAfter.get(item.id) ?? 0;
        const entrance = entranceOf.get(item.id);
        // Captions off hides on-screen text clips too (render-layer only).
        // 判据只有 captionsHiddenForRender 一份（见 timelineTypes.ts）——此处曾自己补
        // 默认值，把「这条字幕轨从未配过 captions」读成「字幕被关掉了」。
        const captionsOff = captionsHiddenForRender(state);
        // 图文卡是画面内容不是字幕：关字幕是不想要逐句念白的字幕条，不是不想要记分牌。
        // 其余屏上文字片段仍跟随该开关（fork 既有策略）。
        // 衬底（压暗 / 缺素材兜底）也是画面内容：字幕开关同样不许连带隐藏它。
        // 旧 Windows 渲染器没有这层豁免，所以 bridge 端同时把 text/textColor/
        // fontSize 从衬底 props 里剥掉（previewTextEditFields 因此返回 null）。
        const hiddenByCaptions = captionsOff
          && !isXmtGraphicCard(item)
          && !isXmtBackdrop(item)
          && previewTextEditFields(item) !== null;
        const pool = project?.assets ?? state.assets ?? [];
        const poolAssetId = (!item.width || !item.height) ? timelineItemAssetId(item, pool) : null;
        const poolAsset = poolAssetId ? pool.find((candidate) => candidate.id === poolAssetId) : undefined;
        const resolvedItem = (!item.width || !item.height) && poolAsset?.width && poolAsset?.height
          ? { ...item, width: poolAsset.width, height: poolAsset.height }
          : item;
        const fillBackground = isBackgroundFillActive(state, resolvedItem);
        // A primary photo fades its foreground, not the entire composition.
        // Nested timelines and overlay images retain their native alpha.
        const opaqueBackdrop = !transparent && resolvedItem.kind === 'image'
          && resolvedItem.track === defaultTrackId(state, 'video');
        const isMediaLeaf = resolvedItem.kind !== 'sequence'
          && resolvedItem.kind !== 'motion-graphic'
          && resolvedItem.kind !== 'text'
          && resolvedItem.kind !== 'solid';
        const content = isMediaLeaf
          ? (
            <VisualMediaSlot
              item={resolvedItem}
              frameOffset={-eb}
              fit={fit}
              fillBackground={fillBackground}
              opaqueBackdrop={opaqueBackdrop}
              hiddenByCaptions={hiddenByCaptions}
              muted={isMuted(resolvedItem.track)}
              groupedAudio={groupedVideoIds.has(resolvedItem.id)}
              gainAt={(frame) => duckGain(resolvedItem.track, frame)}
              canvasW={state.width}
              canvasH={state.height}
              browserRenderer={browserRenderer}
              onPreviewStatus={environment.isPlayer && resolvedItem.id === selectedItemId && !selectedEffectStaticStatus
                ? onSelectedPreviewStatus : undefined}
            />
          )
          : (
            <ClipWrapper item={resolvedItem} frameOffset={-eb} hiddenByCaptions={hiddenByCaptions}>
              {(borderRadius) => resolvedItem.kind === 'sequence'
                ? <VisualClipSurface item={resolvedItem} fit={fit} canvasW={state.width} canvasH={state.height} borderRadius={borderRadius}>
                    <NestedSequenceLayer item={resolvedItem} project={project} parentWidth={state.width} parentHeight={state.height} fit={fit} frameOffset={-eb} browserRenderer={browserRenderer} sequenceLimits={sequenceLimits} muted={isMuted(resolvedItem.track)} mobilePreview={mobilePreview} measure={environment.isPlayer && resolvedItem.id === selectedItemId && !!mgLayoutEnabled(resolvedItem)} />
                  </VisualClipSurface>
                : resolvedItem.kind === 'motion-graphic'
                ? <ItemLayer item={resolvedItem} canvasW={state.width} canvasH={state.height} fit={fit} borderRadius={borderRadius} measure={environment.isPlayer && resolvedItem.id === selectedItemId} />
                : resolvedItem.kind === 'text'
                ? <TextLayer item={resolvedItem} canvasW={state.width} canvasH={state.height} fit={fit} />
                : <SolidLayer item={resolvedItem} canvasW={state.width} canvasH={state.height} borderRadius={borderRadius} />}
            </ClipWrapper>
          );
        return (
          <Sequence key={item.id} from={item.startFrame - eb} durationInFrames={item.durationInFrames + eb + ea} premountFor={premountFrames} name={item.name}>
            <GlTransitionVisibility itemId={item.id} sequenceFrom={item.startFrame - eb}
              windows={glVisibilityWindows} readyWindows={readyGlWindows}>
              {entrance
                ? <PreviewTransitionIn type={entrance.type} frames={entrance.frames} dir={entrance.dir} line={entrance.line} isolated={entrance.isolated}>{content}</PreviewTransitionIn>
                : content}
            </GlTransitionVisibility>
          </Sequence>
        );
      })}
      {/* GLSL windows replace this track's clips; higher photos/MG remain above. */}
      {glWindows.filter((w) => w.incoming.track === trackId && !isHidden(w.outgoing.track)).map((w) => (
        <Sequence key={w.key} from={w.from} durationInFrames={w.L} premountFor={premountFrames} name={`tr:${w.type}`}>
          <GlTransition
            type={w.type} direction={w.direction} L={w.L} windowStart={w.from}
            outgoing={w.outgoing} incoming={w.incoming} trimOut={w.trimOut} trimIn={w.trimIn}
            width={state.width} height={state.height} fit={fit}
            outgoingBackgroundFill={isBackgroundFillActive(state, w.outgoing)}
            incomingBackgroundFill={isBackgroundFillActive(state, w.incoming)}
            outgoingOpaqueBackdrop={!transparent && w.outgoing.kind === 'image' && trackId === defaultTrackId(state, 'video')}
            incomingOpaqueBackdrop={!transparent && w.incoming.kind === 'image' && trackId === defaultTrackId(state, 'video')}
            customFrag={w.customFrag} customUniforms={w.customUniforms}
            previewTargetId={w.previewTargetId} onPreviewStatus={w.previewTargetId ? onSelectedPreviewStatus : undefined}
            onReadyChange={(ready) => setGlWindowReady(w.key, ready)}
          />
        </Sequence>
      ))}
        </Fragment>
      ))}
      {audio.map((item) => {
        const pool = project?.assets ?? state.assets ?? [];
        const assetId = timelineItemAssetId(item, pool);
        const asset = assetId ? pool.find((candidate) => candidate.id === assetId) : undefined;
        return (
          <AudioClip
            key={item.id}
            item={item}
            fps={state.fps}
            muted={isMuted(item.track)}
            gainAt={(frame) => duckGain(item.track, frame)}
            transitions={state.transitions}
            premountFor={premountFrames}
            browserRenderer={browserRenderer}
            sourceDurationInFrames={asset?.durationInFrames}
          />
        );
      })}
      {videoAudioGroups.map((group) => (
        <ContinuousVideoAudio
          key={`audio:${group[0]!.id}`}
          items={group}
          muted={isMuted(group[0]!.track)}
          gainAt={(frame) => duckGain(group[0]!.track, frame)}
          premountFor={premountFrames}
          browserRenderer={browserRenderer}
        />
      ))}
      {captionEntries.map(({ id, captions }) => captions?.enabled
        ? <CaptionsLayer key={id} captions={captions} items={state.items} />
        : null)}
      {state.watermark?.enabled && state.watermark.text
        && <WatermarkLayer watermark={state.watermark} canvasH={state.height} />}
    </AbsoluteFill>
  );
}

export function TimelineComposition(props: TimelineCompositionProps) {
  const stateTimelineId = 'id' in props.state && typeof props.state.id === 'string' ? props.state.id : undefined;
  const timelineId = props.timelineId ?? stateTimelineId ?? props.project?.activeTimelineId;
  if (props.state.items.some((item) => item.kind === 'sequence') && (!props.project || !timelineId)) {
    const item = props.state.items.find((candidate) => candidate.kind === 'sequence')!;
    throw new SequenceGraphError({
      code: 'SEQUENCE_TIMELINE_MISSING',
      itemId: item.id,
      referencedTimelineId: item.timelineId,
      path: [item.timelineId ?? ''],
    });
  }
  const plan = props.project && timelineId
    ? resolveTimelineRenderPlan(props.project, timelineId, props.sequenceLimits)
    : null;
  const dependencies = plan
    ? plan.timelineIds
        .filter((id) => id !== timelineId)
        .map((id) => props.project!.timelines.find((timeline) => timeline.id === id))
        .filter((timeline): timeline is Timeline => !!timeline)
    : [];
  const videoDecoder = isServerVideoDecoder(props.serverVideoDecoder) ? props.serverVideoDecoder : 'webcodecs';
  return (
    <ServerVideoDecoderContext.Provider value={videoDecoder}>
      <TimelineReadinessGate key={timelineReadinessKey(props.state, dependencies)} state={props.state} dependencies={dependencies}>
        {() => <TimelineContent {...props} timelineId={timelineId} />}
      </TimelineReadinessGate>
    </ServerVideoDecoderContext.Provider>
  );
}
