import { expect, test } from 'bun:test';
import { ReplayTimelineState } from './replay-activity-view.ts';
import { replayActivityBucket, replayPlaybackLabel, replayTimeAtColumn, replayTimelineLayout } from './replay-view.ts';

test('Timeline counts agents separately from the single human lane and reserves only visible chrome', () => {
  const tracks = replayTimelineLayout(16, ['call', 'animation'], true);
  expect(tracks.activity).toBe(false);
  expect(tracks.rows).toBe(33);
  expect(tracks.requestedRows).toBe(7);
  expect(tracks.fit(132, 7).columns).toBe(132 - tracks.gutter - 1);
  const chart = replayTimelineLayout(17, ['animation'], false);
  expect(chart.activity).toBe(true);
  expect(chart.fit(132, 7)).toEqual({ chartWidth: 95, listWidth: 36, scrollbar: false, columns: 95 });
  expect(chart.fit(68, 7).columns).toBe(68);
  expect(replayTimelineLayout(0, [], true).requestedRows).toBe(1);
});

test('Live head, hit test and activity list resolve the same final bucket', () => {
  expect(replayTimeAtColumn(9, 10, 100, 4000, 500)).toBe(4100);
  expect(replayActivityBucket(8, 10, 100, 4000, 500)).toEqual({ start: 4100, duration: 500, label: '500 ms' });
  expect(replayPlaybackLabel(0, 2000, 1000, true, false)).toBe('0:01.0  −0:01.0');
});

test('Timeline projection is reused for cursor moves and invalidated by new inputs', () => {
  const state = new ReplayTimelineState();
  const project = (time: number) => state.project({ start: 0, end: 500, time, left: 0, span: 500, width: 30,
    kinds: ['animation'], following: false });
  const first = project(0);
  expect(project(12)).toBe(first);
  state.append([], [], [], [{ kind: 'human', start: 12, end: 15, commits: [] }]);
  const next = project(12);
  const hidden = new Set<string>();
  expect(next.projected).toHaveLength(1);
  expect(next.actionsAt(1, hidden)).toHaveLength(1);
  hidden.add('human');
  expect(next.actionsAt(1, hidden)).toHaveLength(0);
  hidden.clear();
  expect(next.actionsAt(1, hidden)).toHaveLength(1);
});
