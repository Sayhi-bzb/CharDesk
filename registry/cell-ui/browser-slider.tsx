import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetCommand } from "./interaction.js";
import { cellSliderBehavior, type CellSliderOptions } from "./slider-behavior.js";
import type { CellSliderValue } from "./slider.js";
import type { WidgetId } from "./types.js";

function SliderPart({ handle, element }: {
  handle: PrimitiveHandle<typeof cellSliderBehavior>;
  element: ReactElement<ComponentProps<"div">>;
}) {
  return usePart(handle, "root", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

type CellSliderBinding<Value extends CellSliderValue> = Readonly<{
  value: Value;
  renderSemanticNode: CellSemanticRenderer;
  dispatch: (command: WidgetCommand) => boolean;
}>;

export function useCellSliderState(
  id: WidgetId,
  options: CellSliderOptions<number>,
): CellSliderBinding<number>;
export function useCellSliderState(
  id: WidgetId,
  options: CellSliderOptions<readonly [number, number]>,
  thumbIds: readonly [WidgetId, WidgetId],
): CellSliderBinding<readonly [number, number]>;
export function useCellSliderState(
  id: WidgetId,
  options: CellSliderOptions,
  thumbIds?: readonly [WidgetId, WidgetId],
): CellSliderBinding<CellSliderValue> {
  const handle = usePrimitive(cellSliderBehavior, options);
  const { instance } = handle;
  const { value } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === id
    ? <SliderPart key={id} handle={handle} element={element} />
    : element;
  return {
    value,
    renderSemanticNode,
    dispatch(command: WidgetCommand) {
      const thumb = command.targetId === (thumbIds?.[0] ?? id) ? 0
        : command.targetId === thumbIds?.[1] ? 1 : null;
      return thumb !== null && handle.api.dispatch(command, thumb);
    },
  };
}
