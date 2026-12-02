import {
  exportSelectionToAnsi,
  exportSelectionToJSON,
  exportSelectionToString,
  exportToAnsi,
} from '@chardesk/cell-plane/text';
import {
  resolveGridSelectionCoverage,
  validateSelectionWork,
  type GridSelectionCoverage,
} from '../selection/coverage.js';
import { GridManager } from '@chardesk/cell-plane/grid';
import { createGridMapSource } from '@chardesk/cell-plane/grid-source';
import { resolveGridSlot } from '@chardesk/cell-plane/grid-occupancy';
import { cloneTextAttributes } from '@chardesk/cell-plane/ansi';
import type { MarkdownBlock } from '../markdownBlocks.js';
import { exportMarkdownRegion } from '../markdownExport.js';
import { getGraphemeCellWidth } from '@chardesk/protocol';
import type { GridCellSource, GridMap, Point, SelectionArea } from '@chardesk/cell-plane/types';
export interface ClipboardPayload {
  plain: string;
  rich: string | null;
}
export type ClipboardPayloadFormat = 'plain' | 'ansi' | 'markdown';
const toAnsiLikeClipboardText = (value: string) => value.replaceAll('\u001b[', '[');
export const hasClipboardSource = (selections: SelectionArea[], textCursor: Point | null) => {
  return selections.length > 0 || !!textCursor;
};

const projectGridSelection = (
  grid: GridCellSource,
  coverage: GridSelectionCoverage,
  brushColor: string
): GridMap => {
  const projection: GridMap = new Map();
  coverage.spans.forEach(({ y, minX, maxX }) => {
    for (let x = minX; x <= maxX; x++) {
      const key = GridManager.toKey(x, y);
      if (resolveGridSlot(grid, { x, y })?.offset === 1) continue;
      projection.set(key, grid.get({ x, y }) ?? { char: ' ', color: brushColor });
    }
  });
  return projection;
};

export const buildClipboardPayload = (
  grid: GridCellSource,
  selections: SelectionArea[],
  textCursor: Point | null,
  brushColor: string,
  format: ClipboardPayloadFormat = 'plain',
  markdownBlocks: readonly MarkdownBlock[] = []
): ClipboardPayload | null => {
  if (!hasClipboardSource(selections, textCursor)) return null;

  if (selections.length > 0) {
    validateSelectionWork(selections);
    const coverage = resolveGridSelectionCoverage(selections, grid);
    if (coverage.bounds) validateSelectionWork([coverage.bounds]);
    const effectiveSelections = [...coverage.areas];
    const projectedGrid = projectGridSelection(grid, coverage, brushColor);
    const projectedSource = createGridMapSource(projectedGrid);
    if (format === 'markdown' && coverage.bounds) {
      const { start, end } = coverage.bounds;
      const viewport = [start.x, start.y, end.x - start.x + 1, end.y - start.y + 1] as const;
      return { plain: exportMarkdownRegion(projectedSource, viewport, selections.length === 1 ? markdownBlocks : [], { proofReader: grid }).content, rich: null };
    }
    return {
      plain:
        format === 'ansi'
          ? toAnsiLikeClipboardText(exportSelectionToAnsi(projectedSource, effectiveSelections))
          : exportSelectionToString(projectedSource, effectiveSelections),
      rich: format === 'ansi' ? null : exportSelectionToJSON(projectedSource, effectiveSelections),
    };
  }

  if (!textCursor) return null;
  const slot = resolveGridSlot(grid, textCursor);
  const cell = slot?.cell;
  const char = cell?.char || ' ';
  const singleCellGrid: GridMap = new Map([
    [
      '0,0',
      {
        char,
        color: cell?.color || brushColor,
        ...(cell?.foregroundMode ? { foregroundMode: cell.foregroundMode } : {}),
        ...(cell?.foregroundRef ? { foregroundRef: cell?.foregroundRef } : {}),
        ...(cell?.backgroundRef ? { backgroundRef: cell?.backgroundRef } : {}),
        ...(cell?.bgColor ? { bgColor: cell.bgColor } : {}),
        ...(cloneTextAttributes(cell?.attrs) ? { attrs: cloneTextAttributes(cell?.attrs) } : {}),
        ...(cell?.href ? { href: cell.href } : {}),
      },
    ],
  ]);
  if (format === 'markdown') {
    const viewport = [0, 0, Math.max(1, getGraphemeCellWidth(char)), 1] as const;
    return {
      plain: exportMarkdownRegion(createGridMapSource(singleCellGrid), viewport).content,
      rich: null,
    };
  }
  return {
    plain:
      format === 'ansi'
        ? toAnsiLikeClipboardText(exportToAnsi(createGridMapSource(singleCellGrid)))
        : char,
    rich:
      format === 'ansi'
        ? null
        : JSON.stringify({
            type: 'ascii-metropolis-zone',
            version: 1,
            cells: [
              {
                x: 0,
                y: 0,
                char,
                color: cell?.color || brushColor,
                ...(cell?.foregroundMode ? { foregroundMode: cell.foregroundMode } : {}),
                ...(cell?.foregroundRef ? { foregroundRef: cell?.foregroundRef } : {}),
                ...(cell?.backgroundRef ? { backgroundRef: cell?.backgroundRef } : {}),
                ...(cell?.bgColor ? { bgColor: cell.bgColor } : {}),
                ...(cloneTextAttributes(cell?.attrs)
                  ? { attrs: cloneTextAttributes(cell?.attrs) }
                  : {}),
                ...(cell?.href ? { href: cell.href } : {}),
              },
            ],
          }),
  };
};
