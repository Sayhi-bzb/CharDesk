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
type ListRowPositions = Readonly<{
  keys: readonly WidgetId[];
  indexOf: (id: WidgetId) => number | undefined;
}>;

type ListSelectionOrder = Readonly<{
  items: readonly ListSelectionRow[];
  positions?: ListRowPositions;
  indexOf: (id: WidgetId) => number | undefined;
}>;

export const createCellListSelection = (ids: Iterable<WidgetId> = []): CellListSelectionState => ({
  selectedIds: new Set(ids),
  anchor: null,
  commits: 0,
});

class CellListRange implements ReadonlySet<WidgetId> {
  readonly size: number;
  readonly [Symbol.toStringTag] = "Set";
  #excluded: Uint8Array | undefined;
  #materialized: Set<WidgetId> | undefined;

  constructor(
    private readonly base: ReadonlySet<WidgetId>,
    private readonly positions: ListRowPositions,
    items: readonly ListSelectionRow[],
    private readonly first: number,
    private readonly last: number,
  ) {
    const baseSize = base.size;
    const singleton = baseSize === 1 ? base.values().next().value : undefined;
    let size = baseSize;
    for (let index = first; index <= last; index += 1) {
      if (items[index]!.disabled) {
        (this.#excluded ??= new Uint8Array(last - first + 1))[index - first] = 1;
      } else if (baseSize > 1 ? !base.has(positions.keys[index]!) : positions.keys[index] !== singleton) {
        size += 1;
      }
    }
    this.size = size;
  }

  has(id: WidgetId): boolean {
    if (this.base.has(id)) return true;
    const index = this.positions.indexOf(id);
    return index !== undefined && index >= this.first && index <= this.last
      && !this.#excluded?.[index - this.first];
  }

  sameRange(other: CellListRange): boolean {
    return this.base === other.base && this.positions.keys === other.positions.keys
      && this.first === other.first && this.last === other.last
      && (this.#excluded
        ? !!other.#excluded && this.#excluded.every((value, index) => value === other.#excluded![index])
        : !other.#excluded);
  }

  isSubsetOfSnapshot(other: ReadonlySet<WidgetId>): boolean {
    for (const id of this.base) if (!other.has(id)) return false;
    for (let index = this.first; index <= this.last; index += 1) {
      if (!this.#excluded?.[index - this.first] && !other.has(this.positions.keys[index]!)) return false;
    }
    return true;
  }

  copy(): Set<WidgetId> {
    if (this.#materialized) return new Set(this.#materialized);
    const selected = new Set(this.base);
    for (let index = this.first; index <= this.last; index += 1) {
      if (!this.#excluded?.[index - this.first]) selected.add(this.positions.keys[index]!);
    }
    return selected;
  }

  #set(): Set<WidgetId> {
    return (this.#materialized ??= this.copy());
  }

  entries() { return this.#set().entries(); }
  keys() { return this.#set().keys(); }
  values() { return this.#set().values(); }
  [Symbol.iterator]() { return this.values(); }
  forEach(callback: (value: WidgetId, key: WidgetId, set: ReadonlySet<WidgetId>) => void, thisArg?: unknown) {
    this.#set().forEach((id) => callback.call(thisArg, id, id, this));
  }
}

const sameSelection = (left: ReadonlySet<WidgetId>, right: ReadonlySet<WidgetId>): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  if (left instanceof CellListRange) {
    return (right instanceof CellListRange && left.sameRange(right)) || left.isSubsetOfSnapshot(right);
  }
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
  { items, indexOf, positions }: ListSelectionOrder,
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
    const selectedIds = state.selectedIds instanceof CellListRange
      ? state.selectedIds.copy()
      : new Set(state.selectedIds);
    if (!selectedIds.delete(command.targetId)) selectedIds.add(command.targetId);
    return { selectedIds, anchor: { id: command.targetId, base: selectedIds }, commits: state.commits + 1 };
  }

  const previous = selectableIndex(state.anchor?.id);
  const start = previous ?? selectableIndex(command.selectionAnchorId) ?? target;
  const anchor = previous === undefined
    ? { id: items[start]!.id, base: state.selectedIds }
    : state.anchor!;
  const first = Math.min(start, target);
  const last = Math.max(start, target);
  let selectedIds: ReadonlySet<WidgetId>;
  if (positions) {
    selectedIds = new CellListRange(anchor.base, positions, items, first, last);
  } else {
    const selected = new Set(anchor.base);
    for (let index = first; index <= last; index += 1) {
      const item = items[index]!;
      if (!item.disabled) selected.add(item.id);
    }
    selectedIds = selected;
  }
  if (sameSelection(selectedIds, state.selectedIds)) {
    return anchor === state.anchor ? state : { ...state, anchor };
  }
  return { selectedIds, anchor, commits: state.commits + 1 };
};
