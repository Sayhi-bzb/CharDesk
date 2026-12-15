import { replayPreviewChunks } from './replay-details-native.ts';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BoxRenderable, createTextAttributes, Renderable, RGBA, ScrollBoxRenderable,
  TextRenderable, StyledText, createCliRenderer, rgbToHex,
  type CliRenderer, type MouseEvent, type OptimizedBuffer,
} from '@opentui/core';
import { getTextCellWidth } from '@chardesk/protocol';
import { deriveContentNeutral, resolveContrastingColor } from '@chardesk/rendering/theme';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { CanvasHistoryProjection, replaySnapshot } from '../../packages/local-runtime/src/canvasHistory.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { TerminalSettingsStore } from '../../packages/terminal/src/settings.ts';
import { TIMELINE_CHROME_ROWS } from '../../packages/terminal/src/toolPanels.ts';
import { TerminalEdgeScroll } from '../../packages/terminal/src/edgeScroll.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { terminalKeyboardOptions } from '../../packages/terminal/src/inputModifiers.ts';
import { attachInputTrace } from '../../packages/terminal/src/inputTrace.ts';
import { createTerminalClipboardPort } from '../../packages/terminal/src/clipboard.ts';
import { createTextPreparation } from '../../packages/terminal/src/text.ts';
import { ACTIVITY_FRAMES_PER_SECOND } from '../../packages/terminal/src/activityTiming.ts';
import {
  createReplayEffects, DEFAULT_TIMELINE_ZOOM, playheadColor, timelineZoomSpan,
} from './replay-effects.ts';
import { createRecordingDiscovery, createRecordingSearch, readRecording, removeReplayRecording, REPLAY_HEARTBEAT_MS, REPLAY_STALE_MS, setReplayArchived, versionAt, type ReplayActivity, type ReplayCall } from './replay-recording.ts';
import { manageInterruptedReplay, openLiveRecording, type LiveRecording } from './replay-live.ts';
import { ReplayEditor } from './replay-edit.ts';
import { replayDetailSpans, replayDetailBounds, replayDetailTab, replayDetailTarget, type ReplayDetailRow } from './replay-details.ts';
import { replayRecordingTitle as recordingTitle, replayStatusText } from './replay-status.ts';
import { ReplayTrackScroll } from './replay-scroll.ts';
import { ReplayScrollText } from './replay-scroll-text.ts';
import {
  paintReplayActivity, ReplayTimelineState, replayActivityEntries,
  sameReplayActivityEntry,
} from './replay-activity-view.ts';
import {
  HUMAN_REPLAY_LANE, liveTimelineColumn, paintReplayLane,
  replayActionAgent, replayActionName, replayActionPick, replayActionsAtColumn,
  replayActionViewport, replayHumanActions, replayLiveCellDuration, replayPlayheadActionColumn, replayRuler,
  replayTimelineKinds, replayTimelineLeft, replayTrackLabel,
  timelineColumn,
  replayZoomTrack, zoomedTimelineStart, type ReplayTimelineAction, type ReplayTrackAction,
} from './replay-timeline.ts';
import type { ReplayAnimationInterval } from './replay-sampler.ts';
import { replayJumpTarget, replayInspectorRows, replayStep, replayActivityBucket, replayActivityRow, replayPlaybackLabel, replayPlaybackRates as playbackRates,
  replayTimeAtColumn, replayTimelineLayout } from './replay-view.ts';
import { ReplayWorkspaceStore } from './replay-workspace.ts';

export async function inspectReplay(values: { run?: string; root?: string[] }, library: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('Open Replay in an interactive terminal. See chardesk replay --help.');
  const discover = createRecordingDiscovery(
    values.root?.map((root) => resolve(root)) ?? [library], Boolean(values.root)
  );
  let pendingDiscovery: ReturnType<typeof discover> | undefined;
  const discoverOnce = () => pendingDiscovery ??= discover().finally(() => { pendingDiscovery = undefined; });
  let runs = await discoverOnce();
  let searchRuns = createRecordingSearch(runs);

  async function refreshRecords(signal?: AbortSignal) {
    const next = await discoverOnce();
    if (signal?.aborted) return false;
    const changed = next.length !== runs.length || next.some((record, index) => {
      const previous = runs[index];
      return record.directory !== previous?.directory || record.revision !== previous.revision ||
        record.archived !== previous.archived || record.live !== previous.live;
    });
    if (changed) {
      runs = next;
      searchRuns = createRecordingSearch(runs);
    }
    return changed;
  }

  async function watchRecords(update: (error?: string) => void, signal: AbortSignal) {
    let previousError: string | undefined;
    while (!signal.aborted) {
      let changed = false;
      let error: string | undefined;
      try {
        changed = await refreshRecords(signal);
      } catch (cause) {
        if (signal.aborted) return;
        error = cause instanceof Error ? cause.message : String(cause);
      }
      if (signal.aborted) return;
      if (changed || previousError !== error) update(error);
      previousError = error;
      try { await delay(1000, undefined, { signal, ref: false }); }
      catch { return; }
    }
  }
  const paths = resolveAppPaths();
  const state = new ReplayWorkspaceStore(join(paths.state, 'replay'));
  const [savedWorkspace, settings] = await Promise.all([
    state.readWorkspace(),
    TerminalSettingsStore.load(join(paths.config, 'replay.json')),
  ]);
  const workspace = TerminalWorkspace.empty({
    prepareText: (text, state) => createTextPreparation(settings.values.pasteMode,
      () => canvas.appearance.ensurePalette(), settings.renderProfile)(text, state),
  });
  const renderer = await createCliRenderer({
    exitOnCtrlC: true, useMouse: true,
    useKittyKeyboard: terminalKeyboardOptions(process.env.TERM_PROGRAM),
  });
  const canvas = new CanvasSurface(
    renderer, workspace.model, 'CharDesk Replay', undefined, undefined, undefined, settings
  );
  canvas.hasDocument = false;
  canvas.focusable = true;
  const hiddenAgents = new Set<string>();
  const effects = createReplayEffects(canvas);
  const model = workspace.model;
  const replayEditor = new ReplayEditor(canvas, (connection, error) => {
    if (destroyed || !live?.following || live.source.edit?.token !== connection.token) return;
    stop();
    canvas.setTool('hand');
    canvas.feedback.show(() => canvas.t('Live edit interrupted'), 'error',
      error instanceof Error ? error.message : String(error));
  });
  let projection = new CanvasHistoryProjection([]);
  const box = {
    position: 'absolute', flexDirection: 'column', zIndex: 2,
  } as const;
  const detail = new BoxRenderable(renderer, {
    ...box, visible: false, zIndex: 3,
    border: true, borderStyle: 'single', borderColor: canvas.colors.muted, focusedBorderColor: canvas.colors.accent,
    titleColor: canvas.colors.foreground,
    backgroundColor: canvas.colors.chrome,
  });
  detail.title = ' Action ';
  const detailTabs = new ScrollBoxRenderable(renderer, {
    height: 1, flexShrink: 0, scrollX: true, scrollY: false,
    contentOptions: { flexDirection: 'row' },
    horizontalScrollbarOptions: { visible: false },
    verticalScrollbarOptions: { visible: false },
  });
  const detailTabText = new ReplayScrollText(renderer, detailTabs, 'horizontal');
  const detailBody = new ScrollBoxRenderable(renderer, {
    flexGrow: 1, minHeight: 0, scrollX: true,
    horizontalScrollbarOptions: { showArrows: false, height: 1, trackOptions: { foregroundColor: canvas.colors.foreground, backgroundColor: canvas.colors.chrome } },
    verticalScrollbarOptions: { showArrows: false, width: 1, trackOptions: { foregroundColor: canvas.colors.foreground, backgroundColor: canvas.colors.chrome } },
  });
  const detailText = new TextRenderable(renderer, {
    flexShrink: 0, wrapMode: 'none', fg: canvas.colors.foreground,
    onMouseDown: (event) => {
      if (event.button !== 0) return;
      const row = detailInteractiveRows.get(event.y - detailText.screenY);
      const column = event.x - detailText.screenX;
      if (row?.inputToggle !== undefined && column >= 0 && column < row.text.length) {
        if (!expandedDetailInputs.delete(row.inputToggle)) expandedDetailInputs.add(row.inputToggle);
        setDetailAgent(detailAgent, false, true);
        return;
      }
      const target = row && replayDetailTarget(row, column);
      if (target) jumpToAction(target.action, target.version);
    },
  });
  const timeline = new BoxRenderable(renderer, {
    ...box, left: 0, top: 0, height: TIMELINE_CHROME_ROWS + 1, visible: false,
    backgroundColor: canvas.colors.chrome,
  });
  let laneStart = 5;
  let timelineColumns = 0;
  const scrollbarWidth = 1;
  const playWidth = 8;
  const playbackRow = new BoxRenderable(renderer, { height: 1, flexShrink: 0, flexDirection: 'row' });
  const timelineBody = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: 'row', minHeight: 0 });
  const timelineLeft = new BoxRenderable(renderer, { flexShrink: 0, flexDirection: 'column' });
  const axis = new BoxRenderable(renderer, { height: 1, flexShrink: 0, flexDirection: 'row' });
  const rulerGutter = new BoxRenderable(renderer, { width: laneStart, flexShrink: 0 });
  const rulerEndGutter = new BoxRenderable(renderer, { width: scrollbarWidth, flexShrink: 0, visible: false });
  const playbackButton = new TextRenderable(renderer, {
    width: playWidth, fg: canvas.colors.foreground, content: '[Play]',
    onMouseDown: (event) => {
      if (event.button !== 0 || !recording) return;
      togglePlayback();
      focusFloating(ruler);
    },
  });
  const speedButton = new TextRenderable(renderer, {
    width: 7, flexShrink: 0, fg: canvas.colors.foreground, content: `[${savedWorkspace.playbackRate}×]`,
    onMouseDown: (event) => {
      if (event.button !== 0 || !recording) return;
      cyclePlaybackRate();
      focusFloating(ruler);
    },
  });
  const label = new TextRenderable(renderer, {
    flexShrink: 1, minWidth: 0, paddingRight: 1, truncate: true, fg: canvas.colors.muted,
  });
  const liveButton = new TextRenderable(renderer, {
    width: 10, flexShrink: 0, visible: false, fg: canvas.colors.foreground,
    onMouseDown: (event) => { if (event.button === 0 && live && !live.interrupted) goLive(); },
  });
  const toolbarSpacer = new BoxRenderable(renderer, { flexGrow: 1, minWidth: 0 });
  const lanes = new ScrollBoxRenderable(renderer, {
    height: 1,
    scrollX: false,
    horizontalScrollbarOptions: { visible: false },
    verticalScrollbarOptions: {
      visible: false,
      width: scrollbarWidth,
      showArrows: false,
      trackOptions: scrollbarColors(),
    },
  });


  let recording: Awaited<ReturnType<typeof readRecording>> | undefined;
  let start = 0;
  let end = 1;
  let time = 0;
  let zoom = DEFAULT_TIMELINE_ZOOM;
  let timelineStart = 0;
  let showing: number | undefined;
  let request = 0;
  let loading = false;
  let selected: ReplayTimelineAction | undefined;
  let tracks: ParticipantLane[] = [];
  let participantIds: string[] = [];
  let timelineState = new ReplayTimelineState();

  let activityMode = false;
  let activityListWidth = 0;
  let actionRows = visibleActionRows();
  let humanActions: ReturnType<typeof replayHumanActions> = [];
  let humanVersionCount = 0;
  let disposePlaybackTick: (() => void) | undefined;
  let live: {
    source: LiveRecording;
    abort: AbortController;
    following: boolean;
    interrupted: boolean;
    visualEnd: number;
  } | undefined;
  let playbackRateIndex = playbackRates.indexOf(savedWorkspace.playbackRate);
  let playbackAnchor = { time: 0, clock: 0 };
  let followPlayback = true;
  let message = runs.length ? 'Choose a recording' : 'No recordings with Canvas history';
  let destroyed = false;
  let editDrain: Promise<void> | undefined;
  let detailOpen = false;
  let detailGeometry: ReturnType<typeof replayDetailBounds>;
  let detailCopy = '';
  let detailPaintKey = '';
  let detailAgent: string | undefined;
  let detailGroups = new Map<string, ReplayTimelineAction[]>();
  let detailTabIds: string[] = [];
  let detailTabOffsets = [0];
  let detailTabIndexes = new Map<string, number>();
  let detailColumn: ReplayTimelineAction[] | undefined;
  const detailInteractiveRows = new Map<number, ReplayDetailRow>();
  const expandedDetailInputs = new Set<string>();

  let currentRun: string | undefined;
  let lastOpened = savedWorkspace.lastRecording;
  let timelineOpen = savedWorkspace.timelineOpen;
  const safeText = (value: string) => value.replace(/\p{Cc}/gu, (char) => char === '\n' ? char : ' ');
  const duration = () => Math.max(1, end - start);
  const timelineCellMs = () => live ? replayLiveCellDuration(zoom) : undefined;
  function updateTimelineColumns(width: number, rows: number) {
    const { columns: next, listWidth } = trackLayout().fit(width, rows);
    activityListWidth = listWidth;
    if (next === timelineColumns) return false;
    const previousSpan = timelineSpan();
    const anchorPlayhead = timelineColumns > 0 && live && !live.following &&
      time >= timelineStart && time <= timelineEnd();
    timelineColumns = next;
    if (recording) positionTimeline(anchorPlayhead
      ? zoomedTimelineStart(time, timelineStart, previousSpan, timelineSpan()) : timelineStart);
    return true;
  }
  const timelineSpan = () => live
    ? Math.max(1, timelineColumns - 2) * replayLiveCellDuration(zoom)
    : timelineZoomSpan(duration(), zoom);
  const canZoom = () => Boolean(live) || timelineZoomSpan(duration(), 1) < duration();
  const timelineEnd = () => live
    ? timelineStart + timelineSpan() + replayLiveCellDuration(zoom) - 1
    : timelineStart + timelineSpan();

  function scrollbarColors() {
    const { colors, palette, canvasTheme } = canvas.appearance.getSnapshot();
    const track = palette || canvasTheme
      ? RGBA.fromHex(deriveContentNeutral({
        foreground: rgbToHex(colors.foreground),
        background: rgbToHex(colors.chrome),
      }, 0.22, 1.7))
      : colors.muted;
    return { foregroundColor: colors.foreground, backgroundColor: track };
  }

  const detachAppearance = canvas.appearance.subscribe(() => {
    const colors = canvas.colors;
    timeline.backgroundColor = colors.chrome;
    detail.backgroundColor = colors.chrome;
    detail.borderColor = colors.muted;
    detail.focusedBorderColor = colors.accent;
    detail.titleColor = colors.foreground;
    detailText.fg = colors.foreground;
    const detailTrack = { foregroundColor: colors.foreground, backgroundColor: colors.chrome };
    detailBody.verticalScrollBar.trackOptions = detailTrack;
    detailBody.horizontalScrollBar.trackOptions = detailTrack;
    layoutDetailTabs();
    paintDetailTabs();
    playbackButton.fg = recording ? colors.foreground : colors.muted;
    speedButton.fg = playbackButton.fg;
    label.fg = colors.muted;
    liveButton.fg = live?.following ? colors.danger : colors.foreground;
    lanes.verticalScrollBar.trackOptions = scrollbarColors();
    activityList.verticalScrollBar.trackOptions = scrollbarColors();
    if (activityMode) {
      activityChart.requestRender();
      refreshActivityList();
    }
    for (const track of tracks) track.requestRender();
  });

  function playheadColumn(width: number) {
    if (live?.following) return width - 1;
    if (time < timelineStart || time > timelineEnd()) return -1;
    if (!live) return timelineColumn(time, timelineStart, timelineSpan(), width);
    const column = liveTimelineColumn(time, timelineStart, start, replayLiveCellDuration(zoom));
    return column === width - 2 ? width - 1 : column;
  }

  function timeAtColumn(x: number, width: number) {
    return replayTimeAtColumn(x, width, timelineStart, timelineSpan(), timelineCellMs());
  }

  function positionTimeline(at = timelineStart) {
    timelineStart = replayTimelineLeft(at, {
      start, end, span: timelineSpan(), cellMs: timelineCellMs(), following: live?.following,
    });
  }

  function followLivePlayhead() {
    positionTimeline();
    seek(end);
  }

  function panTimeline(at: number) {
    if (!recording) return;
    if (live?.following) stop();
    const previous = timelineStart;
    positionTimeline(Math.round(at));
    if (previous === timelineStart) return;
    followPlayback = false;
    renderTimeline();
  }

  const panByScroll = (delta: number) => panTimeline(timelineStart + delta * timelineSpan() / 12);
  const trackScroll = new ReplayTrackScroll(renderer.clock, panByScroll);
  let playheadDrag: { owner: Renderable; column: number; width: number; started: boolean } | undefined;
  const playheadEdgeScroll = new TerminalEdgeScroll(renderer.clock, (columns) => {
    if (!playheadDrag || !columns) return;
    const { column, width } = playheadDrag;
    positionTimeline(Math.round(timeAtColumn(columns, width)));
    seekPlayheadAtPointer(column, width);
  });

  function cancelPlayheadDrag() {
    playheadDrag = undefined;
    playheadEdgeScroll.stop();
  }

  function seekPlayheadAtPointer(column: number, width: number) {
    seek(timeAtColumn(Math.max(0, Math.min(width - 1, column)), width));
  }

  function grabPlayhead(owner: Renderable, column: number, width: number) {
    cancelPlayheadDrag();
    const head = playheadColumn(width);
    if (column < 0 || column >= width || column !== head) return false;
    playheadDrag = { owner, column, width, started: false };
    return true;
  }

  function moveGrabbedPlayhead(owner: Renderable, column: number) {
    const drag = playheadDrag;
    if (drag?.owner !== owner) return false;
    const target = timeAtColumn(Math.max(0, Math.min(drag.width - 1, column)), drag.width);
    if (!drag.started) {
      stop();
      drag.started = true;
    }
    drag.column = column;
    seek(target);
    playheadEdgeScroll.update({
      clientPoint: { x: column, y: 0 },
      getBounds: () => ({ left: 0, top: -1, width: drag.width - 1, height: 2 }),
      isEnabled: () => playheadDrag === drag && timeline.visible && !canvas.panel &&
        (drag.column < drag.width / 2 ? timelineStart > start : timelineEnd() < end),
      onCameraMove: () => {},
    });
    return true;
  }

  function releasePlayhead(owner: Renderable) {
    if (playheadDrag?.owner === owner) cancelPlayheadDrag();
  }

  function horizontalScroll(event: MouseEvent) {
    const { scroll } = event;
    if (!scroll) return 0;
    const direction = scroll.direction;
    const left = direction === 'left' || (event.modifiers.shift && direction === 'up');
    const right = direction === 'right' || (event.modifiers.shift && direction === 'down');
    return (left ? -1 : right ? 1 : 0) * Math.max(1, Math.abs(scroll.delta));
  }

  function scrollTimeline(event: MouseEvent) {
    const delta = horizontalScroll(event);
    if (!delta) return;
    zoomSlider.endDrag();
    trackScroll.reset();
    event.stopPropagation();
    panByScroll(delta);
  }

  function scrollTrack(event: MouseEvent) {
    if (!event.scroll) return;
    if (event.modifiers.shift) {
      scrollTimeline(event);
      return;
    }
    const delta = horizontalScroll(event);
    if (delta && timelineSpan() >= duration()) {
      event.stopPropagation();
      return;
    }
    if (!trackScroll.handle(delta ? 'horizontal' : 'vertical', delta)) event.stopPropagation();
  }

  function setZoom(value: number) {
    if (!recording || !canZoom()) return;
    trackScroll.reset();
    const next = Math.max(0, Math.min(1, value));
    const previousSpan = timelineSpan();
    zoom = next;
    if (live?.following) followLivePlayhead();
    else positionTimeline(zoomedTimelineStart(time, timelineStart, previousSpan, timelineSpan()));
    zoomSlider.requestRender();
    renderTimeline();
  }

  class TimelineZoom extends Renderable {
    #dragging = false;

    constructor(ctx: CliRenderer) {
      super(ctx, {
        height: 1, width: '28%', minWidth: 4, maxWidth: 34, flexShrink: 0, buffered: true,
        onMouseDown: (event) => {
          this.endDrag();
          if (event.button !== 0 || !recording || !canZoom() || event.y !== this.screenY ||
              event.x < this.screenX || event.x >= this.screenX + this.width) return;
          this.#dragging = true;
          this.dragTo(event.x);
          focusFloating(this);
        },
        onMouseDrag: (event) => {
          if (!this.#dragging) return;
          if (event.y !== this.screenY) {
            this.endDrag();
            return;
          }
          this.dragTo(event.x);
        },
        onMouseUp: () => this.endDrag(),
        onMouseDragEnd: () => this.endDrag(),
      });
      this.focusable = true;
    }

    dragTo(x: number) {
      setZoom((x - this.screenX) / Math.max(1, this.width - 1));
    }

    endDrag() {
      this.#dragging = false;
    }

    protected override renderSelf(buffer: OptimizedBuffer) {
      const { chrome, foreground, muted } = canvas.colors;
      buffer.clear(chrome);
      if (!recording || this.width < 1) return;
      buffer.drawText(replayZoomTrack(zoom, this.width), 0, 0, canZoom() ? foreground : muted, chrome);
    }
  }

  class TimelineRuler extends Renderable {
    #press?: { x: number; start: number; head: boolean; dragged: boolean };

    constructor(ctx: CliRenderer) {
      super(ctx, {
        height: 1, flexGrow: 1, buffered: true,
        onMouseDown: (event) => {
          if (event.button !== 0 || !recording) return;
          zoomSlider.endDrag();
          this.#press = {
            x: event.x, start: timelineStart,
            dragged: false,
            head: grabPlayhead(this, event.x - this.screenX, this.width),
          };
          focusFloating(this);
        },
        onMouseDrag: (event) => {
          const press = this.#press;
          if (!press) return;
          if (event.x !== press.x) press.dragged = true;
          if (!press.dragged) return;
          if (press.head) moveGrabbedPlayhead(this, event.x - this.screenX);
          else
            panTimeline(press.start + (press.x - event.x) * timelineSpan() / Math.max(1, this.width - 1));
        },
        onMouseUp: (event) => {
          const press = this.#endPress();
          if (press && !press.dragged && event.x === press.x) {
            const target = timeAtColumn(event.x - this.screenX, this.width);
            stop();
            seek(target);
          }
        },
        onMouseDragEnd: () => this.#endPress(),
        onMouseMove: () => this.#endPress(),
        onMouseScroll: scrollTimeline,
      });
      this.focusable = true;
    }

    #endPress() {
      const press = this.#press;
      this.#press = undefined;
      releasePlayhead(this);
      return press;
    }

    protected override renderSelf(buffer: OptimizedBuffer) {
      const { chrome, foreground, muted } = canvas.colors;
      buffer.clear(chrome);
      if (!recording || this.width < 1) return;
      const { marks, head } = replayRuler(start, timelineStart, timelineSpan(), this.width, time, Boolean(live?.following),
        timelineCellMs());
      buffer.drawText(marks, 0, 0, muted, chrome);
      if (head >= 0) buffer.drawText('┃', head, 0, foreground, chrome);
    }
  }

  const ruler = new TimelineRuler(renderer);
  const zoomSlider = new TimelineZoom(renderer);

  class ActivityChart extends Renderable {
    #pressed = false;
    #dragged = false;

    constructor(ctx: CliRenderer) {
      super(ctx, {
        height: 1, width: '100%', buffered: true, visible: false,
        onMouseDown: event => {
          if (event.button !== 0 || !recording) return;
          this.#pressed = true;
          this.#dragged = false;
          grabPlayhead(this, this.#column(event), timelineColumns);
          focusFloating(ruler);
        },
        onMouseDrag: event => {
          if (!this.#pressed) return;
          this.#dragged = true;
          moveGrabbedPlayhead(this, this.#column(event));
        },
        onMouseUp: () => {
          if (this.#pressed && !this.#dragged) {
            const column = Math.max(0, Math.min(timelineColumns - 1, this.#pointerColumn));
            const target = timeAtColumn(column, timelineColumns);
            stop();
            seek(target);
          }
          this.cancel();
        },
        onMouseDragEnd: () => this.cancel(),
        onMouseScroll: scrollTimeline,
      });
    }

    #pointerColumn = 0;

    #column(event: MouseEvent) {
      return this.#pointerColumn = event.x - this.screenX - laneStart;
    }

    cancel() {
      this.#pressed = false;
      releasePlayhead(this);
    }

    protected override renderSelf(buffer: OptimizedBuffer) {
      const { chrome, accent, foreground, muted } = canvas.colors;
      buffer.clear(chrome);
      if (!recording || timelineColumns < 1) return;
      const projection = getTimelineProjection();
      paintReplayActivity(projection.counts(hiddenAgents), projection.byAgent.get(HUMAN_REPLAY_LANE) ?? [], {
        height: this.height, head: playheadColumn(timelineColumns), showOrigin: timelineStart === start,
      }, { bar: accent, head: foreground, muted },
      (glyph, x, y, ink) => buffer.drawText(glyph, x, y, ink, chrome));
    }
  }

  const activityChart = new ActivityChart(renderer);
  const activityDivider = new BoxRenderable(renderer, { width: 1, flexShrink: 0, visible: false });
  const activityPane = new BoxRenderable(renderer, { flexShrink: 0, flexDirection: 'column', visible: false });
  const activityHeading = new BoxRenderable(renderer, {
    height: 1, flexShrink: 0, flexDirection: 'row', justifyContent: 'space-between', gap: 1,
  });
  const activityDuration = new TextRenderable(renderer, { minWidth: 0, truncate: true });
  const activityAgentCount = new TextRenderable(renderer, { flexShrink: 0 });
  const activityList = new ScrollBoxRenderable(renderer, {
    flexGrow: 1, minHeight: 0,
    verticalScrollbarOptions: { showArrows: false, trackOptions: scrollbarColors() },
    horizontalScrollbarOptions: { visible: false },
  });
  const activityListText = new ReplayScrollText(renderer, activityList, 'vertical');

  function cancelTimelineGestures() {
    zoomSlider.endDrag();
    activityChart.cancel();
    cancelPlayheadDrag();
    trackScroll.reset();
  }
  renderer.root.add(canvas);
  renderer.root.add(timeline);
  renderer.root.add(detail);
  detail.add(detailTabs);
  detail.add(detailBody);
  detailBody.add(detailText);
  timeline.add(playbackRow);
  timeline.add(timelineBody);
  timelineBody.add(timelineLeft);
  timelineBody.add(activityDivider);
  timelineBody.add(activityPane);
  timelineLeft.add(axis);
  timelineLeft.add(lanes);
  timelineLeft.add(activityChart);
  activityPane.add(activityHeading);
  activityHeading.add(activityDuration);
  activityHeading.add(activityAgentCount);
  activityPane.add(activityList);
  playbackRow.add(playbackButton);
  playbackRow.add(label);
  playbackRow.add(speedButton);
  playbackRow.add(toolbarSpacer);
  playbackRow.add(liveButton);
  playbackRow.add(zoomSlider);
  axis.add(rulerGutter);
  axis.add(ruler);
  axis.add(rulerEndGutter);

  function visibleActionRows() {
    return replayTimelineKinds(settings.replayToolCalls, settings.replayTimelineAnimations);
  }

  function updateTimelineIndex(calls: readonly ReplayCall[], activities: readonly ReplayActivity[],
    intervals: readonly ReplayAnimationInterval[]) {
    timelineState.append(calls, activities, intervals, humanActions, recording?.historyThrough);
    const hasHuman = humanActions.length > 0;
    if (participantIds.length !== timelineState.agents.size + Number(hasHuman)) {
      participantIds = [...(hasHuman ? [HUMAN_REPLAY_LANE] : []), ...timelineState.agents];
    }
  }

  function getTimelineProjection() {
    return timelineState.project({ start, end, time, left: timelineStart, span: timelineSpan(), width: timelineColumns,
      kinds: actionRows, following: Boolean(live?.following), cellMs: timelineCellMs() });
  }

  function activityActionColumn() {
    return replayPlayheadActionColumn(playheadColumn(timelineColumns), timelineColumns, Boolean(live));
  }

  type ActivityColumn = { start: number; duration: number; entries: ReplayTimelineAction[]; agents: number };
  let displayedActivityColumn: ActivityColumn | undefined;
  let activityListMatches: ReplayTimelineAction[] | undefined;
  let activityListAppearance = -1;
  let activityListSelection: ReplayTimelineAction | undefined;
  const replayAgentCount = () => participantIds.length - Number(humanActions.length > 0);
  const noHiddenAgents = new Set<string>();

  function refreshActivityList() {
    if (!activityPane.visible) return;
    const projection = getTimelineProjection();
    const column = activityActionColumn();
    const { colors, palette, revision } = canvas.appearance.getSnapshot();
    const window = column < 0 ? undefined : replayActivityBucket(column, timelineColumns, timelineStart, timelineSpan(), timelineCellMs());
    const matched = projection.actionsAt(column, hiddenAgents);
    const sameBucket = displayedActivityColumn?.start === window?.start && displayedActivityColumn?.duration === window?.duration;
    const sameEntries = activityListMatches === matched;
    if (sameBucket && sameEntries && activityListAppearance === revision && activityListSelection === selected) return;
    const entries = sameEntries && displayedActivityColumn ? displayedActivityColumn.entries : replayActivityEntries(matched);
    activityListMatches = matched;
    activityListAppearance = revision;
    activityListSelection = selected;
    displayedActivityColumn = window && {
      ...window, entries, agents: projection.counts(hiddenAgents)[column] ?? 0,
    };
    const bucket = displayedActivityColumn;
    activityDuration.fg = colors.foreground;
    activityAgentCount.fg = colors.foreground;
    activityDuration.content = window ? window.label : '';
    activityAgentCount.content = bucket ? String(bucket.agents) : '';
    const activeColors = palette || (colors.foreground.intent === 'rgb' && colors.chrome.intent === 'rgb')
      ? { fg: RGBA.fromHex(rgbToHex(colors.chrome)), bg: RGBA.fromHex(rgbToHex(colors.foreground)) }
      : { fg: colors.selectionForeground, bg: colors.selection };
    const rows = bucket?.entries ?? [];
    activityListText.update(Math.max(1, rows.length), (first, last, rowWidth) => ({
      offset: first,
      content: new StyledText(rows.length ? rows.slice(first, last).flatMap((action, index) => {
        const { number, color } = trackPresentation(replayActionAgent(action));
        const { timeLabel, description, failed } = replayActivityRow(action, start, number, rowWidth);
        const newline = first + index + 1 === last ? '' : '\n';
        if (sameReplayActivityEntry(action, selected)) {
          return [{ __isChunk: true as const,
            text: timeLabel + number + description + newline,
            ...activeColors }];
        }
        return [
          { __isChunk: true as const, text: timeLabel, fg: colors.muted },
          { __isChunk: true as const, text: number, fg: color },
          { __isChunk: true as const, text: description + newline,
            fg: failed ? colors.danger : colors.foreground },
        ];
      }) : [{ __isChunk: true, text: canvas.t('No actions in this column'), fg: colors.foreground }]),
    }), index => {
      const action = rows[index];
      if (action) showDetails(action);
    });
    if (!sameBucket) activityList.scrollTo(0);
  }

  function trackLayout() {
    return replayTimelineLayout(replayAgentCount(), actionRows, humanActions.length > 0);
  }

  function syncTrackLayout() {
    actionRows = visibleActionRows();
    const { activity: next, gutter } = trackLayout();
    if (next !== activityMode) {
      activityMode = next;
      cancelTimelineGestures();
      if (activityList.focused) focusFloating(ruler);
    }
    const trackIds = activityMode ? [] : participantIds;
    if (tracks.length !== trackIds.length || tracks.some((track, index) => track.agentId !== trackIds[index])) {
      const existing = new Map(tracks.map(track => [track.agentId, track]));
      const keep = new Set(trackIds);
      for (const track of tracks) if (!keep.has(track.agentId)) track.destroy();
      tracks = trackIds.map((id, index) => {
        const track = existing.get(id);
        if (track) return track;
        const lane = new ParticipantLane(renderer, id);
        lanes.add(lane, index);
        return lane;
      });
    }
    lanes.visible = !activityMode;
    activityChart.visible = activityMode;
    laneStart = gutter;
    rulerGutter.width = laneStart;
    for (const track of tracks) {
      track.height = track.rows.length;
      track.visible = track.rows.length > 0;
    }
    const panel = canvas.viewportLayout.timeline;
    if (panel) updateTimelineColumns(panel.width, panel.height - TIMELINE_CHROME_ROWS);
    canvas.requestRender();
  }

  function roleInk(background: RGBA) {
    return RGBA.fromHex(resolveContrastingColor('#ffffff', rgbToHex(background), 4.5));
  }

  class ParticipantLane extends Renderable {
    #press?: { x: number; row: number; head: boolean; dragged: boolean };
    #paintedCells?: string;

    constructor(ctx: CliRenderer, readonly agentId: string) {
      super(ctx, {
        height: actionRows.length, width: '100%', buffered: true, visible: actionRows.length > 0,
        onMouseDown: (event) => {
          if (event.button !== 0) return;
          const x = this.trackX(event);
          const head = grabPlayhead(this, x, this.width - laneStart);
          this.#press = { x, row: event.y - this.screenY, head, dragged: false };
        },
        onMouseDrag: (event) => {
          const press = this.#press;
          if (!press?.head || !moveGrabbedPlayhead(this, this.trackX(event))) {
            this.#press = undefined;
            return;
          }
          press.dragged = true;
        },
        onMouseUp: (event) => {
          const press = this.#endPress();
          if (press && !press.dragged && press.x === this.trackX(event) && press.row === event.y - this.screenY) {
            if (press.x < 0) this.toggleVisibility();
            else this.pick(press.x, press.row);
          }
        },
        onMouseDragEnd: () => this.#endPress(),
        onMouseMove: () => this.#endPress(),
        onMouseScroll: scrollTrack,
      });
    }

    get human() { return this.agentId === HUMAN_REPLAY_LANE; }
    get rows(): readonly ReplayTimelineAction['kind'][] { return this.human ? ['human'] : actionRows; }

    #endPress() {
      const press = this.#press;
      this.#press = undefined;
      releasePlayhead(this);
      return press;
    }

    trackX(event: MouseEvent) {
      return event.x - this.screenX - laneStart;
    }

    #headColumn() {
      return playheadColumn(this.width - laneStart);
    }

    toggleVisibility() {
      if (this.human) return;
      if (!hiddenAgents.delete(this.agentId)) hiddenAgents.add(this.agentId);
      this.requestRender();
      canvas.requestRender();
    }

    pick(x: number, row: number) {
      const kind = this.rows[row];
      if (!kind) return;
      const pick = replayActionPick(this.#actionsAtColumn(kind, x));
      if (pick?.kind === 'action') jumpToAction(pick.action);
      else if (pick?.kind === 'column') {
        stop();
        detailAgent = this.agentId;
        selected = undefined;
        if (x === this.#playheadActionColumn()) renderTimeline();
        else seekPlayheadAtPointer(x, this.width - laneStart);
        updateStatus();
        if (!detailOpen) focusFloating(ruler);
      }
    }

    #playheadActionColumn() {
      return replayPlayheadActionColumn(this.#headColumn(), this.width - laneStart, Boolean(live));
    }

    #actionsAtColumn(kind: ReplayTimelineAction['kind'], column: number) {
      return replayActionsAtColumn(this.projectedActions(kind), column);
    }

    projectedActions(kind: ReplayTimelineAction['kind']) {
      return (getTimelineProjection().byAgent.get(this.agentId) ?? []).filter(item => item.action.kind === kind);
    }

    #visibleActions() {
      return this.rows.map(kind => this.projectedActions(kind).map(action => replayTrackLabel(action, Boolean(live?.interrupted))));
    }

    #paintKey(actions: readonly ReplayTrackAction[][]) {
      return JSON.stringify([this.width, laneStart, this.#headColumn(), live?.following, timelineStart === start,
        hiddenAgents.has(this.agentId), actions]);
    }

    refreshLive() {
      if (this.#paintedCells !== this.#paintKey(this.#visibleActions())) this.requestRender();
    }

    protected override renderSelf(buffer: OptimizedBuffer) {
      const { chrome: background, foreground, muted } = canvas.colors;
      buffer.clear(background);
      if (this.width <= laneStart) return;
      const visible = !hiddenAgents.has(this.agentId);
      const { number, color } = trackPresentation(this.agentId);
      const ink = visible ? color : scrollbarColors().backgroundColor;
      const textColor = roleInk(ink);
      const head = this.#headColumn();
      buffer.drawText(this.human ? number : `${visible ? '◉' : '○'} ${number}`, 0, 0,
        this.human ? foreground : visible ? color : muted, background);
      const actions = this.#visibleActions();
      this.#paintedCells = live ? this.#paintKey(actions) : undefined;
      for (const [row, rowActions] of actions.entries()) {
        if (!this.human && actionRows[0] === 'call')
          buffer.drawText(actionRows[row] === 'call' ? 'Tool' : 'Anim', laneStart - 5, row, muted, background);
        paintReplayLane(rowActions, {
          gutter: laneStart, head, live: Boolean(live), showOrigin: timelineStart === start,
        }, {
          range: ink, label: textColor, accent: playheadColor(ink), muted, foreground, background,
        }, (text, x, fg, bg) => buffer.drawText(text, x, row, fg, bg),
        (x, width, color) => buffer.fillRect(x, row, width, 1, color));
      }
    }
  }

  function trackPresentation(id: string) {
    if (id !== HUMAN_REPLAY_LANE) return effects.agentPresentation(id);
    const { colors, palette } = canvas.appearance.getSnapshot();
    const color = colors.foreground.intent === 'rgb' || palette
      ? RGBA.fromHex(rgbToHex(colors.foreground)) : RGBA.fromIndex(7);
    return { number: canvas.t('Human'), color };
  }

  function updateStatus() {
    canvas.viewStatus.set({ id: 'replay-status', text: replayStatusText(recording, time, message, selected && replayActionName(selected)),
      onPick: selected ? () => showDetails() : undefined });
    playbackButton.content = disposePlaybackTick || live?.following ? '[Pause]' : '[Play]';
    playbackButton.fg = recording ? canvas.colors.foreground : canvas.colors.muted;
    speedButton.fg = playbackButton.fg;
    updateTimeLabel();
  }

  function updateTimeLabel() {
    const following = Boolean(live?.following);
    label.content = recording ? replayPlaybackLabel(start, end, time, Boolean(live), following) : '';
    liveButton.visible = Boolean(live);
    liveButton.content = live?.interrupted ? 'Interrupted' : following ? 'LIVE' : '[Go Live]';
    liveButton.width = live?.interrupted ? 12 : following ? 5 : 10;
    liveButton.fg = following ? canvas.colors.danger : canvas.colors.foreground;
    speedButton.visible = !following;
  }

  function disableLiveEdit() {
    replayEditor.disable();
    if (canvas.tool === 'edit') {
      canvas.inspector?.blur();
      canvas.shape.blur();
      canvas.setTool('edit');
    }
  }

  function stop() {
    if (live?.following) {
      live.following = false;
      positionTimeline();
      if (live.source.edit) {
        disableLiveEdit();
        canvas.setInspectionFrame(projection.seek(showing ?? -1));
      }
      zoomSlider.requestRender();
      renderTimeline();
    }
    disposePlaybackTick?.();
    disposePlaybackTick = undefined;
    updateStatus();
  }

  function loadFrame(index: number) {
    const entry = recording?.versions[index];
    if (live?.following && live.source.edit && entry) {
      if (replayEditor.pending) return;
      const versions = recording!.versions;
      if (!replayEditor.active) {
        if (replayEditor.awaitingVersion(live.source.edit, versions)) return;
        const draft = replaySnapshot(versions, index);
        if (!draft) return;
        replayEditor.load(draft, entry.version);
        replayEditor.enable(live.source.edit);
      } else {
        const previous = versions.findLastIndex(({ version }) => version === replayEditor.version);
        if (previous < 0 || previous > index) return;
        replayEditor.update(versions.slice(previous + 1, index + 1));
      }
      projection.seek(index);
    } else canvas.setInspectionFrame(projection.seek(index), showing !== undefined);
    showing = index;
    updateStatus();
  }

  function locateAction(bounds: NonNullable<ReplayCall['bounds']>) {
    model.viewport = { ...model.viewport, ...replayActionViewport(canvas.canvasBounds, bounds, detailGeometry) };
  }

  function seek(target: number, locate?: ReplayCall['bounds'], exactVersion?: number) {
    const previous = time;
    time = Math.min(end, Math.max(start, Math.round(target)));
    if (!live?.following && (!disposePlaybackTick || followPlayback) && (time < timelineStart || time > timelineEnd()))
      positionTimeline(time - Math.floor(timelineSpan() / 2));
    const selection = selected;
    let clearSelection = false;
    if (selection && time !== previous) {
      const agent = replayActionAgent(selection);
      const column = activityMode ? activityActionColumn() : -1;
      const lane = column >= 0 && !hiddenAgents.has(agent) ? getTimelineProjection().byAgent.get(agent) : undefined;
      clearSelection = !lane?.some(({ action, left, right }) =>
        left <= column && column <= right && sameReplayActivityEntry(action, selection));
      if (clearSelection) selected = undefined;
    }
    effects.seek(time);
    const beyondHistory = recording?.historyThrough !== undefined && time > recording.historyThrough;
    const index = beyondHistory ? -1 : exactVersion ?? versionAt(recording?.versions ?? [], time);
    if (index !== showing || (live?.following && live.source.edit && !replayEditor.active)) loadFrame(index);
    else if (clearSelection) updateStatus();
    if (locate) locateAction(locate);
    canvas.requestRender();
    updateTimeLabel();
    renderTimeline();
  }

  function renderTimeline() {
    ruler.requestRender();
    if (activityMode) {
      activityChart.requestRender();
      refreshActivityList();
    }
    for (const track of tracks) {
      if (live) track.refreshLive();
      else track.requestRender();
    }
    if (detailOpen) refreshDetails();
  }
  function toggleCalls() {
    settings.setReplayToolCalls(!settings.replayToolCalls);
  }
  function jumpToAction(action: ReplayTimelineAction, version?: string) {
    stop();
    const versions = recording?.versions ?? [];
    const target = replayJumpTarget(versions, action, version);
    seek(target.time, target.bounds, target.version);
    selected = action;
    detailAgent = replayActionAgent(action);
    if (activityMode) refreshActivityList();
    message = '';
    if (detailOpen) showDetails();
    else if (timelineOpen) focusFloating(ruler);
    updateStatus();
  }

  function refreshDetails() {
    if (!detailGeometry) return;
    const actions = getTimelineProjection().actionsAt(activityActionColumn(), activityMode ? hiddenAgents : noHiddenAgents);
    let tabsChanged = false;
    if (actions !== detailColumn) {
      detailColumn = actions;
      detailGroups = new Map();
      for (const action of actions) {
        const id = replayActionAgent(action);
        const group = detailGroups.get(id);
        if (group) group.push(action);
        else detailGroups.set(id, [action]);
      }
      const ids = participantIds.filter(id => detailGroups.has(id));
      tabsChanged = ids.length !== detailTabIds.length || ids.some((id, index) => id !== detailTabIds[index]);
      if (tabsChanged) {
        detailTabIds = ids;
        detailTabIndexes = new Map(ids.map((id, index) => [id, index]));
        layoutDetailTabs();
      }
    }
    detailTabs.visible = detailTabIds.length > 0;
    setDetailAgent(detailTabIndexes.has(detailAgent ?? '') ? detailAgent : detailTabIds[0], tabsChanged);
  }

  function detailTabAt(column: number) {
    let left = 0;
    let right = detailTabIds.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (detailTabOffsets[mid + 1]! <= column) left = mid + 1;
      else right = mid;
    }
    return left;
  }

  function layoutDetailTabs() {
    const humanWidth = getTextCellWidth(canvas.t('Human'));
    detailTabOffsets = [0];
    for (const id of detailTabIds) {
      const width = id === HUMAN_REPLAY_LANE ? humanWidth : effects.agentNumber(id).length;
      detailTabOffsets.push(detailTabOffsets.at(-1)! + width + 3);
    }
  }

  function paintDetailTabs() {
    const { chrome } = canvas.colors;
    detailTabText.update(detailTabOffsets.at(-1)!, (start, end) => {
      const first = detailTabAt(start);
      const last = end > start ? detailTabAt(end - 1) + 1 : first;
      const offset = detailTabOffsets[first]!;
      return { offset, width: detailTabOffsets[last]! - offset,
        content: new StyledText(detailTabIds.slice(first, last).flatMap(agent => {
          const { number, color } = trackPresentation(agent);
          const active = agent === detailAgent;
          const tab = replayDetailTab(number, active, color, active ? roleInk(color) : color, chrome);
          return [
            { __isChunk: true as const, text: tab.label, fg: tab.foreground, bg: tab.background,
              attributes: createTextAttributes({ bold: tab.bold }) },
            { __isChunk: true as const, text: ' ', bg: chrome },
          ];
        })) };
    }, column => {
      const id = detailTabIds[detailTabAt(column)];
      if (id === undefined) return;
      setDetailAgent(id);
      focusFloating(detailBody);
    });
  }

  function revealDetailTab(id: string) {
    const index = detailTabIndexes.get(id);
    if (index === undefined) return;
    const left = detailTabOffsets[index]!;
    const right = detailTabOffsets[index + 1]!;
    detailTabs.afterLayout(() => {
      const scroll = detailTabs.scrollLeft;
      if (left < scroll) detailTabs.scrollLeft = left;
      else if (right > scroll + detailTabs.viewport.width) detailTabs.scrollLeft = right - detailTabs.viewport.width;
    });
  }

  function setDetailAgent(id: string | undefined, tabsChanged = false, preserveScroll = false) {
    if (!detailGeometry) return;
    const changed = id !== detailAgent;
    detailAgent = id;
    if (changed || tabsChanged) paintDetailTabs();
    if (id && (changed || tabsChanged)) revealDetailTab(id);
    const width = detailGeometry.width - 3;
    const actions = id ? detailGroups.get(id) ?? [] : [];
    const rows = replayInspectorRows(actions, {
      timelineState, versions: recording?.versions ?? [], start, time, width, translate: canvas.t,
      expandedDetailInputs, live: live && { interrupted: live.interrupted, end },
    });
    detailInteractiveRows.clear();
    for (const [index, row] of rows.entries())
      if (row.action || row.versionLink || row.inputToggle !== undefined) detailInteractiveRows.set(index, row);
    const copy = rows.map(row => row.text).join('\n');
    if (!preserveScroll && (changed || copy !== detailCopy)) detailBody.scrollTo({ x: 0, y: 0 });
    detailCopy = copy;
    const columns = rows.reduce((max, row) => Math.max(max, row.columns ?? 0), width);
    if (detailText.width !== columns) detailText.width = columns;
    const appearance = canvas.appearance.getSnapshot();
    const { colors, contentTheme, revision } = appearance;
    const paintKey = JSON.stringify([revision, rows.map(({ text, preview, active, versionLink, inputToggle, status, tool }) =>
      [text, preview, active, versionLink?.offset, inputToggle !== undefined, status, tool])]);
    if (paintKey !== detailPaintKey) {
      detailPaintKey = paintKey;
      detailText.content = new StyledText(rows.flatMap((row, index) => {
        const newline = index < rows.length - 1 ? '\n' : '';
        if (row.preview) return [...replayPreviewChunks(row.preview, appearance),
          { __isChunk: true as const, fg: colors.foreground, text: newline }];
        const spans = replayDetailSpans(row, { ...colors, success: RGBA.fromHex(contentTheme.success) });
        return spans.map(({ text, fg, bold }, i) => ({
          __isChunk: true as const, fg, attributes: createTextAttributes({ bold }),
          text: text + (i === spans.length - 1 ? newline : ''),
        }));
      }));
    }
  }

  function moveDetailAgent(direction: -1 | 1) {
    if (detailAgent && detailTabIds.length > 1) {
      const index = detailTabIndexes.get(detailAgent) ?? 0;
      setDetailAgent(detailTabIds[(index + direction + detailTabIds.length) % detailTabIds.length]);
    }
  }

  function showDetails(action?: ReplayTimelineAction) {
    if (!recording || loading || !timelineOpen || canvas.panel) return;
    stop();
    if (action) {
      selected = action;
      detailAgent = replayActionAgent(action);
      refreshActivityList();
      updateStatus();
    }
    detailOpen = true;
    detail.title = ` ${canvas.t('Action')} `;
    setDetailBounds(replayDetailBounds(canvas.viewportLayout));
    refreshDetails();
    if (action && detailAgent) {
      paintDetailTabs();
      revealDetailTab(detailAgent);
    }
    const row = action && [...detailInteractiveRows].find(([, item]) =>
      item.action && sameReplayActivityEntry(item.action, action));
    detailBody.scrollTo({ x: 0, y: row ? row[0] : 0 });
    if (detailGeometry) focusFloating(detailBody);
    canvas.requestRender();
  }

  function setDetailBounds(bounds: ReturnType<typeof replayDetailBounds>) {
    const widthChanged = bounds?.width !== detailGeometry?.width;
    detailGeometry = bounds;
    if (bounds) {
      if (detail.left !== bounds.x) detail.left = bounds.x;
      if (detail.top !== bounds.y) detail.top = bounds.y;
      if (detail.width !== bounds.width) detail.width = bounds.width;
      if (detail.height !== bounds.height) detail.height = bounds.height;
    }
    if (detail.visible !== Boolean(bounds)) detail.visible = Boolean(bounds);
    return widthChanged;
  }

  function dismissPanel(restoreFocus = true) {
    detailOpen = false;
    expandedDetailInputs.clear();
    setDetailBounds(undefined);
    canvas.requestRender();
    if (restoreFocus) {
      if (timelineOpen && ruler.visible) focusFloating(ruler);
      else canvas.focus();
    }
  }

  function toggleDetails() {
    if (detailOpen) dismissPanel();
    else {
      if (!timelineOpen) {
        toggleTimeline();
        lanes.afterLayout(() => {
          if (detailOpen) refreshDetails();
        });
      }
      showDetails();
    }
  }

  function focusFloating(control: Renderable) {
    queueMicrotask(() => {
      if (!destroyed && control.visible) control.focus();
    });
  }

  function toggleTimeline() {
    cancelTimelineGestures();
    timelineOpen = !timelineOpen;
    timeline.visible = canvas.viewportLayout.timeline !== null;
    if (timelineOpen) focusFloating(ruler);
    else dismissPanel();
    canvas.requestRender();
  }

  function togglePlayback() {
    if (!recording || loading) return;
    if (disposePlaybackTick || live?.following) stop();
    else {
      if (detailOpen) dismissPanel();
      if (live && time >= end) {
        if (!live.interrupted) goLive();
        return;
      }
      if (time === end) seek(start);
      playUntil(end);
    }
  }

  function goLive() {
    if (!live || live.interrupted) return;
    if (detailOpen) dismissPanel();
    stop();
    live.following = true;
    zoomSlider.requestRender();
    followLivePlayhead();
    updateStatus();
  }

  function playUntil(until: number) {
    followPlayback = true;
    playbackAnchor = { time, clock: renderer.clock.now() };
    disposePlaybackTick = renderer.onAnimationTick(ACTIVITY_FRAMES_PER_SECOND, (_delta, _ticks, clock) => {
      seek(Math.min(until, playbackTimeAt(clock)));
      if (time >= until) stop();
    });
    updateStatus();
  }

  function playbackTimeAt(clock: number) {
    return playbackAnchor.time + (clock - playbackAnchor.clock) * playbackRates[playbackRateIndex]!;
  }

  function cyclePlaybackRate() {
    if (!recording || live?.following) return;
    if (disposePlaybackTick) {
      const clock = renderer.clock.now();
      playbackAnchor = { time: playbackTimeAt(clock), clock };
    }
    playbackRateIndex = (playbackRateIndex + 1) % playbackRates.length;
    speedButton.content = `[${playbackRates[playbackRateIndex]}×]`;
  }

  function rememberWorkspace() {
    if (loading) return;
    state.remember({
      lastRecording: lastOpened,
      timelineOpen,
      playbackRate: playbackRates[playbackRateIndex]!,
    }, currentRun && recording ? {
      playheadOffset: time - start,
      canvasX: model.viewport.x,
      canvasY: model.viewport.y,
      timelineOffset: Math.max(0, Math.round(timelineStart - start)),
      zoom,
      version: showing === undefined ? undefined : recording.versions[showing]?.version,
    } : undefined);
  }

  function advanceLive() {
    if (!live) return;
    const now = Date.now();
    const interrupted = now - live.source.at >= REPLAY_STALE_MS;
    const lostFollow = interrupted && live.following;
    if (lostFollow) stop();
    live.interrupted = interrupted;
    end = Math.max(start, interrupted ? live.source.at : now);
    if (live.following) {
      followLivePlayhead();
    } else if (lostFollow) seek(end);
    else {
      updateTimeLabel();
      renderTimeline();
    }
  }

  async function watchLive(session: NonNullable<typeof live>, offset: number) {
    const { source, abort } = session;
    let activityRevision = source.activityRevision;
    const dispose = renderer.onAnimationTick(ACTIVITY_FRAMES_PER_SECOND, () => {
      if (live === session && session.following) advanceLive();
    });
    try {
      while (!abort.signal.aborted) {
        const archived = await source.archived();
        const added = await source.refresh(abort.signal);
        if (abort.signal.aborted) return;
        const activities = source.recording.activities!;
        if (source.recording.versions.length !== humanVersionCount) {
          replayHumanActions(source.recording.versions.slice(humanVersionCount), humanActions);
          humanVersionCount = source.recording.versions.length;
        }
        const appended = activities.slice(offset);
        const intervals: ReplayAnimationInterval[] = [];
        session.visualEnd = Math.max(session.visualEnd,
          effects.appendEvents(appended, added.map(({ agentId }) => agentId), interval => intervals.push(interval)));
        if (activityRevision !== source.activityRevision) {
          activityRevision = source.activityRevision;
          updateTimelineIndex(added, appended, intervals);
          syncTrackLayout();
        }
        offset = activities.length;
        if (archived) {
          disableLiveEdit();
          showing = undefined;
          live = undefined;
          zoomSlider.requestRender();
          source.recording.recordedThrough = source.at;
          end = Math.max(start, source.at, session.visualEnd, source.recording.versions.at(-1)?.timestamp ?? start);
          positionTimeline(session.following ? end - timelineSpan() : timelineStart);
          seek(session.following ? end : time);
          updateStatus();
          return;
        }
        advanceLive();
        if (!session.following) {
          const version = versionAt(source.recording.versions, time);
          if (showing !== version) loadFrame(version);
        }
        await delay(session.interrupted ? REPLAY_HEARTBEAT_MS : 100, undefined, { signal: abort.signal, ref: false });
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        stop();
        session.interrupted = true;
        end = Math.max(start, source.at);
        message = safeText(String(error));
        updateStatus();
        renderTimeline();
      }
    } finally {
      dispose();
      await source.close();
    }
  }

  async function open(directory: string, signal?: AbortSignal) {
    rememberWorkspace();
    cancelTimelineGestures();
    const id = ++request;
    loading = true;
    stop();
    message = 'Loading recording…';
    updateStatus();
    let incoming: LiveRecording | undefined;
    try {
      try {
        incoming = await openLiveRecording(directory);
        if (incoming && await incoming.archived()) {
          await incoming.close();
          incoming = undefined;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await incoming?.refresh(signal);
      const savedView = await state.readRecording(directory);
      const next = incoming?.recording ?? await readRecording(directory);
      if (id !== request || destroyed) return false;
      if (signal?.aborted) {
        message = '';
        updateStatus();
        return false;
      }
      canvas.cancelGesture();
      live?.abort.abort();
      live = undefined;
      const intervals: ReplayAnimationInterval[] = [];
      const visualEnd = effects.setEvents(next.activities ?? [], next.calls.map(({ agentId }) => agentId),
        interval => intervals.push(interval));
      currentRun = directory;
      lastOpened = directory;
      recording = next;
      canvas.hasDocument = true;
      humanVersionCount = next.versions.length;
      humanActions = replayHumanActions(next.versions);
      const previousProjection = projection;
      projection = new CanvasHistoryProjection(recording.versions);
      selected = undefined;
      detailAgent = undefined;
      dismissPanel(false);
      canvas.filename = recordingTitle(recording.title);
      canvas.viewStatus.set({ id: 'replay-run', text: canvas.filename, align: 'right', tone: 'muted' });
      showing = undefined;
      start = recording.versions[0]?.timestamp ?? recording.calls[0]?.startedAt ??
        recording.activities?.[0]?.timestamp ?? 0;
      end = Math.max(recording.versions.at(-1)?.timestamp ?? start,
        Math.min(visualEnd, recording.historyThrough ?? Infinity), recording.recordedThrough ?? start);
      for (const call of recording.calls) {
        start = Math.min(start, call.startedAt);
        end = Math.max(end, call.endedAt);
      }
      for (const { timestamp } of recording.activities ?? []) start = Math.min(start, timestamp);
      hiddenAgents.clear();
      zoom = savedView?.zoom ?? DEFAULT_TIMELINE_ZOOM;
      timelineStart = start;
      zoomSlider.requestRender();
      for (const track of tracks) track.destroy();
      tracks = [];
      timelineState = new ReplayTimelineState();
      participantIds = [];
      updateTimelineIndex(next.calls, next.activities ?? [], intervals);
      syncTrackLayout();
      if (incoming) {
        const interrupted = Date.now() - incoming.at >= REPLAY_STALE_MS;
        end = Math.max(start, interrupted ? incoming.at : Date.now());
        live = {
          source: incoming, abort: new AbortController(), following: false, interrupted, visualEnd,
        };
      }
      message = participantIds.length ? '' : 'No actions recorded';
      updateStatus();
      const version = savedView?.version
        ? recording.versions.findIndex((entry) => entry.version === savedView.version)
        : -1;
      seek(start + (savedView?.playheadOffset ?? 0), undefined, version >= 0 ? version : undefined);
      previousProjection.dispose();
      const { width, height } = canvas.canvasBounds;
      model.resize(width, height);
      const initial = recording.initialViewport;
      if (savedView) {
        model.viewport = { ...model.viewport, x: savedView.canvasX, y: savedView.canvasY };
        positionTimeline(start + savedView.timelineOffset);
        renderTimeline();
      } else if (initial) model.viewport = { ...model.viewport, x: initial[0], y: initial[1] };
      else model.commands.focusContent();
      canvas.focus();
      if (incoming && live) {
        if (!live.interrupted) goLive();
        else updateStatus();
        void watchLive(live, next.activities?.length ?? 0);
        incoming = undefined;
      }
      return true;
    } catch (error) {
      if (id !== request || destroyed) return false;
      message = signal ? '' : safeText(String(error));
      updateStatus();
      if (signal && !signal.aborted) throw error;
      return false;
    } finally {
      await incoming?.close();
      if (id === request) {
        loading = false;
        if (!destroyed) rememberWorkspace();
      }
    }
  }

  const rulerHasFocus = () => ruler.focused || zoomSlider.focused;

  function moveTimelineFocus(backward: boolean) {
    if (detailBody.focused) moveDetailAgent(backward ? -1 : 1);
    else if (ruler.focused && !backward) zoomSlider.focus();
    else if (zoomSlider.focused && backward) ruler.focus();
    else canvas.focus();
  }

  function stepTimeline(direction: -1 | 1, pan = false) {
    if (pan) panTimeline(timelineStart + direction * timelineSpan() / 8);
    else if (zoomSlider.focused) setZoom(zoom + direction * 0.1);
    else {
      stop();
      seek(time + direction * Math.max(1, Math.round(timelineSpan() / 80)));
    }
  }

  function seekRecordingEdge(target: number) {
    stop();
    seek(target);
  }

  function stepAction(direction: -1 | 1) {
    if (!recording) return;
    const action = replayStep(timelineState, actionRows, hiddenAgents, selected, time, direction, live ? end : undefined);
    if (action) jumpToAction(action);
  }

  canvas.replay = {
    frame: (viewport, source) => effects.frame(
      viewport, source, hiddenAgents, showing !== undefined && showing >= 0
        ? version => projection.includesVersion(version)
        : undefined,
      (version, bounds) => projection.editsAfter(version, bounds)
    ),
    togglePlayback,
    goLive: () => live && !live.interrupted ? goLive : undefined,
    toggleTimeline,
    timelineOpen: () => timelineOpen,
    actionOpen: () => detailOpen,
    canEdit: () => replayEditor.active && live?.following === true,
    timelineRows: () => timelineOpen ? trackLayout().requestedRows : undefined,
    detailBounds: () => detailGeometry,
    ownsInput: () => !canvas.panel && !canvas.help && !canvas.contextMenu?.isOpen &&
      (ruler.focused || zoomSlider.focused || detailBody.focused || activityList.focused),
    commands: {
      get escape() {
        if (detailOpen) return () => dismissPanel();
        if (timelineOpen && rulerHasFocus()) return toggleTimeline;
        return undefined;
      },
      'dock-next': () => moveTimelineFocus(false),
      'dock-previous': () => moveTimelineFocus(true),
      get 'dock-activate'() {
        return recording && timelineOpen && !loading ? toggleDetails : undefined;
      },
      get 'replay-action'() {
        return recording && !loading ? toggleDetails : undefined;
      },
      get 'replay-calls'() { return rulerHasFocus() ? toggleCalls : undefined; },
      get 'replay-speed'() { return rulerHasFocus() && !live?.following ? cyclePlaybackRate : undefined; },
      get 'replay-previous-action'() { return recording ? () => stepAction(-1) : undefined; },
      get 'replay-next-action'() { return recording ? () => stepAction(1) : undefined; },
      get 'replay-start'() {
        return recording && rulerHasFocus() && !loading && !replayEditor.pending ? () => seekRecordingEdge(start) : undefined;
      },
      get 'replay-end'() {
        return recording && rulerHasFocus() && !loading && !replayEditor.pending ? () => seekRecordingEdge(end) : undefined;
      },
      get Left() { return detailBody.focused ? () => moveDetailAgent(-1) : rulerHasFocus() ? () => stepTimeline(-1) : undefined; },
      get Right() { return detailBody.focused ? () => moveDetailAgent(1) : rulerHasFocus() ? () => stepTimeline(1) : undefined; },
      get 'extend-Left'() {
        return detailBody.focused ? () => detailBody.scrollBy({ x: -4, y: 0 })
          : rulerHasFocus() ? () => stepTimeline(-1, true) : undefined;
      },
      get 'extend-Right'() {
        return detailBody.focused ? () => detailBody.scrollBy({ x: 4, y: 0 })
          : rulerHasFocus() ? () => stepTimeline(1, true) : undefined;
      },
      'replay-timeline-help': () => {
        dismissPanel();
        canvas.help = true;
      },
    },
    sessions: {
      list: (query, archived) => searchRuns(query).filter((record) => record.archived === archived)
        .map(({ directory, title, revision, live }) => ({
          id: directory,
          title: recordingTitle(title),
          revision,
          live,
        })),
      active: () => currentRun,
      open: async (directory, signal) => { await open(directory, signal); },
      watch: (update, signal) => { void watchRecords(update, signal); },
      manage: async (selection, action, signal) => {
        const record = runs.find(({ directory, revision }) =>
          directory === selection.id && revision === selection.revision);
        if (!record) throw new Error('The recording has changed. Reopen Records and try again.');
        if (action === 'finish') {
          await manageInterruptedReplay(record, action, signal);
          if (currentRun === record.directory) await open(record.directory, signal);
        } else if (action === 'delete') {
          if (record.live) await manageInterruptedReplay(record, action, signal);
          else await removeReplayRecording(record, signal);
          if (lastOpened === record.directory) lastOpened = undefined;
          if (currentRun === record.directory) {
            stop();
            live?.abort.abort();
            live = undefined;
            canvas.cancelGesture();
            currentRun = undefined;
            canvas.hasDocument = false;
            recording = undefined;
            humanActions = [];
            timelineState = new ReplayTimelineState();
            participantIds = [];
            selected = undefined;
            detailAgent = undefined;
            dismissPanel(false);
            effects.setEvents([]);
            for (const track of tracks) track.destroy();
            tracks = [];
            const previousProjection = projection;
            projection = new CanvasHistoryProjection([]);
            canvas.viewStatus.set({ id: 'replay-run', text: '' });
            message = 'Choose a recording';
            loadFrame(-1);
            previousProjection.dispose();
          }
          rememberWorkspace();
        } else await setReplayArchived(record, action === 'archive', signal);
        await pendingDiscovery?.catch(() => undefined);
        await refreshRecords();
      },
    },
    layout(hidden, layout) {
      rememberWorkspace();
      const { timeline: panel } = layout;
      if (panel) {
        const rows = panel.height - TIMELINE_CHROME_ROWS;
        const { scrollbar: showScrollbar, chartWidth } = trackLayout().fit(panel.width, rows);
        const columnsChanged = updateTimelineColumns(panel.width, rows);
        const timelineResized = !timeline.visible || timeline.width !== panel.width ||
          rulerEndGutter.visible !== showScrollbar || columnsChanged || timelineLeft.width !== chartWidth ||
          activityPane.visible !== (activityListWidth > 0);
        if (timeline.width !== panel.width) {
          timeline.width = panel.width;
          zoomSlider.width = panel.width >= 34 ? '28%' : 4;
        }
        if (timeline.height !== panel.height) timeline.height = panel.height;
        if (timeline.top !== panel.y) timeline.top = panel.y;
        if (timelineLeft.width !== chartWidth) timelineLeft.width = chartWidth;
        if (activityChart.height !== rows) activityChart.height = rows;
        const showActivityList = activityListWidth > 0;
        if (!showActivityList && activityPane.visible && activityList.focused) focusFloating(ruler);
        if (activityPane.width !== activityListWidth) activityPane.width = activityListWidth;
        if (activityPane.visible !== showActivityList) activityPane.visible = showActivityList;
        if (activityDivider.visible !== showActivityList) activityDivider.visible = showActivityList;
        if (lanes.height !== rows) lanes.height = rows;
        if (lanes.verticalScrollBar.visible !== showScrollbar) lanes.verticalScrollBar.visible = showScrollbar;
        if (rulerEndGutter.visible !== showScrollbar) rulerEndGutter.visible = showScrollbar;
        if (timelineResized && recording) {
          renderTimeline();
        }
      }
      const bounds = !hidden && detailOpen ? replayDetailBounds(layout) : undefined;
      if (setDetailBounds(bounds) && bounds) refreshDetails();
      if (!bounds && detailBody.focused) canvas.focus();
      if (hidden || !panel) cancelTimelineGestures();
      if (timeline.visible !== Boolean(panel)) timeline.visible = Boolean(panel);
    },
  };
  const detachControls = attachControls(canvas, () => renderer.destroy(), createTerminalClipboardPort(renderer), workspace);
  let detachInputTrace: (() => void) | undefined;
  const detachPlaybackSettings = settings.subscribe(() => {
    syncTrackLayout();
    if (detailOpen) detail.title = ` ${canvas.t('Action')} `;
    renderTimeline();
  });
  renderer.on('destroy', () => {
    rememberWorkspace();
    destroyed = true;
    live?.abort.abort();
    playheadEdgeScroll.dispose();
    trackScroll.reset();
    disposePlaybackTick?.();
    detachAppearance();
    detachPlaybackSettings();
    detachInputTrace?.();
    detachControls();
    editDrain = replayEditor.dispose();
    projection.dispose();
    workspace.dispose();
  });
  renderer.on('blur', cancelTimelineGestures);
  renderer.on('resize', cancelTimelineGestures);
  if (process.env.CHARDESK_TRACE_INPUT) {
    try {
      detachInputTrace = attachInputTrace(canvas, process.env.CHARDESK_TRACE_INPUT);
    } catch (error) {
      renderer.destroy();
      throw error;
    }
  }
  updateStatus();
  renderer.requestRender();
  const lastRecording = savedWorkspace.lastRecording;
  const restoreLast = lastRecording && (!values.root || runs.some(({ directory }) => directory === lastRecording));
  if (values.run) await open(resolve(values.run));
  else if (!restoreLast || (!await open(lastRecording) && request === 1 && !destroyed)) {
    const latest = runs.find(({ archived }) => !archived)?.directory;
    if (latest && latest !== (restoreLast ? lastRecording : undefined)) await open(latest);
  }
  await renderer.closed;
  await Promise.all([state.flush(), settings.flush(), editDrain]);
  for (const error of state.errors) console.error(error);
}
