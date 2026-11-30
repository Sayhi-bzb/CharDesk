import { radioGroup } from "@ui-sdk/core/radio";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, createElement, useState, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";

export type CellRadioItem = Readonly<{ id: string; value: string; label: string; disabled?: boolean }>;
export type CellRadioOptions = Readonly<{
  groupId?: string;
  value?: string | null;
  defaultValue?: string;
  disabled?: boolean;
  onValueChange?: (value: string) => void;
}>;

type RadioPartProps = {
  handle: PrimitiveHandle<typeof radioGroup>;
  element: ReactElement<ComponentProps<"div">>;
};

function RadioGroupPart({ handle, element }: RadioPartProps) {
  return usePart(handle, "group", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

function RadioItemPart({ handle, element, item }: RadioPartProps & { item: CellRadioItem }) {
  return usePart(handle, "root", { value: item.value, disabled: item.disabled }, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function useCellRadioState(items: readonly CellRadioItem[], options: CellRadioOptions = {}) {
  const { groupId, value: controlledValue, defaultValue, disabled, onValueChange } = options;
  const handle = usePrimitive(radioGroup, {
    value: controlledValue,
    defaultValue,
    disabled,
    onValueChange(next) {
      if (next !== null) onValueChange?.(next);
    },
  });
  const { instance } = handle;
  const { value } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const enabled = items.filter((item) => !disabled && !item.disabled);

  const dispatch = (command: WidgetCommand) => {
    if (command.type !== "focus" && command.type !== "activate" && command.type !== "select-radio") return;
    const item = enabled.find((candidate) => candidate.id === command.targetId);
    if (!item) return;
    setFocusedId(item.id);
    if (command.type !== "focus") {
      handle.api.setValue(item.value, {
        reason: command.type === "select-radio" ? "list-navigation" : "item-press",
      });
    }
  };

  const renderSemanticNode: CellSemanticRenderer = (node, element) => {
    if (groupId === undefined) return element;
    if (node.id === groupId) return createElement(RadioGroupPart, { key: node.id, handle, element });
    const item = items.find((candidate) => candidate.id === node.id);
    return item ? createElement(RadioItemPart, { key: node.id, handle, element, item }) : element;
  };

  return {
    items, value, dispatch, renderSemanticNode,
    focusedId: enabled.find((item) => item.id === focusedId)?.id
      ?? enabled.find((item) => item.value === value)?.id ?? enabled[0]?.id ?? null,
  };
}
