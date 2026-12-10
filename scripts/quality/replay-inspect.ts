import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  BoxRenderable, createTextAttributes, Renderable, RGBA, ScrollBoxRenderable,
  TextRenderable, createCliRenderer, rgbToHex,
  type CliRenderer, type MouseEvent, type OptimizedBuffer,
} from '@opentui/core';
import { deriveContentNeutral, resolveContrastingColor } from '@chardesk/rendering/theme';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { CanvasHistoryProjection } from '../../packages/local-runtime/src/canvasHistory.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { TerminalSettingsStore } from '../../packages/terminal/src/settings.ts';
import { TIMELINE_CHROME_ROWS } from '../../packages/terminal/src/toolPanels.ts';
import { TerminalEdgeScroll } from '../../packages/terminal/src/edgeScroll.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { terminalKeyboardOptions } from '../../packages/terminal/src/inputModifiers.ts';
import { createTerminalClipboardPort } from '../../packages/terminal/src/clipboard.ts';
import { ACTIVITY_FRAMES_PER_SECOND } from '../../packages/terminal/src/activityTiming.ts';
import {
  createReplayEffects, DEFAULT_TIMELINE_ZOOM, playheadColor, timelineZoomSpan,
} from './replay-effects.ts';
import { createRecordingDiscovery, createRecordingSearch, readRecording, removeReplayRecording, REPLAY_HEARTBEAT_MS, REPLAY_LIBRARY, REPLAY_STALE_MS, setReplayArchived, versionAt, type ReplayActivity, type ReplayCall } from './replay-recording.ts';
import { manageInterruptedReplay, openLiveRecording, type LiveRecording } from './replay-live.ts';
import { replayDetailAgent, replayDetailBounds, replayDetailRows, replayDetailTab, replayHistoricalReadText, replayActionDiff } from './replay-details.ts';
import { replayRecordingTitle as recordingTitle, replayStatusText } from './replay-status.ts';
import { ReplayTrackScroll } from './replay-scroll.ts';
import {
  formatReplayTime as formatTime, liveCellStart, liveTimelineColumn, paintReplayLane,
  projectReplayActions, replayActionAgent, replayActionPick, replayActionStep, replayActionsAtColumn, replayActionTool,
  replayActionViewport, replayCallInterval, replayCallTool, replayLiveCellDuration, replayPlayheadActionColumn, replayRuler,
  replayTimelineGutter, replayTimelineKinds, replayTrackLabel,
  resolveReplayAction, timelineColumn, timelineTimeAt,
  replayZoomTrack, zoomedTimelineStart, type ReplayTimelineAction, type ReplayTrackAction,
} from './replay-timeline.ts';
import { ReplayWorkspaceStore, replayPlaybackRates as playbackRates } from './replay-workspace.ts';

const { values } = parseArgs({
  options: { run: { type: 'string' }, root: { type: 'string', multiple: true }, help: { type: 'boolean' } },
});
if (values.help) {
  console.log('npm run evals:inspect -- [--run <run-directory>] [--root <recording-root>]');
  process.exit(0);
}

const discover = createRecordingDiscovery(
  values.root?.map((root) => resolve(root)) ?? [REPLAY_LIBRARY], Boolean(values.root)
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
const workspace = TerminalWorkspace.empty();
const renderer = await createCliRenderer({
  exitOnCtrlC: true, useMouse: true,
  useKittyKeyboard: terminalKeyboardOptions(process.env.TERM_PROGRAM),
});
const canvas = new CanvasSurface(
  renderer, workspace.model, 'CharDesk Replay', undefined, undefined, undefined, settings
);
canvas.focusable = true;
const hiddenAgents = new Set<string>();
const effects = createReplayEffects(canvas);
const model = workspace.model;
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
const detailBody = new ScrollBoxRenderable(renderer, {
  flexGrow: 1, minHeight: 0, scrollX: false,
  horizontalScrollbarOptions: { visible: false },
  verticalScrollbarOptions: { showArrows: false, width: 1, trackOptions: { foregroundColor: canvas.colors.foreground, backgroundColor: canvas.colors.chrome } },
});
const detailText = new TextRenderable(renderer, {
  width: '100%', wrapMode: 'none', fg: canvas.colors.foreground,
  onMouseDown: (event) => {
    if (event.button !== 0) return;
    const action = detailJumpRows.get(event.y - detailText.screenY);
    if (action) jumpToAction(action);
  },
});
const timeline = new BoxRenderable(renderer, {
  ...box, left: 0, top: 0, height: TIMELINE_CHROME_ROWS + 1, visible: false,
  backgroundColor: canvas.colors.chrome,
});
let laneStart = 5;
const scrollbarWidth = 1;
const playWidth = 8;
const playbackRow = new BoxRenderable(renderer, { height: 1, flexShrink: 0, flexDirection: 'row' });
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
let tracks: AgentLane[] = [];
let actionRows = visibleActionRows();
let disposePlaybackTick: (() => void) | undefined;
let live: {
  source: LiveRecording;
  abort: AbortController;
  following: boolean;
  interrupted: boolean;
  zoom: number;
  visualEnd: number;
} | undefined;
let playbackRateIndex = playbackRates.indexOf(savedWorkspace.playbackRate);
let playbackAnchor = { time: 0, clock: 0 };
let followPlayback = true;
let message = runs.length ? 'Choose a recording' : 'No recordings with Canvas history';
let destroyed = false;
let detailOpen = false;
let detailGeometry: ReturnType<typeof replayDetailBounds>;
let detailCopy = '';
let detailAgent: string | undefined;
let detailGroups = new Map<string, ReplayTimelineAction[]>();
const detailButtons = new Map<string, TextRenderable>();
const detailJumpRows = new Map<number, ReplayTimelineAction>();
const historicalReadText = new WeakMap<ReplayActivity, string>();
const mutationDiffs = new WeakMap<ReplayActivity, NonNullable<ReturnType<typeof replayActionDiff>>>();
let currentRun: string | undefined;
let lastOpened = savedWorkspace.lastRecording;
let timelineOpen = savedWorkspace.timelineOpen;
const safeText = (value: string) => value.replace(/\p{Cc}/gu, (char) => char === '\n' ? char : ' ');
const duration = () => Math.max(1, end - start);
const currentZoom = () => live?.zoom ?? zoom;
const timelineSpan = () => live
  ? Math.max(1, ruler.width - 2) * replayLiveCellDuration(live.zoom)
  : timelineZoomSpan(duration(), zoom);
const canZoom = () => Boolean(live) || timelineZoomSpan(duration(), 1) < duration();
const timelineEnd = () => live
  ? timelineStart + timelineSpan() + replayLiveCellDuration(live.zoom) - 1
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
  detailBody.verticalScrollBar.trackOptions = { foregroundColor: colors.foreground, backgroundColor: colors.chrome };
  paintDetailTabs();
  playbackButton.fg = recording ? colors.foreground : colors.muted;
  speedButton.fg = playbackButton.fg;
  label.fg = colors.muted;
  liveButton.fg = live?.following ? colors.danger : colors.foreground;
  lanes.verticalScrollBar.trackOptions = scrollbarColors();
  for (const track of tracks) track.requestRender();
});

function playheadColumn(width: number) {
  if (live?.following) return width - 1;
  if (time < timelineStart || time > timelineEnd()) return -1;
  if (!live) return timelineColumn(time, timelineStart, timelineSpan(), width);
  const column = liveTimelineColumn(time, timelineStart, start, replayLiveCellDuration(live.zoom));
  return column === width - 2 ? width - 1 : column;
}

function timeAtColumn(x: number, width: number) {
  if (live) {
    const cellMs = replayLiveCellDuration(live.zoom);
    return timelineStart + Math.min(x, Math.max(0, width - 2)) * cellMs;
  }
  return timelineTimeAt(x, timelineStart, timelineSpan(), width);
}

function positionTimeline(at: number) {
  if (live) {
    const cellMs = replayLiveCellDuration(live.zoom);
    const last = liveCellStart(end, start, cellMs) - timelineSpan();
    timelineStart = Math.max(Math.min(start, last), Math.min(last, liveCellStart(at, start, cellMs)));
    return;
  }
  timelineStart = Math.max(start, Math.min(end - timelineSpan(), at));
}

function followLivePlayhead() {
  positionTimeline(end - timelineSpan());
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
  if (live) live.zoom = next;
  else zoom = next;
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
    buffer.drawText(replayZoomTrack(currentZoom(), this.width), 0, 0, canZoom() ? foreground : muted, chrome);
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
      live && replayLiveCellDuration(live.zoom));
    buffer.drawText(marks, 0, 0, muted, chrome);
    if (head >= 0) buffer.drawText('┃', head, 0, foreground, chrome);
  }
}

const ruler = new TimelineRuler(renderer);
const zoomSlider = new TimelineZoom(renderer);

function cancelTimelineGestures() {
  zoomSlider.endDrag();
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
timeline.add(axis);
timeline.add(lanes);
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

function syncTrackLayout() {
  actionRows = visibleActionRows();
  laneStart = replayTimelineGutter(tracks.length, actionRows.includes('call'));
  rulerGutter.width = laneStart;
  for (const track of tracks) {
    track.height = actionRows.length;
    track.visible = actionRows.length > 0;
  }
}

function roleInk(background: RGBA) {
  return RGBA.fromHex(resolveContrastingColor('#ffffff', rgbToHex(background), 4.5));
}

class AgentLane extends Renderable {
  #press?: { x: number; row: number; head: boolean; dragged: boolean };
  #paintedCells?: string;
  readonly #calls: ReplayCall[] = [];
  readonly #callsByActivity = new Map<number, ReplayCall>();

  constructor(ctx: CliRenderer, readonly agentId: string, calls: readonly ReplayCall[]) {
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
    for (const call of calls) this.addCall(call);
  }

  addCall(call: ReplayCall) {
    this.#calls.push(call);
    if (call.activityId !== undefined) this.#callsByActivity.set(call.activityId, call);
  }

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
    if (!hiddenAgents.delete(this.agentId)) hiddenAgents.add(this.agentId);
    this.requestRender();
    canvas.requestRender();
  }

  actions(kind: ReplayTimelineAction['kind']): ReplayTimelineAction[] {
    if (kind === 'call') {
      return this.#calls.map(call => replayCallInterval(call, live ? end : undefined));
    }
    return effects.animationIntervals(this.agentId, recording?.historyThrough)
      .map(animation => {
        const { activityId } = animation.activity;
        const call = activityId === undefined ? undefined : this.#callsByActivity.get(activityId);
        return { kind: 'animation', animation, start: animation.start, end: animation.end, sourceTool: call && replayCallTool(call) };
      });
  }

  pick(x: number, row: number) {
    const kind = actionRows[row];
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

  actionsAtPlayhead() {
    const column = this.#playheadActionColumn();
    return column < 0 ? [] : actionRows.flatMap(kind => this.#actionsAtColumn(kind, column));
  }

  #actionsAtColumn(kind: ReplayTimelineAction['kind'], column: number) {
    return replayActionsAtColumn(this.projectedActions(kind), column);
  }

  projectedActions(kind: ReplayTimelineAction['kind']) {
    const session = live;
    return projectReplayActions(this.actions(kind), {
      left: timelineStart, span: timelineSpan(), width: this.width - laneStart,
      live: session ? {
        origin: start, time: session.following ? time : timelineStart + timelineSpan(),
        cellMs: replayLiveCellDuration(session.zoom), through: session.following ? time : timelineEnd(),
      } : undefined,
    });
  }

  #visibleActions() {
    return actionRows.map(kind => this.projectedActions(kind).map(action => replayTrackLabel(action, Boolean(live?.interrupted))));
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
    const { number, color } = effects.agentPresentation(this.agentId);
    const ink = visible ? color : scrollbarColors().backgroundColor;
    const textColor = roleInk(ink);
    const head = this.#headColumn();
    buffer.drawText(`${visible ? '◉' : '○'} ${number}`, 0, 0, visible ? color : muted, background);
    const actions = this.#visibleActions();
    this.#paintedCells = live ? this.#paintKey(actions) : undefined;
    for (const [row, rowActions] of actions.entries()) {
      if (actionRows[0] === 'call')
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

function updateStatus() {
  canvas.viewStatus.set({ id: 'replay-status', text: replayStatusText(recording, time, message, selected && replayActionTool(selected)),
    onPick: selected ? showDetails : undefined });
  playbackButton.content = disposePlaybackTick || live?.following ? '[Pause]' : '[Play]';
  playbackButton.fg = recording ? canvas.colors.foreground : canvas.colors.muted;
  speedButton.fg = playbackButton.fg;
  updateTimeLabel();
}

function updateTimeLabel() {
  const following = Boolean(live?.following);
  label.content = !recording ? '' : live
    ? formatTime(time - start, !following) + (following ? '' : `  −${formatTime(Math.max(0, end - time))}`)
    : `${formatTime(time - start)} / ${formatTime(end - start)}`;
  liveButton.visible = Boolean(live);
  liveButton.content = live?.interrupted ? 'Interrupted' : following ? 'LIVE' : '[Go Live]';
  liveButton.width = live?.interrupted ? 12 : following ? 5 : 10;
  liveButton.fg = following ? canvas.colors.danger : canvas.colors.foreground;
  speedButton.visible = !following;
}

function stop() {
  if (live?.following) {
    live.following = false;
    zoomSlider.requestRender();
    renderTimeline();
  }
  disposePlaybackTick?.();
  disposePlaybackTick = undefined;
  updateStatus();
}

function loadFrame(index: number) {
  canvas.setInspectionFrame(projection.seek(index));
  showing = index;
  updateStatus();
}

function locateAction(bounds: NonNullable<ReplayCall['bounds']>) {
  model.viewport = { ...model.viewport, ...replayActionViewport(canvas.canvasBounds, bounds, detailGeometry) };
}

function seek(target: number, locate?: ReplayCall['bounds'], exactVersion?: number) {
  const previous = time;
  time = Math.min(end, Math.max(start, Math.round(target)));
  const clearSelection = selected && time !== previous;
  if (clearSelection) selected = undefined;
  if (!live?.following && (!disposePlaybackTick || followPlayback) && (time < timelineStart || time > timelineEnd()))
    positionTimeline(time - Math.floor(timelineSpan() / 2));
  effects.seek(time);
  const beyondHistory = recording?.historyThrough !== undefined && time > recording.historyThrough;
  const index = beyondHistory ? -1 : exactVersion ?? versionAt(recording?.versions ?? [], time);
  if (index !== showing) loadFrame(index);
  else if (clearSelection) updateStatus();
  if (locate) locateAction(locate);
  canvas.requestRender();
  updateTimeLabel();
  renderTimeline();
}

function renderTimeline() {
  ruler.requestRender();
  for (const track of tracks) {
    if (live) track.refreshLive();
    else track.requestRender();
  }
  if (detailOpen) refreshDetails();
}
function toggleCalls() {
  settings.setReplayToolCalls(!settings.replayToolCalls);
}
function jumpToAction(action: ReplayTimelineAction) {
  stop();
  const target = resolveReplayAction(recording?.versions ?? [], action);
  detailAgent = replayActionAgent(action);
  seek(target.time, target.bounds, target.version);
  selected = action;
  message = '';
  if (detailOpen) showDetails();
  else if (timelineOpen) focusFloating(ruler);
  updateStatus();
}

function refreshDetails() {
  if (!detailGeometry) return;
  const groups = new Map<string, ReplayTimelineAction[]>();
  for (const track of tracks) {
    const actions = track.actionsAtPlayhead();
    if (actions.length) groups.set(track.agentId, actions);
  }
  const ids = [...groups.keys()];
  const currentIds = [...detailButtons.keys()];
  const tabsChanged = ids.length !== currentIds.length || ids.some((id, index) => id !== currentIds[index]);
  if (tabsChanged) {
    for (const button of detailButtons.values()) button.destroy();
    detailButtons.clear();
    for (const id of ids) {
      const { number, color } = effects.agentPresentation(id);
      const tab = replayDetailTab(number, false, color, color, canvas.colors.chrome);
      const button = new TextRenderable(renderer, {
        content: tab.label, width: tab.width, flexShrink: 0,
        onMouseDown: (event) => {
          if (event.button !== 0) return;
          setDetailAgent(id);
          focusFloating(detailBody);
        },
      });
      detailButtons.set(id, button);
      detailTabs.add(button);
    }
  }
  detailTabs.visible = ids.length > 0;
  detailGroups = groups;
  setDetailAgent(replayDetailAgent(ids, detailAgent), tabsChanged);
}

function paintDetailTabs() {
  const { chrome } = canvas.colors;
  for (const [agent, button] of detailButtons) {
    const { number, color } = effects.agentPresentation(agent);
    const tab = replayDetailTab(number, agent === detailAgent, color, roleInk(color), chrome);
    button.fg = tab.foreground;
    button.bg = tab.background;
    button.attributes = createTextAttributes({ bold: tab.bold });
  }
}

function setDetailAgent(id: string | undefined, tabsChanged = false) {
  if (!detailGeometry) return;
  const changed = id !== detailAgent;
  detailAgent = id;
  if (changed || tabsChanged) paintDetailTabs();
  const button = id && detailButtons.get(id);
  if (button && (changed || tabsChanged)) detailTabs.scrollChildIntoView(button);
  const rows = replayDetailRows(id ? detailGroups.get(id) ?? [] : [], {
    start, time, width: detailGeometry.width - 3, atPlayhead: canvas.t('At playhead'),
    empty: canvas.t('No actions in this column'), live: live && { interrupted: live.interrupted, end },
    historicalRead: {
      label: canvas.t('Historical content'),
      unavailable: canvas.t('Historical version unavailable'),
      empty: canvas.t('Empty range'),
      read(activity) {
        const cached = historicalReadText.get(activity);
        if (cached !== undefined) return cached;
        const text = replayHistoricalReadText(recording?.versions ?? [], activity);
        if (text !== undefined) historicalReadText.set(activity, text);
        return text;
      },
    },
    diff: {
      before: canvas.t('Before'),
      after: canvas.t('After'),
      empty: canvas.t('Empty range'),
      clipped: canvas.t('Preview clipped'),
      read(activity) {
        const cached = mutationDiffs.get(activity);
        if (cached) return cached;
        const diff = replayActionDiff(recording?.versions ?? [], activity);
        if (diff) mutationDiffs.set(activity, diff);
        return diff;
      },
    },
    history: {
      show: canvas.t('Show version'),
      preview: canvas.t('Revert preview'),
      unavailable: canvas.t('Historical version unavailable'),
    },
  });
  detailJumpRows.clear();
  for (const [index, row] of rows.entries()) if (row.action) detailJumpRows.set(index, row.action);
  const copy = rows.map(row => row.text).join('\n');
  if (changed || copy !== detailCopy) detailBody.scrollTo(0);
  if (copy !== detailCopy) {
    detailCopy = copy;
    detailText.content = copy;
  }
}

function moveDetailAgent(direction: -1 | 1) {
  const ids = [...detailGroups.keys()];
  if (detailAgent && ids.length > 1) {
    setDetailAgent(replayDetailAgent(ids, detailAgent, direction));
  }
}

function showDetails() {
  if (!recording || loading || !timelineOpen || canvas.panel) return;
  stop();
  detailOpen = true;
  detail.title = ` ${canvas.t('Action')} `;
  setDetailBounds(replayDetailBounds(canvas.viewportLayout));
  refreshDetails();
  detailBody.scrollTo(0);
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

function addLiveTracks(calls: readonly ReplayCall[], activities: readonly ReplayActivity[]) {
  const ensureTrack = (id: string) => {
    let track = tracks.find(({ agentId }) => agentId === id);
    if (!track) {
      track = new AgentLane(renderer, id, []);
      tracks.push(track);
      lanes.add(track);
    }
    return track;
  };
  const previousCount = tracks.length;
  for (const call of calls) ensureTrack(call.agentId).addCall(call);
  for (const { event } of activities) {
    if (effects.animationIntervals(event.agent.id).length) ensureTrack(event.agent.id);
  }
  if (tracks.length !== previousCount) {
    syncTrackLayout();
    message = '';
    updateStatus();
    canvas.requestRender();
  }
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
  const dispose = renderer.onAnimationTick(ACTIVITY_FRAMES_PER_SECOND, () => {
    if (live === session && session.following) advanceLive();
  });
  try {
    while (!abort.signal.aborted) {
      const archived = await source.archived();
      const added = await source.refresh(abort.signal);
      if (abort.signal.aborted) return;
      const activities = source.recording.activities!;
      const appended = activities.slice(offset);
      session.visualEnd = Math.max(session.visualEnd,
        effects.appendEvents(appended, added.map(({ agentId }) => agentId)));
      addLiveTracks(added, appended);
      offset = activities.length;
      if (archived) {
        live = undefined;
        zoomSlider.requestRender();
        source.recording.recordedThrough = source.at;
        end = Math.max(start, source.at, session.visualEnd, source.recording.versions.at(-1)?.timestamp ?? start);
        if (session.following) positionTimeline(end - timelineSpan());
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
    const visualEnd = effects.setEvents(next.activities ?? [], next.calls.map(({ agentId }) => agentId));
    currentRun = directory;
    lastOpened = directory;
    recording = next;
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
    const agents = new Map<string, ReplayCall[]>();
    for (const call of recording.calls) {
      start = Math.min(start, call.startedAt);
      end = Math.max(end, call.endedAt);
      const entries = agents.get(call.agentId);
      if (entries) entries.push(call);
      else agents.set(call.agentId, [call]);
    }
    for (const { event, timestamp } of recording.activities ?? []) {
      start = Math.min(start, timestamp);
      if (!agents.has(event.agent.id) && effects.animationIntervals(event.agent.id, recording.historyThrough).length)
        agents.set(event.agent.id, []);
    }
    hiddenAgents.clear();
    zoom = savedView?.zoom ?? DEFAULT_TIMELINE_ZOOM;
    timelineStart = start;
    zoomSlider.requestRender();
    for (const track of tracks) track.destroy();
    tracks = Array.from(agents, ([agentId, calls]) => new AgentLane(renderer, agentId, calls));
    for (const track of tracks) lanes.add(track);
    syncTrackLayout();
    message = tracks.length ? '' : 'No actions recorded';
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
    if (incoming) {
      const interrupted = Date.now() - incoming.at >= REPLAY_STALE_MS;
      end = Math.max(start, interrupted ? incoming.at : Date.now());
      live = {
        source: incoming, abort: new AbortController(), following: false, interrupted,
        zoom: DEFAULT_TIMELINE_ZOOM, visualEnd,
      };
      if (!interrupted) goLive();
      else {
        positionTimeline(time - timelineSpan());
        updateStatus();
      }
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
  if (zoomSlider.focused) setZoom(currentZoom() + direction * 0.1);
  else if (pan) panTimeline(timelineStart + direction * timelineSpan() / 8);
  else {
    stop();
    seek(time + direction * Math.max(1, Math.round(timelineSpan() / 80)));
  }
}

function stepAction(direction: -1 | 1) {
  if (!recording) return;
  const actions = tracks.flatMap(track => actionRows.flatMap(kind => track.actions(kind)));
  const action = replayActionStep(actions, selected, time, direction);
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
  timelineRows: () => timelineOpen ? Math.max(1, Math.min(tracks.length * actionRows.length, 6)) : undefined,
  detailBounds: () => detailGeometry,
  ownsInput: () => !canvas.panel && !canvas.help && !canvas.contextMenu?.isOpen &&
    (ruler.focused || zoomSlider.focused || detailBody.focused),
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
    get Left() { return detailBody.focused ? () => moveDetailAgent(-1) : rulerHasFocus() ? () => stepTimeline(-1) : undefined; },
    get Right() { return detailBody.focused ? () => moveDetailAgent(1) : rulerHasFocus() ? () => stepTimeline(1) : undefined; },
    get 'extend-Left'() { return rulerHasFocus() ? () => stepTimeline(-1, true) : undefined; },
    get 'extend-Right'() { return rulerHasFocus() ? () => stepTimeline(1, true) : undefined; },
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
          recording = undefined;
          selected = undefined;
          detailAgent = undefined;
          dismissPanel(false);
          effects.setEvents([]);
          for (const track of tracks) track.destroy();
          tracks = [];
          const previousProjection = projection;
          projection = new CanvasHistoryProjection([]);
          message = 'Choose a recording';
          canvas.viewStatus.set({ id: 'replay-run', text: '' });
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
      const showScrollbar = tracks.length * actionRows.length > rows;
      const columnsChanged = !timeline.visible || timeline.width !== panel.width || rulerEndGutter.visible !== showScrollbar;
      if (timeline.width !== panel.width) {
        timeline.width = panel.width;
        zoomSlider.width = panel.width >= 34 ? '28%' : 4;
      }
      if (timeline.height !== panel.height) timeline.height = panel.height;
      if (timeline.top !== panel.y) timeline.top = panel.y;
      if (lanes.height !== rows) lanes.height = rows;
      if (lanes.verticalScrollBar.visible !== showScrollbar) lanes.verticalScrollBar.visible = showScrollbar;
      if (rulerEndGutter.visible !== showScrollbar) rulerEndGutter.visible = showScrollbar;
      if (columnsChanged && detailOpen) lanes.afterLayout(() => {
        if (detailOpen) refreshDetails();
      });
    }
    const bounds = !hidden && detailOpen ? replayDetailBounds(layout) : undefined;
    if (setDetailBounds(bounds) && bounds) refreshDetails();
    if (!bounds && detailBody.focused) canvas.focus();
    if (hidden || !panel) cancelTimelineGestures();
    if (timeline.visible !== Boolean(panel)) timeline.visible = Boolean(panel);
  },
};
const detachControls = attachControls(canvas, () => renderer.destroy(), createTerminalClipboardPort(renderer), workspace);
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
  detachControls();
  projection.dispose();
  workspace.dispose();
});
renderer.on('blur', cancelTimelineGestures);
renderer.on('resize', cancelTimelineGestures);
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
await Promise.all([state.flush(), settings.flush()]);
for (const error of state.errors) console.error(error);
