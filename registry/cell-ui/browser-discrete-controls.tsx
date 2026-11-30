import { Button as SdkButton } from "@ui-sdk/react/button";
import { checkbox, type CheckboxOptions } from "@ui-sdk/core/checkbox";
import { toggle, type ToggleOptions } from "@ui-sdk/core/toggle";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useRef, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";
import type { WidgetId } from "./types.js";

type SemanticElement = ReactElement<ComponentProps<"div">>;

export function useCellButtonAction(
  id: WidgetId,
  options: Readonly<{ disabled?: boolean; onActivate: () => unknown }>,
) {
  const target = useRef<HTMLDivElement | null>(null);
  const activation = useRef<Event | null>(null);
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === id
    ? <SdkButton
      key={id}
      id={element.props.id}
      disabled={options.disabled ?? node.disabled}
      tabIndex={element.props.tabIndex}
      aria-label={element.props["aria-label"]}
      onClick={options.onActivate}
      render={({ ref, onClick, "aria-busy": busy, "aria-disabled": disabled }) => cloneElement(element, {
        "aria-busy": busy,
        "aria-disabled": element.props["aria-disabled"] ?? disabled,
        ref: (next: HTMLDivElement | null) => {
          target.current = next;
          if (typeof ref === "function") return ref(next);
          if (ref) ref.current = next;
        },
        onClick: (event) => {
          if (event.nativeEvent !== activation.current) {
            element.props.onClick?.(event);
            return;
          }
          event.stopPropagation();
          onClick?.(event);
        },
      })}
    />
    : element;
  return {
    renderSemanticNode,
    dispatch(command: WidgetCommand) {
      const element = target.current;
      if (command.type !== "activate" || command.targetId !== id || !element || activation.current) return;
      const view = element.ownerDocument.defaultView;
      if (!view) return;
      const event = new view.MouseEvent("click", { bubbles: true, cancelable: true });
      activation.current = event;
      try {
        element.dispatchEvent(event);
      } finally {
        activation.current = null;
      }
    },
  };
}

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
