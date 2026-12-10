import { getTextCellWidth } from '@chardesk/protocol';
import type { CellRect } from '@chardesk/cell-core';
import { timelineRulerInterval, type ReplayAnimationInterval } from './replay-sampler.ts';
import type { ReplayCall, ReplayVersion } from './replay-recording.ts';

export function replayTimelineGutter(agentCount: number, showCalls: boolean) {
  return 2 + Math.max(3, String(agentCount).length) + (showCalls ? 6 : 0);
}

export function timelineColumn(time: number, left: number, span: number, width: number) {
  return Math.round((time - left) / span * Math.max(0, width - 1));
}

export function timelineTimeAt(column: number, left: number, span: number, width: number) {
  return left + Math.round(column * span / Math.max(1, width - 1));
}

export function formatReplayTime(ms: number, tenths = true) {
  const seconds = Math.floor(ms / 1000);
  const base = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return tenths ? `${base}.${Math.floor(ms % 1000 / 100)}` : base;
}

export function replayRuler(
  start: number, left: number, span: number, width: number, time: number, following: boolean, cellMs?: number
) {
  const marks = Array<string>(width).fill(' ');
  if (following) {
    for (let x = 1; x < width - 1; x += 8) marks[x] = '·';
    return { marks: marks.join(''), head: width - 1 };
  }
  const interval = timelineRulerInterval(span, width);
  const columnAt = cellMs === undefined ? (at: number) => timelineColumn(at, left, span, width)
    : (at: number) => liveTimelineColumn(at, left, start, cellMs);
  const lastColumn = Math.max(0, width - (cellMs === undefined ? 1 : 2));
  const right = cellMs === undefined ? left + span : left + span + cellMs - 1;
  for (let offset = Math.max(0, Math.ceil((left - start) / interval)) * interval;
    start + offset <= right && columnAt(start + offset) <= lastColumn; offset += interval) {
    const x = columnAt(start + offset);
    const label = offset < 1000 ? `${offset}ms` : `${offset / 1000}s`;
    if (cellMs !== undefined && x + label.length > lastColumn) {
      const labelStart = Math.max(0, x - label.length);
      for (let column = labelStart; column < x; column++) marks[column] = label[column - labelStart]!;
      marks[x] = '┃';
    } else {
      const tick = `┃${label}`.slice(0, width - x);
      for (let column = 0; column < tick.length; column++) marks[x + column] = tick[column]!;
    }
    const next = Math.min(width, columnAt(start + offset + interval));
    for (let mark = x + label.length + 2; mark < next; mark += 4) marks[mark] = '·';
  }
  const column = columnAt(time);
  const head = time >= left && time <= right && column <= lastColumn
    ? (cellMs !== undefined && column === lastColumn ? width - 1 : column) : -1;
  return { marks: marks.join(''), head };
}

export type ReplayTimelineAction =
  | { kind: 'call'; call: ReplayCall; start: number; end: number }
  | { kind: 'animation'; animation: ReplayAnimationInterval; sourceTool?: string; start: number; end: number };

export function replayTimelineKinds(showCalls: boolean, showAnimations: boolean) {
  const kinds: ReplayTimelineAction['kind'][] = [];
  if (showCalls) kinds.push('call');
  if (showAnimations) kinds.push('animation');
  return kinds;
}

export function replayPlayheadActionColumn(head: number, width: number, live: boolean) {
  return live ? Math.min(head, width - 2) : head;
}

export function replayCallTool(call: ReplayCall) {
  if (call.tool === 'canvas_history' && call.details && typeof call.details === 'object' &&
      'input' in call.details && typeof call.details.input === 'string') {
    try {
      if (JSON.parse(call.details.input)?.action === 'undo') return 'undo';
    } catch {
      return call.tool;
    }
  }
  return call.tool;
}

export function replayActionTool(action: ReplayTimelineAction) {
  if (action.kind === 'call') return replayCallTool(action.call);
  const kind = action.animation.activity.event.kind;
  return action.sourceTool ?? (kind === 'code-preview' ? 'code' : kind);
}

export function replayCallInterval(call: ReplayCall, liveEnd?: number): ReplayTimelineAction {
  return { kind: 'call', call, start: call.startedAt,
    end: call.status === 'working' ? Math.max(call.startedAt, liveEnd ?? call.endedAt) : call.endedAt };
}

export function sameReplayTimelineAction(a: ReplayTimelineAction, b: ReplayTimelineAction | undefined) {
  return a.kind === 'call' ? b?.kind === 'call' && a.call === b.call
    : b?.kind === 'animation' && a.animation.activity === b.animation.activity;
}

export function replayActionAt(action: ReplayTimelineAction, time: number) {
  if (time < action.start) return false;
  if (time === action.start || time < action.end) return true;
  return time === action.end && action.kind === 'call' && action.call.status === 'working';
}

export function replayActionAgent(action: ReplayTimelineAction) {
  return action.kind === 'call' ? action.call.agentId : action.animation.activity.event.agent.id;
}

export function resolveReplayAction(
  versions: readonly ReplayVersion[],
  action: ReplayTimelineAction,
) {
  if (action.kind === 'call') return { time: action.start, bounds: action.call.bounds, version: undefined };
  const { event, timestamp } = action.animation.activity;
  if (action.animation.start > timestamp)
    return { time: action.animation.start, bounds: event.bounds, version: undefined };
  if (event.kind === 'history' || event.kind === 'code-preview' || (event.kind === 'read' && event.historical))
    return { time: timestamp, bounds: event.bounds, version: undefined };
  const version = versions.findIndex(entry => entry.version === event.version);
  return { time: timestamp, bounds: event.bounds, version: version < 0 ? undefined : version };
}

export function replayActionViewport(canvas: CellRect, bounds: CellRect, detail?: CellRect) {
  const width = detail ? Math.max(1, detail.x - canvas.x) : canvas.width;
  return {
    x: bounds.x - Math.max(0, Math.floor((width - bounds.width) / 2)),
    y: bounds.y - Math.max(0, Math.floor((canvas.height - bounds.height) / 2)),
  };
}

export function replayActionStep(actions: ReplayTimelineAction[], selected: ReplayTimelineAction | undefined, time: number, direction: -1 | 1) {
  const sorted = actions.toSorted((a, b) => a.start - b.start);
  const index = sorted.findIndex(action => sameReplayTimelineAction(action, selected));
  if (index >= 0) return sorted[index + direction];
  return direction > 0 ? sorted.find(action => action.start >= time) : sorted.findLast(action => action.start <= time);
}

export function replayActionPick(actions: readonly ReplayTimelineAction[]) {
  if (actions.length > 1) return { kind: 'column' } as const;
  const action = actions[0];
  if (action && (action.kind !== 'call' || action.call.status !== 'failed')) return { kind: 'action', action } as const;
}

type ReplayWindow = { start: number; end: number };
export type ReplayTrackAction = { left: number; right: number; label: string };
export type ReplayProjectedAction = { left: number; right: number; action: ReplayTimelineAction };
export type ReplayTimelineWindow = { left: number; span: number; width: number;
  live?: { origin: number; time: number; cellMs: number; through: number } };

export function projectReplayActions(actions: readonly ReplayTimelineAction[], window: ReplayTimelineWindow): ReplayProjectedAction[] {
  if (window.width < 1) return [];
  return actions.flatMap(action => {
    const columns = window.live
      ? replayLiveActionColumns([action], { ...window.live, width: window.width - 1 })
      : replayActionColumns([action], window);
    return columns.map(column => ({ ...column, action }));
  });
}

export function replayActionsAtColumn(projected: readonly ReplayProjectedAction[], column: number) {
  return projected.filter(({ left, right }) => left <= column && column <= right).map(({ action }) => action);
}

export function replayTrackLabel({ action, left, right }: ReplayProjectedAction, interrupted: boolean) {
  const label = { tool: replayActionTool(action), status: action.kind === 'call' ? action.call.status : undefined };
  return { left, right, label: replayActionLabel(label, right - left + 1, interrupted) };
}

export function replayActionColumns(
  ranges: readonly ReplayWindow[],
  window: { left: number; span: number; width: number }
) {
  const { left, span, width } = window;
  const right = left + span;
  return ranges.flatMap(range => {
    if (range.end < left || range.start > right) return [];
    return [{
      left: timelineColumn(Math.max(left, range.start), left, span, width),
      right: timelineColumn(Math.min(right, range.end), left, span, width),
    }];
  });
}

export function replayLiveActionColumns(
  ranges: readonly ReplayWindow[],
  window: { origin: number; time: number; cellMs: number; width: number; through?: number }
) {
  const { origin, time, cellMs, width } = window;
  if (width < 1) return [];
  const last = width - 1;
  const columnAt = (at: number) => liveCellIndex(at, origin, cellMs);
  const newest = columnAt(time);
  const oldest = newest - last;
  return ranges.flatMap(range => {
    const left = columnAt(range.start);
    const right = columnAt(range.end);
    if (right < oldest || left > newest || range.start > (window.through ?? time)) return [];
    return [{
      left: Math.max(0, left - oldest),
      right: Math.min(last, right - oldest),
    }];
  });
}

function liveCellIndex(time: number, origin: number, cellMs: number) {
  return Math.floor((time - origin) / cellMs);
}

export function liveCellStart(time: number, origin: number, cellMs: number) {
  return origin + liveCellIndex(time, origin, cellMs) * cellMs;
}

export function liveTimelineColumn(time: number, left: number, origin: number, cellMs: number) {
  return liveCellIndex(time, origin, cellMs) - liveCellIndex(left, origin, cellMs);
}

export function replayLiveCellDuration(zoom: number) {
  return Math.round(1000 - zoom * 500);
}

export function replayActionLabel(call: Pick<ReplayCall, 'tool' | 'status'>, width: number, interrupted: boolean) {
  const tag = call.tool.replace(/^canvas_/, '').replace(/\p{Cc}/gu, ' ');
  const failed = call.status === 'failed' || call.status === 'interrupted' ||
    (call.status === 'working' && interrupted);
  const label = failed ? (getTextCellWidth(`× ${tag}`) <= width ? `× ${tag}` : '×') : tag;
  return getTextCellWidth(label) <= width ? label : '';
}

function replayLabelColumn(
  action: ReplayTrackAction,
  label: string,
  owners: readonly (ReplayTrackAction | undefined)[],
  alignRight: boolean
) {
  const cells = getTextCellWidth(label);
  if (!cells) return;
  const preferred = alignRight ? action.right - cells + 1 : Math.floor((action.left + action.right - cells + 1) / 2);
  let available = 0;
  let column: number | undefined;
  for (let x = action.left; x <= action.right; x++) {
    available = owners[x] === action ? available + 1 : 0;
    if (available < cells) continue;
    const candidate = x - cells + 1;
    if (column === undefined || Math.abs(candidate - preferred) < Math.abs(column - preferred))
      column = candidate;
  }
  return column;
}

export function paintReplayLane<Ink>(
  actions: readonly ReplayTrackAction[],
  layout: { gutter: number; head: number; live: boolean; showOrigin: boolean },
  colors: { range: Ink; label: Ink; accent: Ink; muted: Ink; foreground: Ink; background: Ink },
  write: (text: string, x: number, fg: Ink, bg: Ink) => void,
  fill: (x: number, width: number, color: Ink) => void
) {
  const { gutter, head, live, showOrigin } = layout;
  const owners: (ReplayTrackAction | undefined)[] = [];
  for (const action of actions) {
    fill(gutter + action.left, action.right - action.left + 1, colors.range);
    for (let x = action.left; x <= action.right; x++) owners[x] = action;
  }
  const overHead = head >= 0 && owners[head] !== undefined;
  const overOrigin = owners[0] !== undefined;
  if (showOrigin && !live) owners[0] = undefined;
  for (const action of actions) {
    let label = action.label;
    if (!label) continue;
    let column = replayLabelColumn(action, label, owners, live);
    if (column === undefined && label.startsWith('× ')) {
      label = '×';
      column = replayLabelColumn(action, label, owners, live);
    }
    if (column !== undefined) write(label, gutter + column, colors.label, colors.range);
  }
  if (showOrigin && !live)
    write('┃', gutter, overOrigin ? colors.accent : colors.muted, overOrigin ? colors.range : colors.background);
  if (head >= 0)
    write('┃', gutter + head, overHead ? colors.accent : colors.foreground, overHead ? colors.range : colors.background);
}

export function zoomedTimelineStart(time: number, left: number, span: number, nextSpan: number) {
  const anchorTime = time >= left && time <= left + span ? time : left + span / 2;
  return Math.round(anchorTime - (anchorTime - left) / span * nextSpan);
}

export function replayZoomTrack(zoom: number, width: number) {
  if (width < 1) return '';
  const thumb = Math.round(zoom * (width - 1));
  return '━'.repeat(thumb) + '█' + '─'.repeat(width - thumb - 1);
}
