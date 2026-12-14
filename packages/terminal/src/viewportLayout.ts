import type { CellRect } from '@chardesk/cell-core';

export type CanvasViewportLayout = {
  canvas: CellRect;
  minimap: CellRect | null;
  timeline: CellRect | null;
};

export const TIMELINE_CHROME_ROWS = 2;

export function nextDockFocus<Id>(ids: readonly Id[], focused: Id | undefined, active: Id, direction: number) {
  if (!ids.length) return;
  const current = focused === undefined ? -1 : ids.indexOf(focused);
  if (current >= 0) return ids[(current + direction + ids.length) % ids.length];
  return ids.find(id => id === active) ?? (direction > 0 ? ids[0] : ids.at(-1));
}

export function layoutCanvasViewport(
  area: CellRect,
  minimap: CellRect | null,
  timelineRows?: number
): CanvasViewportLayout {
  const bottom = area.y + area.height;
  const timelineHeight = timelineRows === undefined || area.width < 24 ? 0 :
    Math.min(timelineRows + TIMELINE_CHROME_ROWS, area.height - (minimap ? 5 : 1));
  if (timelineHeight <= TIMELINE_CHROME_ROWS) return { canvas: area, minimap, timeline: null };
  const timeline = { x: area.x, y: bottom - timelineHeight, width: area.width, height: timelineHeight };
  const canvas = { ...area, height: area.height - timelineHeight };
  const minimapHeight = Math.min(minimap?.height ?? 0, canvas.height);
  return { canvas, timeline,
    minimap: minimap && { ...minimap, y: timeline.y - minimapHeight, height: minimapHeight } };
}


export const replayHeaderActions = () => ['settings', 'timeline', 'minimap', 'documents'] as const;

type HeaderItem<Id extends string> = { id: Id; label: string; width: number };

export function layoutHeaderControls<Item extends HeaderItem<string>>(
  width: number,
  left: readonly Item[],
  right: readonly Item[],
  more: Item,
  priority?: Item['id'],
  priorityModes?: readonly Item['id'][]
) {
  const measure = (items: readonly Item[]) =>
    Math.max(0, items.reduce((sum, item) => sum + item.width + 1, 0) - 1);
  const row = (items: readonly Item[], limit: number) => {
    let x = 0;
    return items.flatMap(item => {
      if (x + item.width > limit) return [];
      const control = { ...item, x, y: 0, height: 1 };
      x += item.width + 1;
      return [control];
    });
  };
  const compact = measure(left) + measure(right) + Number(right.length > 0) > width;
  const modeLimit = width - (compact ? more.width + 1 : 0);
  const preferred = compact && priorityModes
    ? new Set(row([
        ...right.filter(item => priorityModes.includes(item.id)),
        ...right.filter(item => !priorityModes.includes(item.id)),
      ], modeLimit).map(item => item.id))
    : undefined;
  const modes = row(preferred ? right.filter(item => preferred.has(item.id)) : right, modeLimit);
  const rightStart = width - measure(modes);
  const first = left.find(item => item.id === priority);
  const actions = row(
    compact ? [more, ...(first ? [first] : []), ...left.filter(item => item !== first)] : left,
    rightStart - Number(modes.length > 0)
  );
  const controls = [...actions, ...modes.map(control => ({ ...control, x: control.x + rightStart }))];
  const overflow = [...left, ...right].filter(item => !controls.some(control => control.id === item.id));
  return { controls, overflow };
}

export function layoutTerminalDialog(area: CellRect, compactWidth?: number) {
  const compact = compactWidth !== undefined;
  const width = Math.min(compact ? Math.min(48, compactWidth) : 76,
    Math.max(0, area.width - (compact ? 8 : 4)));
  const height = Math.min(compact ? 4 : 16, Math.max(0, area.height - (compact ? 4 : 2)));
  return {
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    width,
    height,
  };
}
