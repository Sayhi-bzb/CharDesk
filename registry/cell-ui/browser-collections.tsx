import { Item } from "@react-stately/collections";
import { useListState } from "@react-stately/list";
import { tree } from "@ui-sdk/core/tree";
import { usePrimitive } from "@ui-sdk/react/primitive";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CellSemanticRenderer } from "./browser.js";
import { useSdkSingleSelection } from "./browser-single-selection.js";
import { useSdkSelectState, type SelectStateOptions } from "./browser-select-sdk.js";
import type { WidgetCommand } from "./interaction.js";
import { menuCommandEffect } from "./menu-interaction.js";
import { selectCommandEffect } from "./primitive-behavior.js";
import { renderCellTree } from "./browser-tree.js";
import { createCellTreeProjection } from "./tree-navigation.js";
import type { WidgetId } from "./types.js";

export type CellListItem = Readonly<{
  id: string;
  label: string;
  disabled?: boolean;
}>;

export type CellListState = Readonly<{
  items: readonly CellListItem[];
  focusedId: WidgetId | null;
  selectedId: WidgetId | null;
  dispatch: (command: WidgetCommand) => void;
}>;

export const useCellListState = (
  items: readonly CellListItem[],
  options: Readonly<{
    defaultFocusedId?: string;
    defaultSelectedId?: string;
    onAction?: (id: string) => void;
  }> = {}
): CellListState => {
  const state = useListState<CellListItem>({
    items,
    children: (item) => (
      <Item key={item.id} textValue={item.label}>{item.label}</Item>
    ),
    selectionMode: "none",
    disabledKeys: items.filter(({ disabled }) => disabled).map(({ id }) => id),
  });
  const selection = useSdkSingleSelection(
    options.defaultSelectedId,
    () => items.map(({ id }) => id),
    (id) => !!state.collection.getItem(id) && !state.disabledKeys.has(id),
  );
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const initial = options.defaultFocusedId ?? options.defaultSelectedId;
    if (initial) {
      state.selectionManager.setFocused(true);
      state.selectionManager.setFocusedKey(initial);
    }
  }, [options.defaultFocusedId, options.defaultSelectedId, state.selectionManager]);

  const dispatch = useCallback((command: WidgetCommand) => {
    if (command.type !== "focus" && command.type !== "activate") return;
    const key = command.targetId;
    if (!state.collection.getItem(key) || state.disabledKeys.has(key)) {
      state.selectionManager.setFocused(false);
      state.selectionManager.setFocusedKey(null);
      return;
    }
    state.selectionManager.setFocused(true);
    state.selectionManager.setFocusedKey(key);
    if (command.type === "activate") {
      selection.choose(key);
      options.onAction?.(String(key));
    }
  }, [options, selection, state]);
  return {
    items: [...state.collection]
      .map((node) => node.value)
      .filter((item): item is CellListItem => item !== null),
    focusedId: state.selectionManager.focusedKey === null
      ? null
      : String(state.selectionManager.focusedKey),
    selectedId: selection.selectedId,
    dispatch,
  };
};

export type CellSelectItem = CellListItem;

export type CellSelectState = Readonly<{
  id: WidgetId;
  triggerId: WidgetId;
  contentId: WidgetId;
  items: readonly CellSelectItem[];
  open: boolean;
  focusedId: WidgetId;
  selectedId: WidgetId | null;
  selectedItem: CellSelectItem | null;
  renderSemanticNode?: CellSemanticRenderer;
  scrollY: number;
  dispatch: (command: WidgetCommand) => void;
}>;

export const useCellSelectState = (
  id: WidgetId,
  items: readonly CellSelectItem[],
  options: SelectStateOptions = {},
): CellSelectState => {
  const triggerId = `${id}-trigger`;
  const contentId = `${id}-content`;
  const sdk = useSdkSelectState(triggerId, items, options);
  const { open, selectedItem, renderSemanticNode } = sdk;
  const selectedId = selectedItem?.id ?? null;
  const [scrollY, setScrollY] = useState(0);
  const enabledItems = useMemo(
    () => items.filter((item) => !item.disabled),
    [items]
  );
  const preferredItemId = selectedId && enabledItems.some((item) => item.id === selectedId)
    ? selectedId
    : enabledItems[0]?.id ?? triggerId;
  const [focusedId, setFocusedId] = useState<WidgetId>(
    open ? preferredItemId : triggerId
  );
  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    setFocusedId(open ? preferredItemId : triggerId);
    if (!open) setScrollY(0);
  }

  const dispatch = (command: WidgetCommand) => {
    const effect = selectCommandEffect(command, triggerId, contentId, enabledItems.map((item) => item.id));
    if (!effect) return;
    switch (effect.type) {
      case "scroll": setScrollY(effect.value); break;
      case "open":
        if (!effect.value) setScrollY(0);
        sdk.setOpen(effect.value, command.type === "set-expanded");
        break;
      case "focus":
        if (effect.scrollY !== undefined) setScrollY(effect.scrollY);
        setFocusedId(effect.targetId);
        break;
      case "select": sdk.activate(effect.targetId); break;
    }
  };

  return {
    id,
    triggerId,
    contentId,
    items,
    open,
    focusedId,
    selectedId,
    selectedItem,
    renderSemanticNode,
    scrollY,
    dispatch,
  };
};

export type CellMenuState = Readonly<{
  items: readonly CellListItem[];
  focusedId: WidgetId | null;
  dispatch: (command: WidgetCommand) => void;
}>;

export const useCellMenuState = (
  items: readonly CellListItem[],
  options: Readonly<{
    defaultFocusedId?: WidgetId;
    onAction?: (id: WidgetId) => void;
  }> = {}
): CellMenuState => {
  const base = useCellListState(items, { defaultFocusedId: options.defaultFocusedId });
  const dispatch = useCallback((command: WidgetCommand) => {
    if (command.type === "activate") {
      const effect = menuCommandEffect({ type: "activate-leaf", targetId: command.targetId }, base.items);
      if (effect?.type !== "activate") return;
      base.dispatch({ type: "focus", targetId: effect.focusId });
      options.onAction?.(effect.focusId);
      return;
    }
    base.dispatch(command);
  }, [base, options]);
  return { items: base.items, focusedId: base.focusedId, dispatch };
};

export type CellTreeItem = CellListItem & Readonly<{
  children?: readonly CellTreeItem[];
}>;

export type CellTreeRow = Readonly<{
  item: CellTreeItem;
  level: number;
  parentId: WidgetId | null;
  hasChildren: boolean;
  expanded: boolean;
}>;

export type CellTreeState = Readonly<{
  rows: readonly CellTreeRow[];
  focusedId: WidgetId | null;
  selectedId: WidgetId | null;
  expandedIds: ReadonlySet<WidgetId>;
  dispatch: (command: WidgetCommand) => void;
  renderSemanticNode: CellSemanticRenderer;
}>;

export const useCellTreeState = (
  items: readonly CellTreeItem[],
  options: Readonly<{
    treeId?: WidgetId;
    defaultFocusedId?: WidgetId;
    defaultSelectedId?: WidgetId;
    defaultExpandedIds?: readonly WidgetId[];
    onAction?: (id: WidgetId) => void;
  }> = {}
): CellTreeState => {
  const projection = useMemo(() => createCellTreeProjection(items), [items]);
  const handle = usePrimitive(tree, {
    items: projection.items,
    mode: "none",
    defaultExpanded: options.defaultExpandedIds ? [...options.defaultExpandedIds] : undefined,
    onExpandedChange(next, details) {
      const previous = new Set(handle.api.getExpanded());
      const expanded = new Set(next);
      for (const id of new Set([...previous, ...expanded])) {
        if (previous.has(id) === expanded.has(id)) continue;
        const item = projection.byId.get(id);
        if (!item?.children?.length || item.disabled) {
          details.cancel();
          return;
        }
      }
    },
    onValueChange(_value, details) { details.cancel(); },
    onCheckedChange(_checked, details) { details.cancel(); },
  });
  const { instance, api } = handle;
  const expanded = useSyncExternalStore(instance.subscribe, api.getExpanded, api.getExpanded);
  const expandedIds = useMemo(() => new Set(expanded), [expanded]);
  const rows = useMemo(() => projection.rows(expanded), [expanded, projection]);
  const base = useCellListState(rows.map(({ item }) => item), {
    defaultFocusedId: options.defaultFocusedId,
    defaultSelectedId: options.defaultSelectedId,
    onAction: options.onAction,
  });
  const renderSemanticNode = renderCellTree(handle, options.treeId, rows);
  const dispatch = useCallback((command: WidgetCommand) => {
    if (command.type !== "set-expanded") {
      base.dispatch(command);
      return;
    }
    if (!rows.some(({ item, hasChildren }) => item.id === command.targetId && hasChildren && !item.disabled)) {
      return;
    }
    base.dispatch({ type: "focus", targetId: command.targetId });
    if (command.expanded) api.expand(command.targetId);
    else api.collapse(command.targetId);
  }, [api, base, rows]);
  return {
    rows,
    focusedId: base.focusedId,
    selectedId: base.selectedId,
    expandedIds,
    dispatch,
    renderSemanticNode,
  };
};

export type CellGridCell = CellListItem;
export type CellGridRow = Readonly<{
  id: WidgetId;
  label?: string;
  cells: readonly CellGridCell[];
}>;

export type CellGridState = Readonly<{
  rows: readonly CellGridRow[];
  focusedId: WidgetId | null;
  selectedId: WidgetId | null;
  rowCount: number;
  columnCount: number;
  dispatch: (command: WidgetCommand) => void;
}>;

export const useCellGridState = (
  rows: readonly CellGridRow[],
  options: Readonly<{
    defaultFocusedId?: WidgetId;
    defaultSelectedId?: WidgetId;
    onAction?: (id: WidgetId) => void;
  }> = {}
): CellGridState => {
  const cells = rows.flatMap(({ cells: rowCells }) => rowCells);
  const base = useCellListState(cells, options);
  return {
    rows,
    focusedId: base.focusedId,
    selectedId: base.selectedId,
    rowCount: rows.length,
    columnCount: rows.reduce((count, row) => Math.max(count, row.cells.length), 0),
    dispatch: base.dispatch,
  };
};
