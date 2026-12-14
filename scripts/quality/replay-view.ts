import { replayActionDiff, replayDetailRows, replayHistoricalReadText } from './replay-details.ts';
import type { ReplayActivity, ReplayVersion } from './replay-recording.ts';
import { getTextCellWidth } from '@chardesk/protocol';
import { type ReplayTimelineState, replayActivityLayout, replayUsesActivityView } from './replay-activity-view.ts';
import { formatReplayTime, replayActionAgent, replayActionName, replayActionStep, replayCallInterval, replayTimelineGutter, resolveReplayAction, timelineTimeAt, type ReplayTimelineAction } from './replay-timeline.ts';

export const replayPlaybackRates = [0.5, 1, 2] as const;

export function replayTimelineLayout(agents: number, kinds: readonly ReplayTimelineAction['kind'][], human: boolean) {
  const activity = replayUsesActivityView(agents);
  const rows = agents * kinds.length + Number(human);
  const gutter = activity ? 0 : replayTimelineGutter(agents + Number(human), kinds.includes('call'), human);
  return {
    activity, rows, gutter, requestedRows: Math.max(1, Math.min(rows, 7)),
    fit(width: number, height: number) {
      const { chartWidth, listWidth } = replayActivityLayout(width, height, activity);
      const scrollbar = !activity && rows > height;
      return { chartWidth, listWidth, scrollbar, columns: Math.max(0, chartWidth - gutter - Number(scrollbar)) };
    },
  };
}

export function replayPlaybackLabel(start: number, end: number, time: number, live: boolean, following: boolean) {
  const elapsed = formatReplayTime(time - start, !following);
  if (!live) return elapsed + ' / ' + formatReplayTime(end - start);
  return following ? elapsed : elapsed + '  −' + formatReplayTime(Math.max(0, end - time));
}

export function replayTimeAtColumn(x: number, width: number, left: number, span: number, cellMs?: number) {
  return cellMs === undefined ? timelineTimeAt(x, left, span, width) : left + Math.min(x, Math.max(0, width - 2)) * cellMs;
}

export function replayActivityBucket(column: number, width: number, left: number, span: number, cellMs?: number) {
  const duration = cellMs ?? span / Math.max(1, width - 1);
  const start = cellMs === undefined ? left + column * duration : replayTimeAtColumn(column, width, left, span, cellMs);
  const label = duration < 1 ? `${duration.toPrecision(1)} ms` : duration < 1000
    ? `${Math.round(duration)} ms` : `${Number((duration / 1000).toFixed(2))} s`;
  return { start, duration, label };
}

export function replayActivityRow(action: ReplayTimelineAction, start: number, number: string, width: number) {
  const tool = replayActionName(action);
  const timeLabel = `${formatReplayTime(action.start - start)}  `;
  const gap = Math.max(1, width - getTextCellWidth(timeLabel + number + tool));
  return { timeLabel, description: ' '.repeat(gap) + tool, failed: action.kind === 'call' && action.call.status === 'failed' };
}

export function replayStep(state: ReplayTimelineState, kinds: readonly ReplayTimelineAction['kind'][],
  hidden: ReadonlySet<string>, selected: ReplayTimelineAction | undefined, time: number, direction: -1 | 1, end?: number) {
  const activity = replayUsesActivityView(state.agents.size);
  const actions = state.index.between(-Infinity, Infinity, end)
    .filter(action => (action.kind === 'human' || kinds.includes(action.kind)) &&
      (!activity || !hidden.has(replayActionAgent(action))));
  return replayActionStep(actions, selected, time, direction);
}

const historicalReadText = new WeakMap<ReplayActivity, string>();
const mutationDiffs = new WeakMap<ReplayActivity, NonNullable<ReturnType<typeof replayActionDiff>>>();

export function replayInspectorRows(actions: ReplayTimelineAction[], options: {
  timelineState: ReplayTimelineState; versions: readonly ReplayVersion[]; start: number; time: number; width: number;
  translate: (label: string) => string; expandedDetailInputs: ReadonlySet<string>; live?: { interrupted: boolean; end: number };
}) {
  const { timelineState, versions, start, time, width, translate, expandedDetailInputs, live } = options;
  const related = new Set(actions);
  const presentCalls = new Set(actions.flatMap(action => action.kind === 'call' ? [action.call] : []));
  const linked = new Set<number>();
  for (const action of actions) {
    const activityId = action.kind === 'animation' ? action.animation.activity.activityId
      : action.kind === 'call' ? action.call.activityId : undefined;
    if (activityId === undefined || linked.has(activityId)) continue;
    linked.add(activityId);
    const linkedCall = timelineState.callsByActivity.get(activityId);
    if (linkedCall && !presentCalls.has(linkedCall.call))
      related.add(replayCallInterval(linkedCall.call, live?.end, linkedCall.event));
    for (const animation of timelineState.animationsByActivity.get(activityId) ?? []) related.add(animation);
  }
  return replayDetailRows(actions, {
    start, time, width,
    related: [...related],
    hasVersion: version => versions.some(item => item.version === version),
    versionForCall: id => versions.findLast(item => item.actor.activityId === id)?.version,
    versionLabel: `[${translate('Canvas version')}]`,
    expandedInputs: expandedDetailInputs,
    empty: translate('No actions in this column'), live,
    historicalRead: {
      label: translate('Historical content'),
      unavailable: translate('Historical version unavailable'),
      empty: translate('Empty range'),
      read(activity) {
        const cached = historicalReadText.get(activity);
        if (cached !== undefined) return cached;
        const text = replayHistoricalReadText(versions, activity);
        if (text !== undefined) historicalReadText.set(activity, text);
        return text;
      },
    },
    diff: {
      before: translate('Before'),
      after: translate('After'),
      empty: translate('Empty range'),
      clipped: translate('Preview clipped'),
      read(activity) {
        const cached = mutationDiffs.get(activity);
        if (cached) return cached;
        const diff = replayActionDiff(versions, activity);
        if (diff) mutationDiffs.set(activity, diff);
        return diff;
      },
    },
    historyUnavailable: translate('Historical version unavailable'),
    translate,
  });
}

export function replayJumpTarget(versions: readonly ReplayVersion[], action: ReplayTimelineAction, version?: string) {
  const target = resolveReplayAction(versions, action);
  if (version === undefined) return target;
  const frame = versions.findIndex(item => item.version === version);
  return frame < 0 ? target : { ...target, time: versions[frame]!.timestamp, version: frame };
}
