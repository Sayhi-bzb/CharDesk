import type { tree } from "@ui-sdk/core/tree";
import { usePart, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, type ComponentProps, type ReactElement } from "react";
import type { CellTreeRow } from "./browser-collections.js";
import type { CellSemanticRenderer } from "./browser.js";

export function CellTreePart({ handle, element, row }: {
  handle: PrimitiveHandle<typeof tree>;
  element: ReactElement<ComponentProps<"div">>;
  row?: CellTreeRow;
}) {
  return usePart(handle, row ? "item" : "root", row ? {
    value: row.item.id,
    label: row.item.label,
    branch: row.hasChildren,
    disabled: row.item.disabled,
  } : {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function renderCellTree(
  handle: PrimitiveHandle<typeof tree>,
  treeId: string | undefined,
  rows: readonly CellTreeRow[],
): CellSemanticRenderer {
  const byId = new Map(rows.map((row) => [row.item.id, row]));
  return (node, element) => {
    if (!treeId) return element;
    if (node.id === treeId && node.role === "tree") {
      return <CellTreePart key={node.id} handle={handle} element={element} />;
    }
    const row = byId.get(node.id);
    return node.role === "treeitem" && row
      ? <CellTreePart key={node.id} handle={handle} element={element} row={row} />
      : element;
  };
}
