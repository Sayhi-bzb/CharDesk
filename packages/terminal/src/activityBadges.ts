import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import { getGraphemeCellWidth, iterateGraphemes } from '@chardesk/protocol';

export type ActivityLocation = { id: string; bounds: CellRect };
export type ActivityBadge = CellRect & {
  id: string;
  label: string;
  target: { x: number; y: number };
};
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function activityTitles(
  locations: readonly (ActivityLocation & { name: string })[],
  viewport: CellRect,
  blocked: (rect: CellRect) => boolean
) {
  const titles: (CellRect & { id: string; label: string })[] = [];
  const placed = new Set<string>();
  for (const { id, name, bounds } of locations) {
    if (placed.has(id)) continue;
    const visible = intersectCellRects(bounds, viewport);
    if (!visible) continue;
    let label = '';
    let width = 2;
    for (const { segment } of iterateGraphemes(name)) {
      const cells = getGraphemeCellWidth(segment);
      if (width + cells > Math.min(14, viewport.width)) break;
      label += segment;
      width += cells;
    }
    if (!label) continue;
    const x = clamp(visible.x - viewport.x, 0, viewport.width - width);
    const y = visible.y - viewport.y;
    const positions = [
      { x, y: y - 1 },
      { x, y: y + visible.height },
      { x: visible.x - viewport.x + visible.width, y },
      { x: visible.x - viewport.x - width, y },
      { x, y: y - 2 },
      { x, y: y + visible.height + 1 },
    ];
    const position = positions
      .map((point) => ({ ...point, width, height: 1 }))
      .find(
        (rect) =>
          rect.x >= 0 &&
          rect.x + width <= viewport.width &&
          rect.y >= 0 &&
          rect.y < viewport.height &&
          !blocked(rect) &&
          !titles.some((title) => intersectCellRects(title, rect))
      );
    if (!position) continue;
    titles.push({ ...position, id, label: ` ${label} ` });
    placed.add(id);
  }
  return titles;
}

export function activityBadges(
  locations: readonly ActivityLocation[],
  viewport: CellRect,
  blocked: (rect: CellRect) => boolean = () => false
): ActivityBadge[] {
  if (viewport.width < 3 || viewport.height < 1) return [];
  const badges: ActivityBadge[] = [];
  const halfX = (viewport.width - 3) / 2,
    halfY = (viewport.height - 1) / 2;
  const center = { x: viewport.x + (viewport.width - 1) / 2, y: viewport.y + halfY };
  for (const { id, bounds } of locations) {
    if (intersectCellRects(bounds, viewport)) continue;
    const target = {
      x: Math.floor(
        bounds.width <= viewport.width
          ? bounds.x + bounds.width / 2
          : clamp(center.x, bounds.x, bounds.x + bounds.width - 1)
      ),
      y: Math.floor(
        bounds.height <= viewport.height
          ? bounds.y + bounds.height / 2
          : clamp(center.y, bounds.y, bounds.y + bounds.height - 1)
      ),
    };
    const dx = target.x - center.x,
      dy = target.y - center.y;
    const horizontal = Math.abs(dx) / Math.max(0.5, halfX),
      vertical = Math.abs(dy) / Math.max(0.5, halfY);
    const scale = 1 / Math.max(horizontal, vertical);
    const x = clamp(Math.round(halfX + dx * scale), 0, viewport.width - 3);
    const y = clamp(Math.round(halfY + dy * scale), 0, viewport.height - 1);
    const sideX =
      bounds.x + bounds.width <= viewport.x ? -1 : bounds.x >= viewport.x + viewport.width ? 1 : 0;
    const sideY =
      bounds.y + bounds.height <= viewport.y
        ? -1
        : bounds.y >= viewport.y + viewport.height
          ? 1
          : 0;
    const arrow =
      sideY < 0
        ? sideX < 0
          ? '↖'
          : sideX > 0
            ? '↗'
            : '↑'
        : sideY > 0
          ? sideX < 0
            ? '↙'
            : sideX > 0
              ? '↘'
              : '↓'
          : sideX < 0
            ? '←'
            : '→';
    const alongY = horizontal >= vertical;
    const limit = alongY ? viewport.height : Math.ceil(viewport.width / 4);
    for (let attempt = 0; attempt < limit * 2; attempt++) {
      const offset = Math.ceil(attempt / 2) * (attempt % 2 ? 1 : -1);
      const position = {
        x: alongY ? x : x + offset * 4,
        y: alongY ? y + offset : y,
        width: 3,
        height: 1,
      };
      if (
        position.x < 0 ||
        position.x + 3 > viewport.width ||
        position.y < 0 ||
        position.y >= viewport.height
      )
        continue;
      if (blocked(position) || badges.some((badge) => intersectCellRects(badge, position)))
        continue;
      badges.push({ ...position, id, label: `${arrow} ●`, target });
      break;
    }
  }
  return badges;
}
