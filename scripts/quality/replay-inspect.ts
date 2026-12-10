import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  BoxRenderable, Renderable, RGBA, ScrollBoxRenderable,
  TextRenderable, createCliRenderer, createTextAttributes, rgbToHex,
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
  createReplayEffects, DEFAULT_TIMELINE_ZOOM, playheadColor,
  TIMELINE_MIN_TICK_MS, timelineZoomSpan,
} from './replay-effects.ts';
import { createRecordingDiscovery, createRecordingSearch, readRecording, removeReplayRecording, REPLAY_LIBRARY, setReplayArchived, versionAt, type ReplayActivity, type ReplayCall } from './replay-recording.ts';
import { ReplayTrackScroll } from './replay-scroll.ts';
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
      record.archived !== previous.archived;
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
const detail = new ScrollBoxRenderable(renderer, {
  ...box, right: 1, top: 2, height: 10, width: 38, visible: false, zIndex: 3,
  border: true, borderStyle: 'single', borderColor: canvas.colors.muted,
  titleColor: canvas.colors.foreground,
  backgroundColor: canvas.colors.chrome,
});
const detailText = new TextRenderable(renderer, { width: '100%', wrapMode: 'word', paddingLeft: 1, paddingRight: 1 });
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
const toolbarSpacer = new BoxRenderable(renderer, { flexGrow: 1, minWidth: 0 });
const callsButton = new TextRenderable(renderer, {
  width: 8, flexShrink: 0, content: '[Calls]', fg: canvas.colors.foreground,
  attributes: createTextAttributes({ inverse: true }),
  onMouseDown: (event) => {
    if (event.button === 0) {
      toggleCalls();
      focusFloating(ruler);
    }
  },
});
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
let selected: ReplayCall | undefined;
let tracks: AgentLane[] = [];
let disposePlaybackTick: (() => void) | undefined;
let playbackRateIndex = playbackRates.indexOf(savedWorkspace.playbackRate);
let playbackAnchor = { time: 0, clock: 0 };
let followPlayback = true;
let message = runs.length ? 'Choose a recording' : 'No recordings with Canvas history';
let destroyed = false;
let detailOpen = false;
let currentRun: string | undefined;
let lastOpened = savedWorkspace.lastRecording;
let timelineOpen = savedWorkspace.timelineOpen;
let showCalls = true;
const safeText = (value: string) => value.replace(/\p{Cc}/gu, (char) => char === '\n' ? char : ' ');
const duration = () => Math.max(1, end - start);
const timelineSpan = () => timelineZoomSpan(duration(), zoom);
const canZoom = () => timelineZoomSpan(duration(), 1) < duration();
const timelineEnd = () => timelineStart + timelineSpan();
const formatTime = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${Math.floor(ms % 1000 / 100)}`;
};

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
  playbackButton.fg = recording ? colors.foreground : colors.muted;
  speedButton.fg = playbackButton.fg;
  label.fg = colors.muted;
  callsButton.fg = colors.foreground;
  lanes.verticalScrollBar.trackOptions = scrollbarColors();
});

function timeColumn(timestamp: number, width: number) {
  return Math.round((timestamp - timelineStart) / timelineSpan() * Math.max(0, width - 1));
}

function timeAtColumn(x: number, width: number) {
  return timelineStart + Math.round(x * timelineSpan() / Math.max(1, width - 1));
}

function positionTimeline(at: number) {
  timelineStart = Math.max(start, Math.min(end - timelineSpan(), at));
}

function panTimeline(at: number) {
  if (!recording) return;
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
  if (time < timelineStart || time > timelineEnd() || column < 0 || column >= width ||
      column !== timeColumn(time, width)) return false;
  playheadDrag = { owner, column, width, started: false };
  return true;
}

function moveGrabbedPlayhead(owner: Renderable, column: number) {
  const drag = playheadDrag;
  if (drag?.owner !== owner) return false;
  if (!drag.started) {
    stop();
    drag.started = true;
  }
  drag.column = column;
  seekPlayheadAtPointer(column, drag.width);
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
  if (timelineSpan() >= duration()) {
    if (delta) event.stopPropagation();
    return;
  }
  if (!trackScroll.handle(delta ? 'horizontal' : 'vertical', delta)) event.stopPropagation();
}

function setZoom(value: number) {
  if (!recording || !canZoom()) return;
  trackScroll.reset();
  const anchorTime = time >= timelineStart && time <= timelineEnd()
    ? time : timelineStart + timelineSpan() / 2;
  const anchor = (anchorTime - timelineStart) / timelineSpan();
  zoom = Math.max(0, Math.min(1, value));
  positionTimeline(Math.round(anchorTime - anchor * timelineSpan()));
  zoomSlider.requestRender();
  renderTimeline();
}

function rulerInterval(width: number) {
  const target = Math.max(TIMELINE_MIN_TICK_MS, timelineSpan() * 10 / Math.max(1, width - 1));
  const unit = 10 ** Math.floor(Math.log10(target));
  return ([1, 2, 5, 10].find((step) => step * unit >= target) ?? 10) * unit;
}

class TimelineZoom extends Renderable {
  #dragging = false;

  constructor(ctx: CliRenderer) {
    super(ctx, {
      height: 1, width: '28%', minWidth: 4, maxWidth: 34, flexShrink: 0, buffered: true,
      onMouseDown: (event) => {
        if (event.button !== 0 || !recording || !canZoom()) return;
        this.#dragging = true;
        this.dragTo(event.x);
        focusFloating(this);
      },
      onMouseDrag: (event) => {
        if (this.#dragging) this.dragTo(event.x);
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
    const thumb = Math.round(zoom * (this.width - 1));
    buffer.drawText('━'.repeat(thumb) + '█', 0, 0, canZoom() ? foreground : muted, chrome);
    if (thumb + 1 < this.width)
      buffer.drawText('─'.repeat(this.width - thumb - 1), thumb + 1, 0, muted, chrome);
  }
}

class TimelineRuler extends Renderable {
  #press?: { x: number; start: number; head: boolean; dragged: boolean };

  constructor(ctx: CliRenderer) {
    super(ctx, {
      height: 1, flexGrow: 1, buffered: true,
      onMouseDown: (event) => {
        if (event.button !== 0 || !recording) return;
        this.#press = {
          x: event.x, start: timelineStart, dragged: false,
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
        const press = this.#press;
        this.#press = undefined;
        releasePlayhead(this);
        if (press && !press.dragged && event.x === press.x) {
          stop();
          seek(timeAtColumn(event.x - this.screenX, this.width));
        }
      },
      onMouseDragEnd: () => {
        this.#press = undefined;
        releasePlayhead(this);
      },
      onMouseScroll: scrollTimeline,
    });
    this.focusable = true;
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    const { chrome, foreground, muted } = canvas.colors;
    buffer.clear(chrome);
    if (!recording || this.width < 1) return;
    const interval = rulerInterval(this.width);
    const marks = Array<string>(this.width).fill(' ');
    const first = Math.ceil((timelineStart - start) / interval) * interval;
    for (let offset = first; start + offset <= timelineEnd(); offset += interval) {
      const x = timeColumn(start + offset, this.width);
      const label = offset === 0 ? '0ms' : offset < 1000 ? `${offset}ms` : `${offset / 1000}s`;
      const tick = `┃${label}`.slice(0, this.width - x);
      for (let column = 0; column < tick.length; column++) marks[x + column] = tick[column]!;
      const next = Math.min(this.width, timeColumn(start + offset + interval, this.width));
      for (let mark = x + label.length + 2; mark < next; mark += 4)
        marks[mark] = '·';
    }
    buffer.drawText(marks.join(''), 0, 0, muted, chrome);
    if (time >= timelineStart && time <= timelineEnd())
      buffer.drawText('┃', timeColumn(time, this.width), 0, foreground, chrome);
  }
}

const ruler = new TimelineRuler(renderer);
const zoomSlider = new TimelineZoom(renderer);
renderer.root.add(canvas);
renderer.root.add(timeline);
renderer.root.add(detail);
detail.add(detailText);
timeline.add(playbackRow);
timeline.add(axis);
timeline.add(lanes);
playbackRow.add(playbackButton);
playbackRow.add(label);
playbackRow.add(speedButton);
playbackRow.add(toolbarSpacer);
playbackRow.add(callsButton);
playbackRow.add(zoomSlider);
axis.add(rulerGutter);
axis.add(ruler);
axis.add(rulerEndGutter);

function displayedActionRanges(call: ReplayCall) {
  const historyThrough = recording?.historyThrough ?? Infinity;
  if (showCalls)
    return [{ start: call.startedAt, end: effects.actionEnd(call, historyThrough), animation: undefined }];
  return effects.animationWindows(call.activityId).flatMap(({ activity, end }) =>
    activity.timestamp > historyThrough ? [] :
      [{ start: activity.timestamp, end: Math.min(end, historyThrough), animation: activity }]);
}

class AgentLane extends Renderable {
  #press?: { x: number; head: boolean; dragged: boolean };

  constructor(ctx: CliRenderer, readonly agentId: string, readonly calls: readonly ReplayCall[]) {
    super(ctx, {
      height: 1, width: '100%', buffered: true,
      onMouseDown: (event) => {
        if (event.button !== 0) return;
        const x = this.trackX(event);
        const head = grabPlayhead(this, x, this.width - laneStart);
        this.#press = x < -laneStart ? undefined : { x, head, dragged: false };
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
        const press = this.#press;
        this.#press = undefined;
        releasePlayhead(this);
        if (press && !press.dragged && press.x === this.trackX(event)) {
          if (press.x < 0) this.toggleVisibility();
          else this.pick(press.x);
        }
      },
      onMouseDragEnd: () => {
        this.#press = undefined;
        releasePlayhead(this);
      },
      onMouseScroll: scrollTrack,
    });
  }

  trackX(event: MouseEvent) {
    return event.x - this.screenX - laneStart;
  }

  column(at: number) {
    return timeColumn(at, this.width - laneStart);
  }

  toggleVisibility() {
    if (!hiddenAgents.delete(this.agentId)) hiddenAgents.add(this.agentId);
    this.requestRender();
    canvas.requestRender();
  }

  pick(x: number) {
    const matches = this.calls.flatMap((call) => {
      const columns = this.actionColumns(call).findLast(({ left, right }) => left <= x && x <= right);
      return columns ? [{ call, animation: columns.animation }] : [];
    });
    const picked = matches.findIndex(({ call }) => call === selected);
    const choice = picked < 0 ? matches.at(-1) : matches[(picked + 1) % matches.length];
    if (choice && choice.call.status !== 'failed') jumpToCall(choice.call, true, choice.animation);
  }

  actionColumns(call: ReplayCall) {
    return displayedActionRanges(call).filter(({ start, end }) => end >= timelineStart && start <= timelineEnd())
      .map(({ start, end, animation }) => ({
        left: this.column(Math.max(timelineStart, start)),
        right: this.column(Math.min(timelineEnd(), end)),
        animation,
      }));
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    const { chrome: background, foreground, muted } = canvas.colors;
    buffer.clear(background);
    if (this.width <= laneStart) return;
    const visible = !hiddenAgents.has(this.agentId);
    const { number, color } = effects.agentPresentation(this.agentId);
    const ink = visible ? color : scrollbarColors().backgroundColor;
    const textColor = RGBA.fromHex(resolveContrastingColor('#ffffff', rgbToHex(ink), 4.5));
    const head = this.column(time);
    let insideRange = false;
    let originInsideRange = false;
    buffer.drawText(`${visible ? '◉' : '○'} ${number}`, 0, 0, visible ? color : muted, background);
    for (const call of this.calls) {
      const tag = safeText(call.tool.replace(/^canvas_/, ''));
      for (const { left, right } of this.actionColumns(call)) {
        const width = right - left + 1;
        if (left <= head && head <= right) insideRange = true;
        if (left === 0) originInsideRange = true;
        buffer.fillRect(left + laneStart, 0, width, 1, ink);
        const label = call.status === 'failed' ? (tag.length + 2 <= width ? `× ${tag}` : '×') : tag;
        if (label.length <= width)
          buffer.drawText(label, left + laneStart + Math.floor((width - label.length) / 2), 0, textColor, ink);
      }
    }
    if (timelineStart === start) {
      const line = originInsideRange ? playheadColor(ink) : muted;
      buffer.drawText('┃', laneStart, 0, line, originInsideRange ? ink : background);
    }
    if (time >= timelineStart && time <= timelineEnd()) {
      const line = insideRange ? playheadColor(ink) : foreground;
      buffer.drawText('┃', laneStart + head, 0, line, insideRange ? ink : background);
    }
  }
}

function updateStatus() {
  const evidence = recording?.historyThrough !== undefined
      ? time > recording.historyThrough ? 'Canvas history ends before this point' : 'Partial reconstruction' :
    recording?.evidence === 'reconstructed'
      ? recording.initialViewport ? 'Reconstructed · Regional starting snapshot' : 'Reconstructed' :
      recording?.evidence === 'simulated' ? 'Simulated demo' :
      recording?.evidence === 'history unavailable' ? 'Action log only · No Canvas frames' : '';
  const action = selected?.tool.replace(/^canvas_/, '');
  canvas.viewStatus.set({ id: 'replay-status', text: safeText([message || action, evidence].filter(Boolean).join('   ·   ')),
    onPick: selected ? showDetails : undefined });
  playbackButton.content = disposePlaybackTick ? '[Pause]' : '[Play]';
  playbackButton.fg = recording ? canvas.colors.foreground : canvas.colors.muted;
  speedButton.fg = playbackButton.fg;
  updateTimeLabel();
}

function updateTimeLabel() {
  label.content = recording ? `${formatTime(time - start)} / ${formatTime(end - start)}` : '';
}

function stop() {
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
  const area = canvas.canvasBounds;
  const { x: left, y: top } = area;
  let right = left + area.width;
  if (detail.visible) right = Math.max(left + 1, detail.screenX - canvas.screenX);
  const x = left + Math.max(0, Math.floor((right - left - bounds.width) / 2));
  const y = top + Math.max(0, Math.floor((area.height - bounds.height) / 2));
  model.viewport = { ...model.viewport, x: bounds.x - (x - area.x), y: bounds.y - (y - area.y) };
}

function seek(target: number, locate?: ReplayCall['bounds'], exactVersion?: number) {
  time = Math.min(end, Math.max(start, Math.round(target)));
  if ((!disposePlaybackTick || followPlayback) && (time < timelineStart || time > timelineEnd()))
    positionTimeline(time - Math.floor(timelineSpan() / 2));
  effects.seek(time);
  const beyondHistory = recording?.historyThrough !== undefined && time > recording.historyThrough;
  const index = beyondHistory ? -1 : exactVersion ?? versionAt(recording?.versions ?? [], time);
  if (index !== showing) loadFrame(index);
  if (locate) locateAction(locate);
  canvas.requestRender();
  updateTimeLabel();
  renderTimeline();
}

function renderTimeline() {
  ruler.requestRender();
  for (const track of tracks) track.requestRender();
}
function toggleCalls() {
  showCalls = !showCalls;
  callsButton.attributes = createTextAttributes({ inverse: showCalls });
  renderTimeline();
}
function selectCall(call: ReplayCall) {
  selected = call;
  message = '';
  if (detailOpen) showDetails();
  else if (timelineOpen) focusFloating(ruler);
  updateStatus();
}

function jumpToCall(call: ReplayCall, locateAnimation = false, animation?: ReplayActivity) {
  stop();
  const versions = recording?.versions ?? [];
  const activity = animation ?? (call.activityId === undefined ? undefined :
    recording?.activities?.findLast((entry) => entry.activityId === call.activityId));
  const committed = call.activityId === undefined ? -1 :
    versions.findLastIndex((entry) => entry.actor.activityId === call.activityId);
  const observed = versions.findIndex((entry) => entry.version === activity?.event.version);
  const version = observed >= 0 ? observed : committed;
  const timestamp = locateAnimation && activity
    ? Math.max(activity.timestamp, versions[version]?.timestamp ?? start)
    : versions[committed]?.timestamp ?? activity?.timestamp ?? call.endedAt;
  if (versions.length)
    seek(timestamp, call.bounds ?? activity?.event.bounds, version < 0 ? undefined : version);
  selectCall(call);
}

function showDetails() {
  if (!selected) return;
  const { tool, status, bounds, details, startedAt, endedAt } = selected;
  const range = bounds ? `(${bounds.x}, ${bounds.y})   ${bounds.width} × ${bounds.height}` : '';
  const summary = [tool.replace(/^canvas_/, ''), status, range].filter(Boolean).join(' · ');
  const fields = details && typeof details === 'object' ? Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([label, value]) => `${label[0]!.toUpperCase()}${label.slice(1)}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`) : [];
  const toolTime = `Tool time   ${startedAt - start}–${endedAt - start} ms`;
  detailOpen = true;
  detailText.content = safeText([summary, toolTime, ...fields].join('\n\n'));
  detail.title = ' Action ';
  detail.width = Math.max(20, Math.min(48, Math.floor(renderer.width * 0.5)));
  detail.scrollTo(0);
  detail.visible = true;
  focusFloating(detail);
}

function dismissPanel(restoreFocus = true) {
  detail.visible = false;
  detailOpen = false;
  if (restoreFocus) canvas.focus();
}

function focusFloating(control: Renderable) {
  queueMicrotask(() => {
    if (!destroyed && control.visible) control.focus();
  });
}

function toggleTimeline() {
  cancelPlayheadDrag();
  trackScroll.reset();
  timelineOpen = !timelineOpen;
  timeline.visible = canvas.viewportLayout.timeline !== null;
  if (timelineOpen) focusFloating(ruler);
  else dismissPanel();
  canvas.requestRender();
}

function togglePlayback() {
  if (!recording || loading) return;
  if (disposePlaybackTick) stop();
  else {
    if (time === end) seek(start);
    playUntil(end);
  }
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
  if (!recording) return;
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
    timelineOffset: Math.round(timelineStart - start),
    zoom,
    version: showing === undefined ? undefined : recording.versions[showing]?.version,
  } : undefined);
}

async function open(directory: string, signal?: AbortSignal) {
  rememberWorkspace();
  cancelPlayheadDrag();
  trackScroll.reset();
  const id = ++request;
  loading = true;
  stop();
  message = 'Loading recording…';
  updateStatus();
  try {
    const [next, savedView] = await Promise.all([
      readRecording(directory),
      state.readRecording(directory),
    ]);
    if (id !== request || destroyed) return false;
    if (signal?.aborted) {
      message = '';
      updateStatus();
      return false;
    }
    canvas.cancelGesture();
    const visualEnd = effects.setEvents(next.activities ?? [], next.calls.map(({ agentId }) => agentId));
    currentRun = directory;
    lastOpened = directory;
    recording = next;
    const previousProjection = projection;
    projection = new CanvasHistoryProjection(recording.versions);
    selected = undefined;
    dismissPanel(false);
    canvas.filename = safeText(recording.title);
    canvas.viewStatus.set({ id: 'replay-run', text: canvas.filename, align: 'right', tone: 'muted' });
    showing = undefined;
    start = recording.versions[0]?.timestamp ?? recording.calls[0]?.startedAt ?? 0;
    end = Math.max(recording.versions.at(-1)?.timestamp ?? start,
      Math.min(visualEnd, recording.historyThrough ?? Infinity));
    const agents = new Map<string, ReplayCall[]>();
    for (const call of recording.calls) {
      start = Math.min(start, call.startedAt);
      end = Math.max(end, call.endedAt);
      const entries = agents.get(call.agentId);
      if (entries) entries.push(call);
      else agents.set(call.agentId, [call]);
    }
    hiddenAgents.clear();
    zoom = savedView?.zoom ?? DEFAULT_TIMELINE_ZOOM;
    timelineStart = start;
    zoomSlider.requestRender();
    laneStart = 2 + Math.max(3, String(agents.size).length);
    rulerGutter.width = laneStart;
    for (const track of tracks) track.destroy();
    tracks = Array.from(agents, ([agentId, calls]) => new AgentLane(renderer, agentId, calls));
    for (const track of tracks) lanes.add(track);
    message = recording.calls.length ? '' : 'No actions recorded';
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
    return true;
  } catch (error) {
    if (id !== request || destroyed) return false;
    message = signal ? '' : safeText(String(error));
    updateStatus();
    if (signal && !signal.aborted) throw error;
    return false;
  } finally {
    if (id === request) {
      loading = false;
      if (!destroyed) rememberWorkspace();
    }
  }
}

const rulerHasFocus = () => ruler.focused || zoomSlider.focused;

function moveTimelineFocus(backward: boolean) {
  if (detail.focused) dismissPanel();
  else if (ruler.focused && !backward) zoomSlider.focus();
  else if (zoomSlider.focused && backward) ruler.focus();
  else canvas.focus();
}

function stepTimeline(direction: -1 | 1, pan = false) {
  if (zoomSlider.focused) setZoom(zoom + direction * 0.1);
  else if (pan) panTimeline(timelineStart + direction * timelineSpan() / 8);
  else {
    stop();
    seek(time + direction * Math.max(1, Math.round(timelineSpan() / 80)));
  }
}

function stepAction(direction: -1 | 1) {
  if (!recording) return;
  const calls = showCalls ? recording.calls : recording.calls.filter((call) => displayedActionRanges(call).length > 0);
  const current = selected ? calls.indexOf(selected) : -1;
  const index = current >= 0 ? current + direction :
    direction > 0 ? calls.findIndex((call) => call.startedAt >= time) :
      calls.findLastIndex((call) => call.startedAt <= time);
  const call = calls[index];
  if (call) jumpToCall(call);
}

canvas.replay = {
  frame: (viewport, source) => effects.frame(viewport, source, hiddenAgents),
  togglePlayback,
  toggleTimeline,
  timelineOpen: () => timelineOpen,
  timelineRows: () => timelineOpen ? Math.max(1, Math.min(tracks.length, 6)) : undefined,
  detailBounds: () => detail.visible ? {
    x: detail.screenX - canvas.screenX, y: detail.screenY - canvas.screenY,
    width: detail.width, height: detail.height,
  } : undefined,
  ownsInput: () => !canvas.panel && !canvas.contextMenu?.isOpen &&
    (ruler.focused || zoomSlider.focused || detail.focused),
  commands: {
    escape: () => {
      if (detail.visible) dismissPanel();
      else if (timelineOpen) toggleTimeline();
    },
    'dock-next': () => moveTimelineFocus(false),
    'dock-previous': () => moveTimelineFocus(true),
    get 'dock-activate'() {
      return selected ? () => { if (detailOpen) dismissPanel(); else showDetails(); } : undefined;
    },
    get 'replay-calls'() { return rulerHasFocus() ? toggleCalls : undefined; },
    get 'replay-speed'() { return rulerHasFocus() ? cyclePlaybackRate : undefined; },
    get 'replay-previous-action'() { return recording ? () => stepAction(-1) : undefined; },
    get 'replay-next-action'() { return recording ? () => stepAction(1) : undefined; },
    get Left() { return rulerHasFocus() ? () => stepTimeline(-1) : undefined; },
    get Right() { return rulerHasFocus() ? () => stepTimeline(1) : undefined; },
    get 'extend-Left'() { return rulerHasFocus() ? () => stepTimeline(-1, true) : undefined; },
    get 'extend-Right'() { return rulerHasFocus() ? () => stepTimeline(1, true) : undefined; },
    'replay-timeline-help': () => {
      dismissPanel();
      canvas.help = true;
    },
  },
  sessions: {
    list: (query, archived) => searchRuns(query).filter((record) => record.archived === archived)
      .map(({ directory, title, revision }) => ({ id: directory, title, revision })),
    active: () => currentRun,
    open: async (directory, signal) => { await open(directory, signal); },
    watch: (update, signal) => { void watchRecords(update, signal); },
    manage: async (selection, action, signal) => {
      const record = runs.find(({ directory, revision }) =>
        directory === selection.id && revision === selection.revision);
      if (!record) throw new Error('The recording has changed. Reopen Records and try again.');
      if (action === 'delete') {
        await removeReplayRecording(record, signal);
        if (lastOpened === record.directory) lastOpened = undefined;
        if (currentRun === record.directory) {
          stop();
          canvas.cancelGesture();
          currentRun = undefined;
          recording = undefined;
          selected = undefined;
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
  layout(hidden, { timeline: panel }) {
    rememberWorkspace();
    const { width, height } = canvas.viewportBounds;
    if (panel) {
      if (timeline.width !== panel.width) timeline.width = panel.width;
      if (timeline.height !== panel.height) timeline.height = panel.height;
      if (timeline.top !== panel.y) timeline.top = panel.y;
      const showCallsButton = panel.width >= 34;
      if (callsButton.visible !== showCallsButton) {
        callsButton.visible = showCallsButton;
        zoomSlider.width = showCallsButton ? '28%' : 4;
      }
      const rows = panel.height - TIMELINE_CHROME_ROWS;
      if (lanes.height !== rows) lanes.height = rows;
      const showScrollbar = tracks.length > rows;
      if (lanes.verticalScrollBar.visible !== showScrollbar) lanes.verticalScrollBar.visible = showScrollbar;
      if (rulerEndGutter.visible !== showScrollbar) rulerEndGutter.visible = showScrollbar;
    }
    const showDetail = !hidden && detailOpen && width >= 24 && height >= 5;
    if (hidden || !panel) {
      cancelPlayheadDrag();
      trackScroll.reset();
    }
    if (timeline.visible !== Boolean(panel)) timeline.visible = Boolean(panel);
    if (detail.visible !== showDetail) detail.visible = showDetail;
  },
};
const detachControls = attachControls(canvas, () => renderer.destroy(), createTerminalClipboardPort(renderer), workspace);
renderer.on('destroy', () => {
  rememberWorkspace();
  destroyed = true;
  playheadEdgeScroll.dispose();
  trackScroll.reset();
  disposePlaybackTick?.();
  detachAppearance();
  detachControls();
  projection.dispose();
  workspace.dispose();
});
renderer.on('blur', cancelPlayheadDrag);
renderer.on('resize', cancelPlayheadDrag);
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
