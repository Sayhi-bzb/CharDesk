import type { WidgetCommand } from "./interaction.js";
import type { WidgetId } from "./types.js";

export type CellSelectionState = Readonly<{
  selectedIds: readonly WidgetId[];
  anchorId: WidgetId | null;
  focusedId: WidgetId | null;
}>;

export const emptyCellSelection = (): CellSelectionState => ({
  selectedIds: [], anchorId: null, focusedId: null,
});

export const selectCellId = (
  state: CellSelectionState,
  id: WidgetId,
  options: Readonly<{ additive?: boolean; range?: readonly WidgetId[] }> = {},
): CellSelectionState => {
  const range = options.range?.length ? options.range : [id];
  const selected = options.additive
    ? [...new Set([...state.selectedIds, ...range])]
    : [...range];
  return { selectedIds: selected, anchorId: state.anchorId ?? id, focusedId: id };
};

export const toggleCellSelection = (state: CellSelectionState, id: WidgetId): CellSelectionState => {
  const selected = state.selectedIds.includes(id)
    ? state.selectedIds.filter((item) => item !== id)
    : [...state.selectedIds, id];
  return { selectedIds: selected, anchorId: state.anchorId ?? id, focusedId: id };
};

export const clearCellSelection = (state: CellSelectionState): CellSelectionState => ({
  selectedIds: [], anchorId: null, focusedId: state.focusedId,
});


export type CellListSelectionState = Readonly<{
  selectedIds: ReadonlySet<WidgetId>;
  anchor: Readonly<{ id: WidgetId; base: ReadonlySet<WidgetId> }> | null;
  commits: number;
}>;

type ListSelectionRow = Readonly<{ id: WidgetId; disabled?: boolean }>;
type ListSelectionOrder = Readonly<{
  items: readonly ListSelectionRow[];
  indexOf: (id: WidgetId) => number | undefined;
}>;

export const createCellListSelection = (ids: Iterable<WidgetId> = []): CellListSelectionState => ({
  selectedIds: new Set(ids),
  anchor: null,
  commits: 0,
});

const sameSelection = (left: ReadonlySet<WidgetId>, right: ReadonlySet<WidgetId>): boolean => {
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
};

export const replaceCellListSelection = (
  state: CellListSelectionState,
  ids: Iterable<WidgetId>,
): CellListSelectionState => {
  const selectedIds = new Set(ids);
  if (sameSelection(selectedIds, state.selectedIds)) {
    return state.anchor ? { ...state, anchor: null } : state;
  }
  return { ...state, selectedIds, anchor: null };
};

export const applyCellListSelectionCommand = (
  state: CellListSelectionState,
  command: WidgetCommand,
  { items, indexOf }: ListSelectionOrder,
): CellListSelectionState => {
  if (command.type !== "activate" && command.type !== "focus") return state;
  if (command.type === "focus" && command.selectionAnchorId === undefined) return state;

  const selectableIndex = (id: WidgetId | null | undefined) => {
    if (id == null) return undefined;
    const index = indexOf(id);
    const item = index === undefined ? undefined : items[index];
    return item && item.id === id && !item.disabled ? index : undefined;
  };
  const target = selectableIndex(command.targetId);
  if (target === undefined) return state;

  if (command.selectionAnchorId === undefined) {
    const selectedIds = new Set(state.selectedIds);
    if (!selectedIds.delete(command.targetId)) selectedIds.add(command.targetId);
    return { selectedIds, anchor: { id: command.targetId, base: selectedIds }, commits: state.commits + 1 };
  }

  const previous = selectableIndex(state.anchor?.id);
  const start = previous ?? selectableIndex(command.selectionAnchorId) ?? target;
  const anchor = previous === undefined
    ? { id: items[start]!.id, base: state.selectedIds }
    : state.anchor!;
  const selectedIds = new Set(anchor.base);
  const end = Math.max(start, target);
  for (let index = Math.min(start, target); index <= end; index += 1) {
    const item = items[index]!;
    if (!item.disabled) selectedIds.add(item.id);
  }
  if (sameSelection(selectedIds, state.selectedIds)) {
    return anchor === state.anchor ? state : { ...state, anchor };
  }
  return { selectedIds, anchor, commits: state.commits + 1 };
};
