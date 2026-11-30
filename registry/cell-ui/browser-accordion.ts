import { accordion, type AccordionOptions } from "@ui-sdk/core/accordion";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, createElement, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";

export type CellAccordionItem = Readonly<{ id: string; triggerId: string; disabled?: boolean }>;

type AccordionPartProps = {
  handle: PrimitiveHandle<typeof accordion>;
  element: ReactElement<ComponentProps<"div">>;
};

function AccordionPart({ handle, element, item }: AccordionPartProps & { item: CellAccordionItem }) {
  return usePart(handle, "item", { value: item.id, disabled: item.disabled }, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function useCellAccordionState(
  items: readonly CellAccordionItem[],
  options: Pick<AccordionOptions, "defaultValue" | "value" | "multiple" | "collapsible" | "disabled" | "onValueChange"> = {},
) {
  const handle = usePrimitive(accordion, {
    multiple: true,
    ...options,
    onValueChange(value, details) {
      if (options.disabled || value.some((id) => !items.some((item) => item.id === id))) {
        details.cancel();
        return;
      }
      const current = handle.api.getValue();
      if (items.some(({ id, disabled }) => disabled && current.includes(id) !== value.includes(id))) {
        details.cancel();
        return;
      }
      options.onValueChange?.(value, details);
    },
  });
  const { instance } = handle;
  const { value } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const renderSemanticNode: CellSemanticRenderer = (node, element) => {
    const item = items.find(({ triggerId }) => triggerId === node.id);
    return item ? createElement(AccordionPart, { key: node.id, handle, element, item }) : element;
  };

  return {
    value,
    renderSemanticNode,
    dispatch(command: WidgetCommand) {
      if (command.type !== "set-expanded" || options.disabled) return;
      const item = items.find(({ id, disabled }) => id === command.targetId && !disabled);
      if (!item) return;
      if (command.expanded) handle.api.open(item.id, { reason: "trigger-press" });
      else handle.api.close(item.id, { reason: "trigger-press" });
    },
  };
}
