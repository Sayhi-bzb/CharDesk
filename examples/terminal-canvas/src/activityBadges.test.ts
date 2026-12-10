import { expect, test } from 'bun:test';
import { intersectCellRects } from '@chardesk/cell-core';
import { activityBadges, activityTitles } from '../../../packages/terminal/src/activityBadges.ts';

test('activity badges point in eight directions, stay at the viewport edge and target actual cells', () => {
  const viewport = { x: 0, y: 0, width: 40, height: 18 };
  for (const [x, y, arrow] of [
    [-10, 6, '←'],
    [100, 6, '→'],
    [10, -10, '↑'],
    [10, 100, '↓'],
    [-10, -10, '↖'],
    [100, -10, '↗'],
    [-10, 100, '↙'],
    [100, 100, '↘'],
  ] as const) {
    const bounds = { x, y, width: 2, height: 2 };
    const badge = activityBadges([{ id: 'one', bounds }], viewport)[0]!;
    expect(badge.label).toBe(`${arrow} ●`);
    expect(badge.x).toBeGreaterThanOrEqual(0);
    expect(badge.x + badge.width).toBeLessThanOrEqual(viewport.width);
    expect(badge.y).toBeGreaterThanOrEqual(0);
    expect(badge.y + badge.height).toBeLessThanOrEqual(viewport.height);
    expect(
      badge.x === 0 ||
        badge.x + 3 === viewport.width ||
        badge.y === 0 ||
        badge.y + 1 === viewport.height
    ).toBe(true);
    expect(intersectCellRects(bounds, { ...badge.target, width: 1, height: 1 })).not.toBeNull();
  }
  expect(
    activityBadges([{ id: 'visible', bounds: { x: 39, y: 3, width: 10, height: 2 } }], viewport)
  ).toEqual([]);
});

test('edge placement separates peers and avoids occupied overlays without moving the canvas', () => {
  const viewport = { x: -20, y: -15, width: 40, height: 18 };
  const blocked = { x: 30, y: 2, width: 10, height: 8 };
  const locations = Array.from({ length: 8 }, (_, id) => ({
    id: String(id),
    bounds: { x: 100, y: -8, width: 3, height: 3 },
  }));
  const badges = activityBadges(locations, viewport, (rect) =>
    Boolean(intersectCellRects(rect, blocked))
  );
  expect(badges).toHaveLength(8);
  for (const [index, badge] of badges.entries()) {
    expect(intersectCellRects(badge, blocked)).toBeNull();
    for (const other of badges.slice(index + 1))
      expect(intersectCellRects(badge, other)).toBeNull();
  }
  expect(activityBadges(locations, viewport, () => true)).toEqual([]);
  expect(activityBadges(locations, { ...viewport, width: 2 })).toEqual([]);
  expect(activityBadges(locations, { ...viewport, width: 3, height: 1 })).toHaveLength(1);
});

test('large distant regions select a nearby in-region target without enumerating world cells', () => {
  const viewport = { x: -1_000_000, y: -1_000_000, width: 80, height: 24 };
  const bounds = { x: 1_000_000, y: -2_000_000, width: 1_000_000, height: 3_000_000 };
  const badge = activityBadges([{ id: 'large', bounds }], viewport)[0]!;
  expect(badge.label).toBe('→ ●');
  expect(badge.target.x).toBe(bounds.x);
  expect(badge.target.y).toBeGreaterThanOrEqual(viewport.y);
  expect(badge.target.y).toBeLessThan(viewport.y + viewport.height);
});

test('activity titles attach to the range edge and prefer another adjacent row when blocked', () => {
  const viewport = { x: -6, y: -8, width: 40, height: 18 };
  const bounds = { x: -3, y: -7, width: 12, height: 3 };
  const locations = [{ id: 'reader', name: 'Reader', bounds }];
  expect(activityTitles(locations, viewport, () => false)[0]).toMatchObject({ x: 3, y: 0 });
  expect(activityTitles(locations, viewport, (rect) => rect.y === 0)[0]).toMatchObject({
    x: 3,
    y: 4,
  });

  const deeper = [{ ...locations[0]!, bounds: { ...bounds, y: bounds.y + 4 } }];
  expect(activityTitles(deeper, viewport, () => false)[0]).toMatchObject({ x: 3, y: 4 });
});

test('activity titles use each actor’s first placeable location and keep distinct actors with the same name', () => {
  const viewport = { x: 0, y: 0, width: 56, height: 16 };
  const latest = { id: 'a', name: 'Agent', bounds: { x: 4, y: 5, width: 8, height: 2 } };
  const earlier = { ...latest, bounds: { ...latest.bounds, x: 29, y: 10 } };
  const peer = { ...latest, id: 'b', bounds: { ...latest.bounds, x: 42, y: 6 } };
  const locations = [latest, earlier, peer];
  const anchors = (titles: ReturnType<typeof activityTitles>) =>
    titles.map(({ id, x, y }) => [id, x, y]);

  expect(anchors(activityTitles(locations, viewport, () => false))).toEqual([
    ['a', 4, 4],
    ['b', 42, 5],
  ]);
  expect(anchors(activityTitles(locations, viewport, (rect) => rect.x < 15))).toEqual([
    ['a', 29, 9],
    ['b', 42, 5],
  ]);
  const offscreen = { ...latest, bounds: { ...latest.bounds, x: 80 } };
  expect(anchors(activityTitles([offscreen, earlier], viewport, () => false))).toEqual([
    ['a', 29, 9],
  ]);
});
