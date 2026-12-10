import { RGBA } from '@opentui/core';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { GridCellSource } from '@chardesk/cell-plane/types';
import { terminalRoleColor, type ActivityLabel, type ActivityRegion } from '../../packages/terminal/src/activityEffects.ts';
import { ACTIVITY_FRAMES_PER_SECOND, ACTIVITY_HIGHLIGHT_MS } from '../../packages/terminal/src/activityTiming.ts';
import { MutationPresentation } from '../../packages/terminal/src/mutationPresentation.ts';
import type { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { MAX_WRITE_UNITS, TachyonEffects } from '../../packages/terminal/src/tachyonfx.ts';
import type { ReplayActivity, ReplayCall } from './replay-recording.ts';

export const DEFAULT_TIMELINE_ZOOM = 0.5;
export const TIMELINE_MIN_TICK_MS = 3 * 1000 / ACTIVITY_FRAMES_PER_SECOND;

export function timelineZoomSpan(duration: number, zoom: number) {
  const minimum = Math.min(duration, ACTIVITY_HIGHLIGHT_MS);
  return Math.round(duration * (minimum / duration) ** zoom);
}

export function playheadColor(range: RGBA) {
  const [red, green, blue] = range.toInts();
  return RGBA.fromInts(255 - red, 255 - green, 255 - blue);
}

type AnimationWindow = { activity: ReplayActivity; end: number };
type PreparedActivity = AnimationWindow & { presentation?: MutationPresentation };
const ANIMATION_BUCKET_MS = 1000;

export function createReplayEffects(canvas: CanvasSurface) {
  let effects: TachyonEffects | undefined;
  let buckets = new Map<number, PreparedActivity[]>();
  let windows = new Map<number, AnimationWindow[]>();
  let agentOrder = new Map<string, number>();
  const agentPresentation = (id: string) => {
    const index = agentOrder.get(id) ?? 0;
    return { number: String(index + 1).padStart(3, '0'), color: terminalRoleColor(canvas, index) };
  };
  let time = 0;
  return {
    agentPresentation,
    setEvents(events: readonly ReplayActivity[], orderedIds: Iterable<string> = []) {
      const nextBuckets = new Map<number, PreparedActivity[]>();
      const nextWindows = new Map<number, AnimationWindow[]>();
      const order = new Map<string, number>();
      const addAgent = (id: string) => {
        if (!order.has(id)) order.set(id, order.size);
      };
      for (const id of orderedIds) addAgent(id);
      let visualEnd = 0;
      for (const activity of events) {
        const { timestamp, activityId } = activity;
        if (!Number.isSafeInteger(Math.floor(timestamp))) throw new Error('Invalid replay activity time.');
        addAgent(activity.event.agent.id);
        const { event } = activity;
        const presentation = 'before' in event ? new MutationPresentation(event, event.bounds) : undefined;
        const duration = presentation
          ? presentation.units && presentation.units <= MAX_WRITE_UNITS ? presentation.duration : 0
          : ACTIVITY_HIGHLIGHT_MS;
        const animationEnd = timestamp + duration;
        if (duration) {
          const prepared = { activity, end: animationEnd, presentation };
          for (let bucket = Math.floor(timestamp / ANIMATION_BUCKET_MS); bucket * ANIMATION_BUCKET_MS < animationEnd; bucket++) {
            const entries = nextBuckets.get(bucket);
            if (entries) entries.push(prepared);
            else nextBuckets.set(bucket, [prepared]);
          }
        }
        if (activityId !== undefined && duration) {
          const existing = nextWindows.get(activityId);
          const window = { activity, end: animationEnd };
          if (existing) existing.push(window);
          else nextWindows.set(activityId, [window]);
        }
        visualEnd = Math.max(visualEnd, animationEnd);
      }
      buckets = nextBuckets;
      windows = nextWindows;
      agentOrder = order;
      return visualEnd;
    },
    actionEnd(call: Pick<ReplayCall, 'activityId' | 'endedAt'>, historyThrough = Infinity) {
      if (call.activityId === undefined) return call.endedAt;
      return (windows.get(call.activityId) ?? []).reduce(
        (end, window) => Math.max(end, Math.min(window.end, historyThrough)),
        call.endedAt,
      );
    },
    animationWindows(activityId: number | undefined): readonly AnimationWindow[] {
      return activityId === undefined ? [] : windows.get(activityId) ?? [];
    },
    seek(timestamp: number) {
      time = timestamp;
    },
    frame(viewport: CellRect, source: GridCellSource, hiddenAgents?: ReadonlySet<string>) {
      const regions: ActivityRegion[] = [];
      const labels: ActivityLabel[] = [];
      const cursors = [];
      const presentations = [];
      const occupied = new Map<number, CellRect[]>();
      const visible = { ...viewport, x: viewport.x - 1, width: viewport.width + 2 };
      const activities = buckets.get(Math.floor(time / ANIMATION_BUCKET_MS)) ?? [];
      for (let index = activities.length - 1; index >= 0; index--) {
        const { activity: { event, timestamp }, end, presentation } = activities[index]!;
        if (time < timestamp || time >= end) continue;
        if (hiddenAgents?.has(event.agent.id)) continue;
        if (presentation && !intersectCellRects(event.bounds, visible)) continue;
        const id = event.agent.id;
        const { number, color } = agentPresentation(id);
        const label = { id, name: number, bounds: event.bounds, color };
        if (!presentation) {
          regions.unshift({ bounds: event.bounds, color, observation: true });
          labels.push(label);
          continue;
        }
        const present = new MutationPresentation(presentation);
        present.reconcile(source);
        present.resolveOverlapsByRow(occupied);
        if (!present.active) continue;
        const sweep = (effects ??= new TachyonEffects()).write(present.units, present.duration);
        try {
          present.visible = sweep.advance(time - timestamp) ?? present.units;
        } finally {
          sweep.dispose();
        }
        const row = occupied.get(event.bounds.y);
        if (row) row.push(event.bounds);
        else occupied.set(event.bounds.y, [event.bounds]);
        labels.push(label);
        presentations.unshift(present);
        regions.unshift(...present.feedbackRegions.map((bounds) => ({ bounds, color })));
        if (present.cursor) cursors.unshift({ bounds: present.cursor, color });
      }
      return { regions, labels, cursors, presentations };
    },
  };
}
