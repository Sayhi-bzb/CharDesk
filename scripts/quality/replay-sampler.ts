import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { GridCellSource } from '@chardesk/cell-plane/types';
import { observationRegions } from '../../packages/local-runtime/src/agents.ts';
import { ACTIVITY_DURATION_UNIT_MS, ACTIVITY_FRAMES_PER_SECOND } from '../../packages/terminal/src/activityTiming.ts';
import { MutationPresentation } from '../../packages/terminal/src/mutationPresentation.ts';
import { ActivitySchedule } from '../../packages/terminal/src/activitySchedule.ts';
import { MAX_WRITE_UNITS, type WriteSweep } from '../../packages/terminal/src/tachyon-engine.ts';
import type { ReplayActivity } from './replay-recording.ts';

export const DEFAULT_TIMELINE_ZOOM = 0.5;
export const TIMELINE_MIN_TICK_MS = 3 * 1000 / ACTIVITY_FRAMES_PER_SECOND;

export function timelineZoomSpan(duration: number, zoom: number) {
  const minimum = Math.min(duration, 2 * ACTIVITY_DURATION_UNIT_MS);
  return Math.round(duration * (minimum / duration) ** zoom);
}

export function timelineRulerInterval(span: number, width: number) {
  const target = Math.max(TIMELINE_MIN_TICK_MS, span * 10 / Math.max(1, width - 1));
  const unit = 10 ** Math.floor(Math.log10(target));
  return ([1, 2, 5, 10].find((step) => step * unit >= target) ?? 10) * unit;
}

export type ReplayAnimationInterval = {
  activity: ReplayActivity;
  start: number;
  end: number;
  effect: 'character' | 'line' | 'highlight';
};
type PreparedActivity = ReplayAnimationInterval & {
  presentation?: MutationPresentation;
  changed?: readonly CellRect[];
};
const ANIMATION_BUCKET_MS = 1000;

export function createReplaySampler<Color>(
  roleColor: (index: number) => Color,
  write: (units: number, duration: number) => WriteSweep
) {
  let buckets = new Map<number, PreparedActivity[]>();
  let animations = new Map<string, ReplayAnimationInterval[]>();
  let agentOrder = new Map<string, number>();
  let schedule = new ActivitySchedule();
  const agentNumber = (id: string) => String((agentOrder.get(id) ?? 0) + 1).padStart(3, '0');
  const agentPresentation = (id: string) => {
    return { number: agentNumber(id), color: roleColor(agentOrder.get(id) ?? 0) };
  };
  let time = 0;
  function appendEvents(events: readonly ReplayActivity[], orderedIds: Iterable<string> = [],
    onInterval?: (interval: ReplayAnimationInterval) => void) {
    const addAgent = (id: string) => {
      if (!agentOrder.has(id)) agentOrder.set(id, agentOrder.size);
    };
    for (const id of orderedIds) addAgent(id);
    let visualEnd = 0;
    for (const activity of events) {
      const { timestamp } = activity;
      if (!Number.isSafeInteger(Math.floor(timestamp))) throw new Error('Invalid replay activity time.');
      addAgent(activity.event.agent.id);
      const { event } = activity;
      const presentation = 'before' in event ? new MutationPresentation(event, event.bounds) : undefined;
      const duration = presentation
        ? presentation.units && presentation.units <= MAX_WRITE_UNITS ? presentation.duration : 0
        : activity.highlightDurationMs ?? ACTIVITY_DURATION_UNIT_MS;
      const { start, end } = schedule.place(event, timestamp, duration);
      if (duration) {
        const interval: ReplayAnimationInterval = {
          activity, start, end, effect: presentation?.mode ?? 'highlight',
        };
        const prepared = { ...interval, presentation, changed: presentation?.changedRegions() };
        for (let bucket = Math.floor(timestamp / ANIMATION_BUCKET_MS); bucket * ANIMATION_BUCKET_MS < end; bucket++) {
          const entries = buckets.get(bucket);
          if (entries) entries.push(prepared);
          else buckets.set(bucket, [prepared]);
        }
        const track = animations.get(event.agent.id);
        if (track) track.push(interval);
        else animations.set(event.agent.id, [interval]);
        onInterval?.(interval);
      }
      visualEnd = Math.max(visualEnd, end);
    }
    return visualEnd;
  }
  return {
    agentPresentation,
    agentNumber,
    appendEvents,
    setEvents(events: readonly ReplayActivity[], orderedIds: Iterable<string> = [],
      onInterval?: (interval: ReplayAnimationInterval) => void) {
      buckets = new Map();
      animations = new Map();
      agentOrder = new Map();
      schedule = new ActivitySchedule();
      return appendEvents(events, orderedIds, onInterval);
    },
    animationIntervals(agentId: string, historyThrough?: number): readonly ReplayAnimationInterval[] {
      const intervals = animations.get(agentId) ?? [];
      if (historyThrough === undefined) return intervals;
      return intervals.flatMap(interval => interval.start > historyThrough ? [] : [
        interval.end > historyThrough ? { ...interval, end: historyThrough } : interval,
      ]);
    },
    seek(timestamp: number) {
      time = timestamp;
    },
    frame(
      viewport: CellRect,
      source: GridCellSource,
      hiddenAgents?: ReadonlySet<string>,
      includesVersion?: (version: string) => boolean,
      editsAfter?: (version: string, bounds: CellRect) => readonly CellRect[]
    ) {
      const regions: { bounds: CellRect; color: Color; agentId: string; observation?: true }[] = [];
      const labels: { id: string; name: string; bounds: CellRect; color: Color }[] = [];
      const presentations = [];
      const occupied = new Map<number, CellRect[]>();
      const visible = { ...viewport, x: viewport.x - 1, width: viewport.width + 2 };
      const activities = buckets.get(Math.floor(time / ANIMATION_BUCKET_MS)) ?? [];
      const delayed = new Map<number, { present: MutationPresentation; superseded: CellRect[] }>();
      for (const [index, entry] of activities.entries()) {
        const { activity: { timestamp, event }, presentation, start, end } = entry;
        if (!presentation || start === timestamp || time < timestamp || time >= end ||
            !intersectCellRects(event.bounds, visible) ||
            (includesVersion && !includesVersion(event.version))) continue;
        const present = new MutationPresentation(presentation);
        const superseded = editsAfter ? present.resolveOverlaps(editsAfter(event.version, event.bounds)) : [];
        delayed.set(index, { present, superseded: superseded.concat(present.reconcile(source)) });
      }
      for (let index = activities.length - 1; index >= 0; index--) {
        const { activity: { event, timestamp }, start, end, presentation, changed } = activities[index]!;
        if (time < timestamp || time >= end) continue;
        if (hiddenAgents?.has(event.agent.id)) continue;
        if (presentation && !intersectCellRects(event.bounds, visible)) continue;
        const id = event.agent.id;
        const { number, color } = agentPresentation(id);
        const label = { id, name: number, bounds: event.bounds, color };
        if (!presentation) {
          for (const bounds of observationRegions(event)) regions.unshift({ bounds, color, agentId: id, observation: true });
          labels.push(label);
          continue;
        }
        if (includesVersion && !includesVersion(event.version)) {
          const visibleChanges = changed?.filter(bounds => intersectCellRects(bounds, visible));
          if (visibleChanges?.length) {
            for (const bounds of visibleChanges) regions.unshift({ bounds, color, agentId: id });
            labels.push(label);
          }
          continue;
        }
        const saved = delayed.get(index);
        const present = saved?.present ?? new MutationPresentation(presentation);
        if (!saved) present.reconcile(source);
        for (const [earlier, { superseded }] of delayed)
          if (earlier < index && superseded.length) present.resolveOverlaps(superseded);
        present.resolveOverlapsByRow(occupied);
        if (!present.active) continue;
        if (time >= start) {
          const elapsed = time - start;
          if (present.timedReveal || elapsed >= present.revealDuration) present.sample(present.units, elapsed);
          else {
            const sweep = write(present.units, present.revealDuration);
            try {
              present.sample(sweep.advance(elapsed) ?? present.units, elapsed);
            } finally {
              sweep.dispose();
            }
          }
          labels.push(label);
          regions.unshift(...present.feedbackRegions.map((bounds) => ({ bounds, color, agentId: id })));
        }
        for (const bounds of present.changedRegions()) {
          const row = occupied.get(bounds.y);
          if (row) row.push(bounds);
          else occupied.set(bounds.y, [bounds]);
        }
        presentations.unshift(present);
      }
      return { regions, labels, presentations };
    },
  };
}
