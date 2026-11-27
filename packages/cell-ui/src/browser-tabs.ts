import { tabs } from "@ui-sdk/core/tabs";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, createElement, useState, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellListItem } from "./browser-collections.js";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";
import type { WidgetId } from "./types.js";

export type CellTabItem = CellListItem & Readonly<{ panelId: WidgetId }>;

export type CellTabsState = Readonly<{
  items: readonly CellTabItem[];
  focusedId: WidgetId | null;
  selectedId: WidgetId | null;
  dispatch: (command: WidgetCommand) => void;
}>;

type TabsPartProps = {
  handle: PrimitiveHandle<typeof tabs>;
  element: ReactElement<ComponentProps<"div">>;
};

function TabsListPart({ handle, element }: TabsPartProps) {
  return usePart(handle, "list", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

function TabPart({ handle, element, item }: TabsPartProps & { item: CellTabItem }) {
  return usePart(handle, "tab", { value: item.id, disabled: item.disabled }, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

function TabPanelPart({ handle, element, item }: TabsPartProps & { item: CellTabItem }) {
  return usePart(handle, "panel", { value: item.id, keepMounted: true }, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function useCellTabsState(
  items: readonly CellTabItem[],
  options: Readonly<{
    listId?: WidgetId;
    defaultSelectedId?: WidgetId;
    onSelectionChange?: (id: WidgetId) => void;
  }> = {},
): CellTabsState & Readonly<{ renderSemanticNode: CellSemanticRenderer }> {
  const { listId, defaultSelectedId, onSelectionChange } = options;
  const handle = usePrimitive(tabs, {
    defaultValue: defaultSelectedId,
    onValueChange(value) {
      if (value !== null) onSelectionChange?.(value);
    },
  });
  const { instance } = handle;
  const { value: selectedId } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const [focusedId, setFocusedId] = useState<WidgetId | null>(defaultSelectedId ?? null);
  const dispatch = (command: WidgetCommand) => {
    if (command.type !== "focus" && command.type !== "activate") return;
    const item = items.find(({ id, disabled }) => id === command.targetId && !disabled);
    setFocusedId(item?.id ?? null);
    if (command.type !== "activate" || !item) return;
    if (handle.api.getValue() === item.id) onSelectionChange?.(item.id);
    else handle.api.setValue(item.id, { reason: "item-press" });
  };

  const renderSemanticNode: CellSemanticRenderer = (node, element) => {
    if (listId === undefined) return element;
    if (node.id === listId) return createElement(TabsListPart, { key: node.id, handle, element });
    const tab = items.find(({ id }) => id === node.id);
    if (tab) return createElement(TabPart, { key: node.id, handle, element, item: tab });
    const panel = items.find(({ panelId }) => panelId === node.id);
    return panel ? createElement(TabPanelPart, { key: node.id, handle, element, item: panel }) : element;
  };

  return { items, focusedId, selectedId, dispatch, renderSemanticNode };
}
