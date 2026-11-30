import { createTreeCollection, visibleTreeRows, type TreeItemData } from "@ui-sdk/core";
import type { CellTreeItem, CellTreeRow } from "./browser-collections.js";
import type { WidgetId, WidgetNode } from "./types.js";

export const createCellTreeProjection = (items: readonly CellTreeItem[]) => {
  const byId = new Map<WidgetId, CellTreeItem>();
  const toSdkItems = (entries: readonly CellTreeItem[]): TreeItemData[] => entries.map((item) => {
    byId.set(item.id, item);
    return {
      value: item.id,
      label: item.label,
      disabled: item.disabled,
      children: item.children?.length ? toSdkItems(item.children) : undefined,
    };
  });
  const sdkItems = toSdkItems(items);

  return {
    items: sdkItems,
    byId,
    rows: (expanded: readonly string[]): readonly CellTreeRow[] => {
      const open = new Set(expanded);
      return visibleTreeRows(sdkItems, expanded).map(({ item, parent, level }) => ({
        item: byId.get(item.value)!,
        level,
        parentId: parent,
        hasChildren: item.children !== undefined,
        expanded: item.children !== undefined && open.has(item.value),
      }));
    },
  };
};

export const treeBranchFocus = (
  items: readonly WidgetNode[],
  current: WidgetNode,
  key: "ArrowRight" | "ArrowLeft",
): WidgetId | null => {
  const tree = createTreeCollection(items.map((item) => ({ key: item.id, parent: item.parentItemId })));
  if (key === "ArrowLeft") return tree.parent(current.id);
  const enabled = new Set(items.filter((item) => !item.disabled).map((item) => item.id));
  return tree.children(current.id).find((id) => enabled.has(id)) ?? null;
};
