import { nearestInDirection, type SpatialRect } from "@ui-sdk/core";
import type { WidgetId, WidgetNode, WidgetTree } from "./types.js";

export const gridOwnerId = (tree: WidgetTree, id: WidgetId): WidgetId | null => {
  let node = tree.nodes.get(id);
  while (node && node.kind !== "grid") node = node.parentId ? tree.nodes.get(node.parentId) : undefined;
  return node?.id ?? null;
};

const orderedGridCells = (items: readonly WidgetNode[]) => items
  .filter((item) => item.kind === "grid-cell" && !item.disabled)
  .sort((a, b) => (a.rowIndex ?? 1) - (b.rowIndex ?? 1) || (a.columnIndex ?? 1) - (b.columnIndex ?? 1));

export const gridEntry = (items: readonly WidgetNode[], remembered?: WidgetId): WidgetNode | undefined => {
  const cells = orderedGridCells(items);
  return cells.find((cell) => cell.id === remembered) ?? cells.find((cell) => cell.selected) ?? cells[0];
};

const gridPosition = (row: number, column: number): SpatialRect => ({
  left: column, right: column, top: row, bottom: row,
});

export const gridTarget = (items: readonly WidgetNode[], current: WidgetNode, key: string): WidgetId => {
  const row = current.rowIndex ?? 1;
  const column = current.columnIndex ?? 1;
  if (key === "Home" || key === "End") {
    const line = orderedGridCells(items).filter((cell) => cell.rowIndex === row);
    return (key === "Home" ? line[0] : line.at(-1))?.id ?? current.id;
  }

  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const direction = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  const candidates: { key: WidgetId; rect: SpatialRect }[] = [];
  for (const cell of items) {
    const { rowIndex, columnIndex } = cell;
    if (cell.kind !== "grid-cell" || cell.disabled || rowIndex == null || columnIndex == null) continue;
    if (horizontal ? rowIndex !== row : columnIndex !== column) continue;
    candidates.push({ key: cell.id, rect: gridPosition(rowIndex, columnIndex) });
  }
  if (direction < 0) candidates.reverse();
  return nearestInDirection(
    gridPosition(row, column),
    candidates,
    horizontal ? [direction, 0] : [0, direction],
  ) ?? current.id;
};
