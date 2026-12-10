import type { CellRect } from '@chardesk/cell-core';
import { createTextAttributes, type OptimizedBuffer, type RGBA } from '@opentui/core';

export type ToolPanelId = 'inspector' | 'shape';
export type ToolPanelLine = (
  text: string, x: number, y: number, fg: RGBA, bg: RGBA, width: number, attributes?: number
) => void;

export type CanvasViewportLayout = {
  canvas: CellRect;
  minimap: CellRect | null;
  timeline: CellRect | null;
};

export const TIMELINE_CHROME_ROWS = 2;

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

const heights: Record<ToolPanelId, number> = { inspector: 4, shape: 6 };

export function toolPanelLayout(area: CellRect, panels: ReadonlySet<ToolPanelId>, id: ToolPanelId) {
  const order = [...panels];
  const compact = area.width < 25 ||
    area.height < order.reduce((sum, panel) => sum + heights[panel], 2);
  const width = Math.min(area.width, compact ? 16 : 23);
  const offset = order.slice(0, Math.max(0, order.indexOf(id)))
    .reduce((sum, panel) => sum + (compact ? 1 : heights[panel]), compact ? 0 : 1);
  return {
    x: Math.max(0, area.width - width - (compact ? 0 : 1)),
    y: area.y + offset,
    width,
    height: Math.max(0, Math.min(area.height - offset, compact ? 1 : heights[id])),
    compact,
  };
}

export function drawToolPanelBox(
  buffer: OptimizedBuffer,
  line: ToolPanelLine,
  rect: CellRect,
  title: string,
  colors: { foreground: RGBA; chrome: RGBA; muted: RGBA },
) {
  const { foreground, chrome, muted } = colors;
  buffer.fillRect(rect.x, rect.y, rect.width, rect.height, chrome);
  line('┌' + '─'.repeat(rect.width - 2) + '┐', rect.x, rect.y, muted, chrome, rect.width);
  if (title) {
    line(` ${title} `, rect.x + 1, rect.y, foreground, chrome, rect.width - 2,
      createTextAttributes({ bold: true }));
  }
  line('└' + '─'.repeat(rect.width - 2) + '┘', rect.x, rect.y + rect.height - 1, muted, chrome, rect.width);
  for (let y = rect.y + 1; y < rect.y + rect.height - 1; y++) {
    line('│', rect.x, y, muted, chrome, 1);
    line('│', rect.x + rect.width - 1, y, muted, chrome, 1);
  }
}
