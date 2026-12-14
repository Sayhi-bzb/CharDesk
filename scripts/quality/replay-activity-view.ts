import { replayActionsAtColumn, replayActionAgent, replayCallInterval, projectReplayActions, sameReplayTimelineAction, type ReplayProjectedAction,
  type ReplayCallAction, type ReplayTimelineAction, type ReplayTimelineWindow } from './replay-timeline.ts';
import type { ReplayActivity, ReplayCall } from './replay-recording.ts';
import type { ReplayAnimationInterval } from './replay-sampler.ts';

export function replayUsesActivityView(agentCount: number) {
  return agentCount > 16;
}

export function replayActivityLayout(width: number, rows: number, active: boolean) {
  const listWidth = active && width >= 72 && rows >= 1 ? Math.min(36, Math.floor(width / 3)) : 0;
  return { chartWidth: width - listWidth - Number(listWidth > 0), listWidth };
}

class ReplayTimelineSegment {
  readonly actions: ReplayTimelineAction[];
  readonly #maxEnd: Float64Array;

  constructor(actions: readonly ReplayTimelineAction[]) {
    this.actions = actions.toSorted((a, b) => a.start - b.start);
    this.#maxEnd = new Float64Array(this.actions.length);
    const index = (left: number, right: number): number => {
      if (left >= right) return -Infinity;
      const mid = (left + right) >>> 1;
      const end = Math.max(this.actions[mid]!.end, index(left, mid), index(mid + 1, right));
      this.#maxEnd[mid] = end;
      return end;
    };
    index(0, this.actions.length);
  }

  collect(from: number, to: number, actions: ReplayTimelineAction[]) {
    const visit = (left: number, right: number) => {
      if (left >= right) return;
      const mid = (left + right) >>> 1;
      if (this.#maxEnd[mid]! < from) return;
      visit(left, mid);
      const action = this.actions[mid]!;
      if (action.start > to) return;
      if (action.end >= from) actions.push(action);
      visit(mid + 1, right);
    };
    visit(0, this.actions.length);
  }
}

type HumanAction = Extract<ReplayTimelineAction, { kind: 'human' }>;
type AnimationAction = Extract<ReplayTimelineAction, { kind: 'animation' }>;

export class ReplayTimelineIndex {
  readonly #segments: Array<ReplayTimelineSegment | undefined> = [];
  readonly pending = new Map<string, ReplayCallAction>();
  humanTail?: HumanAction;

  constructor(actions: readonly ReplayTimelineAction[] = []) {
    this.append(actions);
  }

  append(actions: readonly ReplayTimelineAction[]) {
    if (!actions.length) return;
    let level = Math.floor(Math.log2(actions.length));
    let merged = actions;
    for (let previous = 0; previous <= level; previous++) {
      const segment = this.#segments[previous];
      if (!segment) continue;
      this.#segments[previous] = undefined;
      merged = [...segment.actions, ...merged];
      level = Math.floor(Math.log2(merged.length));
    }
    this.#segments[level] = new ReplayTimelineSegment(merged);
  }

  between(from: number, to: number, pendingEnd?: number) {
    const actions: ReplayTimelineAction[] = [];
    for (let level = this.#segments.length - 1; level >= 0; level--)
      this.#segments[level]?.collect(from, to, actions);
    if (this.humanTail && this.humanTail.start <= to && this.humanTail.end >= from) actions.push(this.humanTail);
    actions.sort((a, b) => a.start - b.start);
    for (const { call, event } of this.pending.values())
      if (call.startedAt <= to && Math.max(pendingEnd ?? call.endedAt, call.startedAt) >= from)
        actions.push(replayCallInterval(call, pendingEnd, event));
    return actions;
  }
}

export class ReplayTimelineState {
  readonly index = new ReplayTimelineIndex();
  readonly agents = new Set<string>();
  readonly callsByActivity = new Map<number, ReplayCallAction>();
  readonly animationsByActivity = new Map<number, AnimationAction[]>();
  readonly #events = new Map<number, ReplayActivity['event']>();
  readonly #calls = new Map<string, ReplayCallAction>();
  #indexedHumans = 0;
  #projection?: { key: string; through: number; data: ReturnType<typeof replayTimelineProjection> };

  project(input: {
    start: number; end: number; time: number; left: number; span: number; width: number;
    kinds: readonly ReplayTimelineAction['kind'][]; following: boolean; cellMs?: number;
  }) {
    const { start, end, time, left, span, width, kinds, following, cellMs } = input;
    const right = left + span + (cellMs ?? 1) - 1;
    const window: ReplayTimelineWindow = { left, span, width,
      live: cellMs ? { origin: start, time: following ? time : left + span, cellMs, through: following ? time : right } : undefined,
    };
    const through = window.live?.through ?? Infinity;
    const pending = this.index.pending.size && cellMs ? Math.floor((Math.min(end, right) - start) / cellMs) : 0;
    const key = [start, left, span, width, cellMs, following, pending, ...kinds].join('|');
    const cached = this.#projection;
    if (cached?.key === key && through >= cached.through &&
        (cached.data.nextStart === Infinity || through < cached.data.nextStart)) return cached.data;
    const data = replayTimelineProjection(this.index, window, [...kinds, 'human'], cellMs ? end : undefined);
    this.#projection = { key, through, data };
    return data;
  }

  append(calls: readonly ReplayCall[], activities: readonly ReplayActivity[], intervals: readonly ReplayAnimationInterval[],
    humans: readonly HumanAction[], historyThrough = Infinity) {
    this.#projection = undefined;
    const settled: ReplayTimelineAction[] = [];
    for (const { activityId, event } of activities) {
      if (activityId === undefined || this.#events.has(activityId)) continue;
      this.#events.set(activityId, event);
      const linked = this.callsByActivity.get(activityId);
      if (linked) linked.event = event;
    }
    for (const call of calls) {
      this.agents.add(call.agentId);
      const event = call.activityId === undefined ? undefined : this.#events.get(call.activityId);
      const previous = this.#calls.get(call.id);
      if (previous && !this.index.pending.has(call.id)) continue;
      const action = replayCallInterval(call, undefined, event);
      this.#calls.set(call.id, action);
      if (call.activityId !== undefined) this.callsByActivity.set(call.activityId, action);
      if (call.status === 'working') this.index.pending.set(call.id, action);
      else {
        this.index.pending.delete(call.id);
        settled.push(action);
      }
    }
    for (const interval of intervals) {
      if (interval.start > historyThrough) continue;
      const animation = interval.end > historyThrough ? { ...interval, end: historyThrough } : interval;
      const action: AnimationAction = { kind: 'animation', animation, start: animation.start, end: animation.end };
      this.agents.add(animation.activity.event.agent.id);
      const activityId = animation.activity.activityId;
      if (activityId !== undefined) {
        const related = this.animationsByActivity.get(activityId);
        if (related) related.push(action);
        else this.animationsByActivity.set(activityId, [action]);
      }
      settled.push(action);
    }
    const tail = humans.at(-1);
    while (this.#indexedHumans < humans.length - 1) settled.push(humans[this.#indexedHumans++]!);
    this.index.humanTail = tail;
    this.index.append(settled);
  }
}

export function replayTimelineProjection(index: ReplayTimelineIndex, window: ReplayTimelineWindow,
  kinds: readonly ReplayTimelineAction['kind'][], pendingEnd?: number) {
  const from = window.left;
  const to = window.left + window.span + (window.live?.cellMs ?? 0);
  const actions = index.between(from, to, pendingEnd).filter(action => kinds.includes(action.kind));
  const projected = projectReplayActions(actions, window);
  const byAgent = new Map<string, ReplayProjectedAction[]>();
  for (const item of projected) {
    const id = replayActionAgent(item.action);
    const lane = byAgent.get(id);
    if (lane) lane.push(item);
    else byAgent.set(id, [item]);
  }
  const through = window.live?.through ?? Infinity;
  const nextStart = actions.reduce((next, item) => item.start > through ? Math.min(next, item.start) : next, Infinity);
  let counts: number[] | undefined;
  let lastColumn: { index: number; actions: ReplayTimelineAction[] } | undefined;
  let excluded = new Set<string>();
  function visibility(hidden: ReadonlySet<string>) {
    if (excluded.size === hidden.size && [...excluded].every(id => hidden.has(id))) return;
    excluded = new Set(hidden);
    counts = lastColumn = undefined;
  }
  return {
    projected, byAgent, nextStart,
    counts(hidden: ReadonlySet<string>) {
      visibility(hidden);
      return counts ??= replayActivityCounts(byAgent, window.width, excluded);
    },
    actionsAt(column: number, hidden: ReadonlySet<string>) {
      visibility(hidden);
      if (lastColumn?.index !== column) {
        const actions = column < 0 ? [] : replayActionsAtColumn(projected, column);
        lastColumn = { index: column, actions: excluded.size
          ? actions.filter(action => !excluded.has(replayActionAgent(action))) : actions };
      }
      return lastColumn.actions;
    },
  };
}

export function replayActivityCounts(byAgent: ReadonlyMap<string, readonly ReplayProjectedAction[]>, width: number,
  hidden: ReadonlySet<string>) {
  const change = Array<number>(width + 1).fill(0);
  for (const [agent, actions] of byAgent) {
    if (hidden.has(agent) || actions[0]?.action.kind === 'human') continue;
    const ranges = actions.length < 2 ? actions : actions.toSorted((a, b) => a.left - b.left);
    let end = -1;
    for (const range of ranges) {
      if (range.right <= end) continue;
      change[Math.max(range.left, end + 1)]!++;
      change[range.right + 1]!--;
      end = range.right;
    }
  }
  let active = 0;
  return change.slice(0, width).map(delta => active += delta);
}

export function paintReplayActivity<Ink>(
  counts: readonly number[],
  human: readonly Pick<ReplayProjectedAction, 'left' | 'right'>[],
  layout: { height: number; head: number; showOrigin: boolean },
  colors: { bar: Ink; head: Ink; muted: Ink },
  write: (glyph: string, x: number, y: number, ink: Ink) => void,
) {
  const { height, head, showOrigin } = layout;
  const glyphs = ' ▁▂▃▄▅▆▇█';
  let headTop = height;
  let originTop = height;
  for (const [x, count] of counts.entries()) {
    if (!count) continue;
    const level = Math.min(height * 8, Math.ceil(Math.log2(count + 1) / Math.log2(513) * height * 8));
    if (x === head) headTop = height - Math.ceil(level / 8);
    if (x === 0) originTop = height - Math.ceil(level / 8);
    for (let row = 0; row * 8 < level; row++)
      write(glyphs[Math.min(8, level - row * 8)]!, x, height - 1 - row, x === head ? colors.head : colors.bar);
  }
  for (const { left, right } of human) {
    for (let x = left; x <= right; x++) {
      if (counts[x]) continue;
      if (x === head) headTop = height - 1;
      if (x === 0) originTop = height - 1;
      write('·', x, height - 1, x === head ? colors.head : colors.muted);
    }
  }
  if (showOrigin && head !== 0)
    for (let y = 0; y < originTop; y++) write('┃', 0, y, colors.muted);
  if (head >= 0 && head < counts.length)
    for (let y = 0; y < headTop; y++) write('┃', head, y, colors.head);
}

export function replayActivityEntries(actions: readonly ReplayTimelineAction[]) {
  const related = new Map<number, number>();
  const entries: ReplayTimelineAction[] = [];
  for (const action of actions) {
    const id = action.kind === 'call' ? action.call.activityId
      : action.kind === 'animation' ? action.animation.activity.activityId : undefined;
    const previous = id === undefined ? undefined : related.get(id);
    if (previous === undefined) {
      if (id !== undefined) related.set(id, entries.length);
      entries.push(action);
    } else if (action.kind === 'animation' && entries[previous]!.kind === 'call') entries[previous] = action;
  }
  return entries.sort((a, b) => a.start - b.start);
}

export function sameReplayActivityEntry(a: ReplayTimelineAction, b: ReplayTimelineAction | undefined) {
  if (sameReplayTimelineAction(a, b)) return true;
  if (!b || a.kind === 'human' || b.kind === 'human' || replayActionAgent(a) !== replayActionAgent(b)) return false;
  const activityId = a.kind === 'call' ? a.call.activityId : a.animation.activity.activityId;
  const otherId = b.kind === 'call' ? b.call.activityId : b.animation.activity.activityId;
  return activityId !== undefined && activityId === otherId;
}
