import { checkbox, type CheckboxOptions } from "@ui-sdk/core/checkbox";
import { toggle, type ToggleOptions } from "@ui-sdk/core/toggle";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";
import type { WidgetId } from "./types.js";

type SemanticElement = ReactElement<ComponentProps<"div">>;

function TogglePart({ handle, element }: {
  handle: PrimitiveHandle<typeof toggle>;
  element: SemanticElement;
}) {
  return usePart(handle, "root", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

function CheckboxPart({ handle, element }: {
  handle: PrimitiveHandle<typeof checkbox>;
  element: SemanticElement;
}) {
  return usePart(handle, "root", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function useCellToggleState(
  id: WidgetId,
  options: Pick<ToggleOptions, "pressed" | "defaultPressed" | "disabled" | "onPressedChange"> = {},
) {
  const handle = usePrimitive(toggle, options);
  const { instance } = handle;
  const { pressed } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === id
    ? <TogglePart key={id} handle={handle} element={element} />
    : element;
  return {
    pressed,
    renderSemanticNode,
    dispatch(command: WidgetCommand) {
      if (command.type === "activate" && command.targetId === id) handle.api.toggle({ reason: "press" });
    },
  };
}

export function useCellCheckboxState(
  id: WidgetId,
  options: Pick<CheckboxOptions, "checked" | "defaultChecked" | "disabled" | "readOnly" | "onCheckedChange"> = {},
) {
  const handle = usePrimitive(checkbox, options);
  const { instance } = handle;
  const { checked } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === id
    ? <CheckboxPart key={id} handle={handle} element={element} />
    : element;
  return {
    checked,
    renderSemanticNode,
    dispatch(command: WidgetCommand) {
      if (command.type === "activate" && command.targetId === id) handle.api.toggle({ reason: "press" });
    },
  };
}
