import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { theme } from '../../theme';
import {
  captionsHiddenForRender, captionsOnTrack, defaultTrackId, selectedIdsOf,
  timelineTrackIds, trackAlias, trackKind, type TimelineItem, type TrackId,
} from '../../editor/types';
import { slipPreview as buildSlipPreview } from '../../editor/slip';
import { usePersistedState } from '../../hooks/usePersistedState';
import type { FxClip } from './ClipContextMenu';
import { useRecorder } from '../../audio/recorder';
import { captionsForTrack } from '../../captions/captionTrack';
import {
  captionSelectionKey, captionSelectionsInFrameRange, resolveCaptionSelection,
  type CaptionSelectionRef,
} from '../../captions/captionSelection';
import { captionSelectionDeletePatches } from '../../captions/captionDeletion';
import {
  moveTimelineSelectionByDelta, type TimelineSelectionMovePreview,
} from '../../captions/captionGroupMove';
import {
  createCaptionTimelineClipboard, createCaptionTrackFromClipboard,
  type CaptionTimelineClipboard,
} from '../../captions/captionTimelineClipboard';
import { newManualCaptions } from '../../captions/manualCaptions';
import { createFrameCoalescer, type FrameCoalescer } from './frameCoalescer';
import { useTimelineShortcuts } from './useTimelineShortcuts';
import { useTimelinePointer } from './useTimelinePointer';
import { usePlayheadPaint, type AudibleAudioItem } from './usePlayheadPaint';
import { useTimelineZoomController } from './useTimelineZoomController';
import { timelineFitTotalFrames } from './timelineFitRange';
import {
  seekTimelineFromPointer, timelineGestureHasDragged, timelinePointerShouldSeek,
  timelineSeekFrameAtClientX,
} from './timelineSeek';
import { isTimelineDragOverChat } from './timelineChatDrop';
import {
  collectTimelineSnapPoints, findClosestSnapPoint, snapPlayheadFrame, sortTimelineSnapPoints,
  type SnapFrameHold, type SnapPoint,
} from '../../editor/snap';
import {
  HEADER_W, MAX_ROW, MIN_ROW, RULER_H, SNAP_PX, TRACK_ROW, buildTimelineIndexes,
  rulerMajorSeconds, rulerMinorCount, timelineFrameWindow, timelinePinnedItemIds,
  type EditMode,
} from './timelineUtil';
import {
  emitSelectionRef, itemRef, timerangeRef, useSelectionRefMode,
} from '../../agent/selection-refs';
import { getLocale, useT } from '../../i18n/locale';
import type { TimelineProps } from './timelineTypes';
import { useTimelineTrackMenus } from './useTimelineTrackMenus';
import { useTimelineMediaActions } from './useTimelineMediaActions';

export function useTimelineController({
  state, commands, playerRef, projectId, onRecordVoiceover, shortcutApiRef,
  onReviewItem, onSlipPreview, onHoverPreviewFrameChange,
  selectedCaptions = [], onSelectCaption = () => {}, onMarqueeCaptionSelect = () => {},
  onDropExternalFiles,
}: TimelineProps) {
  const t = useT();
  const locale = getLocale();
  const total = useMemo(() => timelineFitTotalFrames(state), [state]);
  const empty = total === 0;
  const liveStateRef = useRef(state);
  liveStateRef.current = state;
  const trackIds = timelineTrackIds(state);
  const indexes = useMemo(
    () => buildTimelineIndexes(state),
    [state],
  );
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const seekGestureRef = useRef<{
    pointerId: number;
    button: number;
    startX: number;
    startY: number;
    dragged: boolean;
    /** Continuous scrub on empty lane (CapCut-style). */
    scrubbing: boolean;
  } | null>(null);
  /** Snap targets for one continuous playhead scrub; rebuilt when the gesture ends. */
  const seekSnapPointsRef = useRef<SnapPoint[] | null>(null);
  const seekSnapHoldRef = useRef<SnapFrameHold | null>(null);
  const [seekSnapAt, setSeekSnapAt] = useState<number | null>(null);
  const panGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originScrollLeft: number;
    originScrollTop: number;
  } | null>(null);
  const followSuppressedRef = useRef(false);
  const spacePanArmedRef = useRef(false);
  const suppressFollow = useCallback(() => { followSuppressedRef.current = true; }, []);
  const resumeFollow = useCallback(() => { followSuppressedRef.current = false; }, []);
  const [hoverPreviewFrame, setHoverPreviewFrame] = useState<number | null>(null);
  const hoverPreviewFrameRef = useRef<number | null>(null);
  const [captionSelectionMovePreview, setCaptionSelectionMovePreview] = useState<TimelineSelectionMovePreview | null>(null);
  const captionClipboardRef = useRef<CaptionTimelineClipboard | null>(null);
  const timelineId = (state as { id?: string }).id;
  const commitTimelineSelectionMove = useCallback((
    itemIds: readonly string[],
    captionSelections: readonly CaptionSelectionRef[],
    deltaFrames: number,
  ) => {
    setCaptionSelectionMovePreview(null);
    if (!deltaFrames) return;
    const current = liveStateRef.current;
    const next = moveTimelineSelectionByDelta(current, itemIds, captionSelections, deltaFrames);
    if (next !== current) commands.applyState(next);
  }, [commands]);
  // Shared so zoom can keep the playhead fixed on screen while time-scale changes.
  const playheadRef = useRef(0);
  const { zoom, setZoom, zoomBy, fitToView, pixelsPerFrame: px, trackScale } =
    useTimelineZoomController({
      scrollRef, playheadRef, onUserScroll: suppressFollow,
      totalFrames: total, fps: state.fps, projectId, timelineId,
    });
  const metaOf = (id: TrackId) => {
    const kind = trackKind(state, id);
    const color = kind === 'caption' ? theme.trackCaption
      : kind === 'video' ? theme.trackVideo
        : trackAlias(state, id) === 'A1' ? theme.trackAudioA1 : theme.trackAudioA2;
    return { kind, color };
  };
  // Playhead drawing machine: rAF frame direct drawing + Player watchdog + breakpoint resume (usePlayheadPaint)
  // Marking mode: expose the audible audio item at a playhead frame so the
  // playhead / marker placement can follow the media element's own clock during
  // playback (see usePlayheadPaint). Audio items are the source of truth for
  // beat marking; video timelines keep the wall-clock behavior.
  const getAudibleItem = useCallback((playheadFrame: number): AudibleAudioItem | null => {
    const s = liveStateRef.current;
    const audible = s.items.find((it) =>
      it.kind === 'audio' && !!it.src && (it.volume ?? 1) > 0
      && playheadFrame >= it.startFrame && playheadFrame < it.startFrame + it.durationInFrames
      && !s.tracks?.[it.track]?.muted && !s.tracks?.[it.track]?.hidden,
    );
    if (!audible) return null;
    return {
      startFrame: audible.startFrame,
      playbackRate: audible.playbackRate ?? 1,
      srcInFrame: audible.srcInFrame ?? 0,
      src: audible.src!,
    };
  }, []);
  const {
    playheadLineRef, toolbarTimecodeRef, rulerTimecodeRef,
    paintPlayhead, setTimecodePreviewFrame, playing,
  } =
    usePlayheadPaint({
      playerRef, projectId, timelineId, fps: state.fps, total, px, playheadRef,
      scrollRef, followSuppressedRef, onPlayResumeFollow: resumeFollow, getAudibleItem,
    });
  // editing mode (Selection V / Blade B / Trim N / Pen P). selection =
  // drag/move; blade = click a clip to cut it there; trim = edge-trim ripples
  // following clips; pen = draw opacity keyframes on the selected clip.
  const [editMode, setEditMode] = usePersistedState<EditMode>('cc.editMode', 'selection');
  // insert = push later clips when dropping library media; overwrite = place without shift
  const [placeMode, setPlaceMode] = usePersistedState<'insert' | 'overwrite'>('cc.placeMode', 'overwrite');
  // magnetic snapping (Snapping toggle, S). On = clip edges and playhead scrub lock to guides.
  const [snapping, setSnapping] = usePersistedState('cc.snapping', true);
  // 与合成层同一份判据（timelineTypes.ts）：这颗开关显示成什么，必须就是画面上文字有没有
  // 被隐藏。两边各补一套默认值，就会出现「写着开启、画面却空着」。
  const captionsVisible = !captionsHiddenForRender(state);
  const {
    captionMenu, setCaptionMenu, trackMenu, setTrackMenu, transitionMenu, setTransitionMenu,
    captionError, setCaptionError, duckMenu, setDuckMenu,
    moveCaptionCue, openCaptionTrackMenu, openDuckTrackMenu,
    closeTrackDrillMenu, backFromTrackDrillMenu,
  } = useTimelineTrackMenus({ state, commands, t });
  // mic voiceover recording (recording narration). Toggle to start/stop; the blob
  // is uploaded + dropped on an audio track by the parent.
  const recorder = useRecorder(onRecordVoiceover ?? (() => {}));
  const toggleCaptions = (trackId: TrackId) => {
    const current = captionsOnTrack(state, trackId);
    if (current) { commands.updateCaptions({ enabled: !current.enabled }, trackId); return; }
    const captions = captionsForTrack(state, trackId);
    commands.setCaptions(captions ?? newManualCaptions(), trackId);
  };
  // selection mode: clicks/drags pick REFERENCES for the chat
  // instead of editing — clip click → item ref, ruler click → timepoint, drag
  // over ruler/lanes → timerange. Editing gestures are untouched when off.
  const pickMode = useSelectionRefMode();
  /** Clips and caption cues whose range + track lane intersect the marquee. */
  const selectionInMarquee = (left: number, top: number, right: number, bottom: number) => {
    const f0 = frameFromClientX(left);
    const f1 = frameFromClientX(right);
    const lo = Math.min(f0, f1);
    const hi = Math.max(f0, f1);
    const r = innerRef.current?.getBoundingClientRect();
    if (!r) return { itemIds: [], captionSelections: [] };
    const hitTracks = new Set<TrackId>();
    let y = r.top + RULER_H;
    for (const t of trackIds) {
      const h = rowHeightOf(t);
      if (bottom >= y && top <= y + h) hitTracks.add(t);
      y += h;
    }
    const itemIds = state.items
      .filter((it) => {
        if (!hitTracks.has(it.track)) return false;
        if (state.tracks?.[it.track]?.locked) return false;
        const end = it.startFrame + it.durationInFrames;
        return end > lo && it.startFrame < hi;
      })
      .map((it) => it.id);
    const captionSelections = [...hitTracks].flatMap((trackId) => {
      if (trackKind(state, trackId) !== 'caption' || state.tracks?.[trackId]?.locked) return [];
      const captions = captionsOnTrack(state, trackId);
      return captions
        ? captionSelectionsInFrameRange(trackId, captions, state.items, state.fps, lo, hi)
        : [];
    });
    return { itemIds, captionSelections };
  };
  // clip right-click menu + effect clipboard (copy effect/paste effect)
  const [ctxMenu, setCtxMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [fxClip, setFxClip] = useState<FxClip | null>(null);
  const addSelectionToChat = (selection: { items: TimelineItem[]; captions: CaptionSelectionRef[] }) => {
    const references = [
      ...selection.items.map((item) => itemRef(item, state)),
      ...selection.captions.flatMap((captionSelection) => {
        const resolved = resolveCaptionSelection(state, captionSelection);
        if (!resolved) return [];
        const cue = resolved.target.cue;
        const startFrame = Math.max(0, Math.round(cue.start * state.fps / 1000));
        const endFrame = Math.max(startFrame + 1, Math.round(cue.end * state.fps / 1000));
        const base = timerangeRef(startFrame, endFrame, state, { trackId: resolved.trackId });
        return [{ ...base, id: `caption:${captionSelectionKey(captionSelection) ?? base.id}`, name: `字幕：${cue.text}` }];
      }),
    ];
    for (const reference of references) emitSelectionRef(reference);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-cc-chat-composer]')?.focus());
  };
  const [viewport, setViewport] = useState({ scrollLeft: 0, clientWidth: 0 });
  // content is at least as wide as the panel, so track rows/ruler never stop
  // short of the right edge when the project is short or zoomed out.
  const innerW = Math.max(HEADER_W + total * px + 240, viewport.clientWidth);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const next = { scrollLeft: el.scrollLeft, clientWidth: el.clientWidth };
      setViewport((current) => current.scrollLeft === next.scrollLeft
        && current.clientWidth === next.clientWidth ? current : next);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(measure); };
    measure();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    el.addEventListener('scroll', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('scroll', schedule);
    };
  }, []);
  const visibleWindow = useMemo(
    () => timelineFrameWindow(viewport.scrollLeft, viewport.clientWidth, px),
    [px, viewport.clientWidth, viewport.scrollLeft],
  );

  // equal-height tracks; scale via Alt+wheel. (collapse UI removed — always full row)
  // Duck role is set via agent edit_track / track menu — not permanent track-header widgets.
  const rowHeightOf = (_id: TrackId) => {
    return Math.max(MIN_ROW, Math.min(MAX_ROW * trackScale, TRACK_ROW * trackScale));
  };
  const tracksHeight = trackIds.reduce((sum, id) => sum + rowHeightOf(id), 0);
  const majorSec = rulerMajorSeconds(px, state.fps);
  const majorFrames = Math.max(1, Math.round(majorSec * state.fps));
  const minorDivs = rulerMinorCount(majorSec) + 1; // subdivisions between majors
  const minorFrames = Math.max(1, Math.round(majorFrames / minorDivs));
  const minorTicksPerMajor = Math.max(1, Math.round(majorFrames / minorFrames) - 1);
  const rulerSpanFrames = Math.max(total, Math.ceil((innerW - HEADER_W) / Math.max(px, 0.001)));

  const frameFromClientX = (clientX: number): number => {
    const r = innerRef.current?.getBoundingClientRect();
    if (!r) return 0;
    return Math.max(0, Math.round((clientX - r.left - HEADER_W) / px));
  };
  const trackFromClientY = (clientY: number): TrackId => {
    const r = innerRef.current?.getBoundingClientRect();
    if (!r) return defaultTrackId(state, 'video') ?? defaultTrackId(state, 'audio') ?? '';
    let y = clientY - r.top - RULER_H;
    for (const t of trackIds) {
      y -= rowHeightOf(t);
      if (y < 0) return t;
    }
    return trackIds[trackIds.length - 1] ?? '';
  };

  const copyCaptionSelections = (selections = selectedCaptions): boolean => {
    const clipboard = createCaptionTimelineClipboard(selections.flatMap((selection) => {
      const cue = resolveCaptionSelection(state, selection)?.target.cue;
      return cue ? [{ text: cue.text, start: cue.start, end: cue.end }] : [];
    }));
    if (!clipboard) return false;
    captionClipboardRef.current = clipboard;
    return true;
  };
  const pasteCaptionClipboard = (): boolean => {
    const captions = createCaptionTrackFromClipboard(
      captionClipboardRef.current,
      playheadRef.current * 1000 / state.fps,
    );
    if (!captions) return false;
    const trackId = `track_${crypto.randomUUID()}`;
    commands.batch([
      { type: 'track.create', track: { id: trackId, kind: 'caption', name: t('复制字幕') } },
      { type: 'setCaptions', captions, track: trackId },
    ], t('粘贴字幕'));
    return true;
  };
  // Delete/Backspace on a caption selection: every selected cue across all
  // caption tracks in one batch = one undo step; the selection is cleared.
  const deleteSelectedCaptions = (): boolean => {
    const patches = captionSelectionDeletePatches(state, selectedCaptions);
    if (!patches.length) return false;
    onSelectCaption(null);
    commands.batch(
      patches.map(({ trackId, patch }) => ({ type: 'updateCaptions' as const, patch, track: trackId })),
      t('删除字幕'),
    );
    return true;
  };

  // Pointer state machine: fragment drag/crop, blank frame selection, pen point drag, reference picking (useTimelinePointer)
  const pointer = useTimelinePointer({
    state, commands, editMode, snapping, pickMode, px,
    playheadRef, scrollRef, frameFromClientX, trackFromClientY, selectionInMarquee,
    selectedCaptions, onMarqueeCaptionSelect,
    isOverChatComposer: (clientX, clientY) => {
      const composer = document.querySelector<HTMLElement>('[data-cc-chat-composer]');
      return composer ? isTimelineDragOverChat(clientX, clientY, composer.getBoundingClientRect()) : false;
    },
    onDropSelectionToChat: (selection) => {
      const itemsById = new Map(state.items.map((item) => [item.id, item]));
      addSelectionToChat({
        items: selection.itemIds.flatMap((id) => {
          const item = itemsById.get(id);
          return item ? [item] : [];
        }),
        captions: selection.captionSelections,
      });
    },
  });
  const { drag, marquee, pickDrag, startPick, onPointerMove, onPointerUp, onPointerCancel } = pointer;
  const activeSelectionMovePreview: TimelineSelectionMovePreview | null = captionSelectionMovePreview ?? (
    drag?.mode === 'move' && pointer.dragSelection.captionSelections.length > 0
      ? {
          itemIds: pointer.dragSelection.itemIds,
          captionSelections: pointer.dragSelection.captionSelections,
          deltaFrames: drag.deltaF,
        }
      : null
  );
  const activeSlipPreview = useMemo(
    () => drag?.mode === 'slip' ? buildSlipPreview(state, drag.id, drag.deltaF) : null,
    [drag, state],
  );
  useEffect(() => {
    onSlipPreview?.(activeSlipPreview);
  }, [activeSlipPreview, onSlipPreview]);
  useEffect(() => () => onSlipPreview?.(null), [onSlipPreview]);

  const {
    relinkInputRef, trackInsertInputRef, clipJob, setClipJob,
    libDropTarget, setLibDropTarget, beginRelink, relinkFile,
    beginTrackInsert, insertTrackFiles, exportMg, convertToVideo,
    applyLibraryToClip, applyLibraryToTrack,
  } = useTimelineMediaActions({
    state, commands, liveStateRef, onDropExternalFiles, placeMode, t,
  });

  const endSeekSnap = () => {
    seekSnapPointsRef.current = null;
    seekSnapHoldRef.current = null;
    setSeekSnapAt(null);
  };

  // Clip drag owns the snap guide; clear any leftover playhead-scrub guide once.
  const dragGestureId = drag?.id ?? null;
  useEffect(() => {
    if (dragGestureId !== null) endSeekSnap();
  }, [dragGestureId]);

  /** Scrub conversion: always returns a seekable frame (clamped). Past the
   *  content edges still updates so sticky snap can release — unlike
   *  `frameAtClientX`, which returns null outside the content span. */
  const clampSeekFrameAtClientX = (clientX: number): number | null => {
    if (total <= 0 || px <= 0) return null;
    const rect = innerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const raw = Math.round((clientX - rect.left - HEADER_W) / px);
    return Math.max(0, Math.min(total - 1, raw));
  };

  const seekSnapPointsForScrub = (): SnapPoint[] => {
    // Clamp guides into the seekable range so sticky hold never locks onto
    // `total` (item ends) while the playhead can only sit at `total - 1`.
    const maxFrame = Math.max(0, total - 1);
    return sortTimelineSnapPoints(
      collectTimelineSnapPoints(liveStateRef.current, {}).map((point) => (
        point.frame < 0 || point.frame > maxFrame
          ? { ...point, frame: Math.max(0, Math.min(point.frame, maxFrame)) }
          : point
      )),
    );
  };

  /** Grabbing the playhead hit pad must not seek — the pad is wider than the
   *  line. Seed sticky hold only when the playhead already sits on a guide. */
  const beginPlayheadScrub = () => {
    if (!snapping || total <= 0) return;
    if (!seekSnapPointsRef.current) {
      seekSnapPointsRef.current = seekSnapPointsForScrub();
    }
    const frame = Math.max(0, Math.min(playheadRef.current, total - 1));
    const point = findClosestSnapPoint(seekSnapPointsRef.current, frame, 0.5);
    if (!point || point.frame !== frame) return;
    seekSnapHoldRef.current = { frame: point.frame, type: point.type };
    setSeekSnapAt((prev) => (prev === frame ? prev : frame));
  };

  const seekPointerFrame = (frame: number) => {
    let target = Math.max(0, Math.min(frame, total - 1));
    let snapAt: number | null = null;
    if (snapping && total > 0) {
      if (!seekSnapPointsRef.current) {
        // Omit playheadFrame so the scrubber never snaps to itself.
        seekSnapPointsRef.current = seekSnapPointsForScrub();
      }
      const result = snapPlayheadFrame({
        frame: target,
        frameRange: { min: 0, max: total - 1 },
        points: seekSnapPointsRef.current,
        thresholdFrames: SNAP_PX / px,
        hold: seekSnapHoldRef.current,
      });
      seekSnapHoldRef.current = result.hold;
      target = Math.max(0, Math.min(result.frame, total - 1));
      snapAt = result.snapAt === null
        ? null
        : Math.max(0, Math.min(result.snapAt, total - 1));
    } else {
      seekSnapHoldRef.current = null;
      seekSnapPointsRef.current = null;
    }
    setSeekSnapAt((prev) => (prev === snapAt ? prev : snapAt));
    seekTimelineFromPointer(playerRef.current, target, paintPlayhead);
  };

  const seekTo = (clientX: number) => {
    const frame = clampSeekFrameAtClientX(clientX);
    if (frame !== null) seekPointerFrame(frame);
  };

  const seekFrame = (f: number) => {
    const c = Math.max(0, Math.min(f, total - 1));
    playerRef.current?.seekTo(c);
    paintPlayhead(c);
  };

  const frameAtClientX = (clientX: number) => {
    const rect = innerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return timelineSeekFrameAtClientX(clientX, {
      contentLeft: rect.left,
      headerWidth: HEADER_W,
      pixelsPerFrame: px,
      totalFrames: total,
    });
  };
  const hoverFrames = useRef<FrameCoalescer<number> | null>(null);
  hoverFrames.current ??= createFrameCoalescer<number>(requestAnimationFrame, cancelAnimationFrame);
  const clearHoverPreview = () => {
    hoverFrames.current?.cancel();
    if (hoverPreviewFrameRef.current === null) return;
    hoverPreviewFrameRef.current = null;
    setHoverPreviewFrame(null);
    setTimecodePreviewFrame(null);
    onHoverPreviewFrameChange?.(null);
  };
  const clearHoverPreviewRef = useRef(clearHoverPreview);
  clearHoverPreviewRef.current = clearHoverPreview;
  const applyHoverPreview = (clientX: number) => {
    const frame = frameAtClientX(clientX);
    if (frame === hoverPreviewFrameRef.current) return;
    hoverPreviewFrameRef.current = frame;
    setHoverPreviewFrame(frame);
    setTimecodePreviewFrame(frame);
    onHoverPreviewFrameChange?.(frame);
  };
  const updateHoverPreview = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (playing || event.buttons !== 0 || drag || marquee || pickDrag) {
      clearHoverPreview();
      return;
    }
    hoverFrames.current?.schedule(event.clientX, applyHoverPreview);
  };
  useEffect(() => {
    const coalescer = hoverFrames.current;
    return () => coalescer?.cancel();
  }, []);
  useEffect(() => {
    if (playing || drag || marquee || pickDrag) clearHoverPreviewRef.current();
  }, [playing, drag, marquee, pickDrag]);

  const isEmptyLaneTarget = (target: Element | null) => {
    if (!target?.closest('[data-timeline-track-lane], .cc-caption-track-lane')) return false;
    if (target.closest('[data-timeline-clip], .cc-transition-marker, .cc-caption-track-cue, [data-caption-selection-owner]')) {
      return false;
    }
    return true;
  };

  const startPanGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!element) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    panGestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originScrollLeft: element.scrollLeft,
      originScrollTop: element.scrollTop,
    };
    element.style.cursor = 'grabbing';
    suppressFollow();
  };

  const updatePanGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = panGestureRef.current;
    const element = scrollRef.current;
    if (!gesture || !element || gesture.pointerId !== event.pointerId) return;
    element.scrollLeft = gesture.originScrollLeft - (event.clientX - gesture.startX);
    element.scrollTop = gesture.originScrollTop - (event.clientY - gesture.startY);
  };

  const finishPanGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = panGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    panGestureRef.current = null;
    const element = scrollRef.current;
    if (element) element.style.cursor = '';
  };

  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      return !!target.closest('input, textarea, select, [contenteditable="true"]');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' && event.key !== ' ') return;
      if (event.repeat || isTypingTarget(event.target)) return;
      spacePanArmedRef.current = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space' && event.key !== ' ') return;
      spacePanArmedRef.current = false;
    };
    const onBlur = () => { spacePanArmedRef.current = false; };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const startSeekGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || (event.button === 0 && spacePanArmedRef.current)) {
      startPanGesture(event);
      return;
    }
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!isEmptyLaneTarget(target)) return;
    // Additive modifiers are reserved for rubber-band marquee (TrackLane).
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    const scrubbing = !pickMode;
    seekGestureRef.current = {
      pointerId: event.pointerId,
      button: event.button,
      startX: event.clientX,
      startY: event.clientY,
      dragged: false,
      scrubbing,
    };
    if (scrubbing) {
      event.currentTarget.setPointerCapture(event.pointerId);
      event.stopPropagation();
      const frame = clampSeekFrameAtClientX(event.clientX);
      if (frame !== null) seekPointerFrame(frame);
    }
  };
  const updateSeekGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panGestureRef.current?.pointerId === event.pointerId) {
      updatePanGesture(event);
      return;
    }
    const gesture = seekGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!gesture.dragged) {
      gesture.dragged = timelineGestureHasDragged(
        gesture.startX,
        gesture.startY,
        event.clientX,
        event.clientY,
      );
    }
    if (gesture.scrubbing) {
      // Clamp (not null-outside) so sticky snap can release past content edges.
      const frame = clampSeekFrameAtClientX(event.clientX);
      if (frame !== null) seekPointerFrame(frame);
    }
  };
  const finishSeekGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panGestureRef.current?.pointerId === event.pointerId) {
      finishPanGesture(event);
      return;
    }
    const gesture = seekGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    seekGestureRef.current = null;
    if (gesture.scrubbing) {
      endSeekSnap();
      return;
    }
    if (!timelinePointerShouldSeek(gesture.button, pickMode, gesture.dragged)) return;
    const frame = frameAtClientX(event.clientX);
    if (frame !== null) seekPointerFrame(frame);
    endSeekSnap();
  };
  useEffect(() => () => onHoverPreviewFrameChange?.(null), [onHoverPreviewFrameChange]);

  // blade (B): split the selected clip at the playhead. splitItem no-ops if the
  // playhead is outside the clip, so no guard needed here.
  const bladeSelected = () => { if (state.selectedId) commands.splitItem(state.selectedId, playheadRef.current); };
  // markers (manage_markers): add at the playhead + open its note editor
  const [editMarker, setEditMarker] = useState<string | null>(null);
  const markers = state.markers ?? [];
  // Shortcut API assembly + I/O interval/JKL shuttle/fragment clipboard (the whole machine is in useTimelineShortcuts)
  const { zoneIn, zoneOut, clipClipboard } = useTimelineShortcuts({
    shortcutApiRef, state, commands, playerRef, playheadRef, total,
    seekFrame, paintPlayhead, setEditMode, setSnapping, fitToView, zoomBy,
    bladeSelected, setEditMarker, fxClip, setFxClip,
    copySelectedCaptions: copyCaptionSelections, pasteCaptionClipboard, deleteSelectedCaptions,
  });

  const editing = markers.find((m) => m.id === editMarker) ?? null;
  const selectedIds = selectedIdsOf(state);
  const pinnedItemIds = useMemo(() => timelinePinnedItemIds(
    selectedIds,
    [drag?.id, pointer.penDrag?.itemId, ctxMenu?.id, libDropTarget, pickDrag?.item?.id],
    state.transitions ?? [],
  ), [
    ctxMenu?.id, drag?.id, libDropTarget, pickDrag?.item?.id, pointer.penDrag?.itemId,
    selectedIds, state.transitions,
  ]);

  return {
    state, commands, playerRef, onRecordVoiceover, onReviewItem, onDropExternalFiles,
    selectedCaptions, onSelectCaption, onMarqueeCaptionSelect,
    t, locale, total, empty, trackIds, indexes, innerRef, scrollRef,
    relinkInputRef, trackInsertInputRef, seekGestureRef,
    hoverPreviewFrame, captionSelectionMovePreview, setCaptionSelectionMovePreview,
    commitTimelineSelectionMove, zoom, setZoom, px, trackScale, metaOf,
    playheadRef, playheadLineRef, toolbarTimecodeRef, rulerTimecodeRef,
    paintPlayhead, playing, editMode, placeMode, setPlaceMode, snapping,
    captionsVisible, captionMenu, setCaptionMenu, trackMenu, setTrackMenu, transitionMenu, setTransitionMenu,
    duckMenu, setDuckMenu, captionError, setCaptionError,
    moveCaptionCue, openCaptionTrackMenu, openDuckTrackMenu,
    closeTrackDrillMenu, backFromTrackDrillMenu, recorder, toggleCaptions,
    pickMode, addSelectionToChat, ctxMenu, setCtxMenu, fxClip, setFxClip, clipJob, setClipJob,
    beginRelink, relinkFile, beginTrackInsert, insertTrackFiles, exportMg, convertToVideo,
    innerW, visibleWindow, rowHeightOf, tracksHeight,
    majorFrames, minorFrames, minorTicksPerMajor, rulerSpanFrames,
    frameFromClientX, trackFromClientY, copyCaptionSelections, pasteCaptionClipboard,
    pointer, drag, marquee, pickDrag, startPick, onPointerMove, onPointerUp, onPointerCancel,
    activeSelectionMovePreview, libDropTarget, setLibDropTarget,
    applyLibraryToClip, applyLibraryToTrack, seekTo, beginPlayheadScrub, endSeekSnap, seekSnapAt, fitToView,
    clearHoverPreview, updateHoverPreview, startSeekGesture, updateSeekGesture, finishSeekGesture,
    markers, zoneIn, zoneOut, editing, editMarker, setEditMarker, pinnedItemIds, clipClipboard,
  };
}
