import { select as sdkSelect } from "@ui-sdk/core/select";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useMemo, useRef, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import { CellFieldSelectTrigger } from "./browser-field.js";
import type { CellSemanticRenderer } from "./browser.js";
import type { CellSelectItem } from "./browser-collections.js";

type SelectHandle = PrimitiveHandle<typeof sdkSelect>;
type HostElement = ReactElement<ComponentProps<"div">>;
type EventRoute = {
  nodes: Map<string, HTMLElement>;
  forwarding: boolean;
  escape: KeyboardEvent | null;
};

function SelectPart({ id, item, element, sdk, route }: {
  id: string;
  item?: CellSelectItem;
  element: HostElement;
  sdk: SelectHandle;
  route: EventRoute;
}) {
  return usePart(sdk, item ? "item" : "trigger",
    item ? { id: item.id, value: item.id, label: item.label, disabled: item.disabled } : {}, {
      id: element.props.id,
      render: (part: ComponentProps<"div">) => {
        const native = cloneElement(element, {
          ref: (node) => {
            if (node) route.nodes.set(id, node);
            else route.nodes.delete(id);
            if (typeof part.ref === "function") return part.ref(node);
            if (part.ref) part.ref.current = node;
          },
          onClick: (event) => {
            if (route.forwarding) {
              event.stopPropagation();
              part.onClick?.(event);
            } else {
              element.props.onClick?.(event);
            }
          },
          onKeyDown: (event) => {
            if (event.key !== "Escape") return;
            const input = event.nativeEvent;
            route.escape = input;
            queueMicrotask(() => { if (route.escape === input) route.escape = null; });
          },
        });
        return item ? native : <CellFieldSelectTrigger id={element.props.id ?? `cell-semantic-${id}`} element={native} />;
      },
    });
}

export type SelectStateOptions = Readonly<{
  selectedId?: string | null;
  defaultSelectedId?: string;
  open?: boolean;
  defaultOpen?: boolean;
  disabled?: boolean;
  onSelectionChange?: (id: string) => void;
  onOpenChange?: (open: boolean) => void;
}>;

export function useSdkSelectState(triggerId: string, items: readonly CellSelectItem[], options: SelectStateOptions) {
  const route = useRef<EventRoute>({ nodes: new Map(), forwarding: false, escape: null }).current;
  const data = useMemo(() => items.map(({ id, label, disabled }) => ({ value: id, label, disabled })), [items]);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const selectedControlled = Object.hasOwn(options, "selectedId");
  const openControlled = Object.hasOwn(options, "open");
  const sdk = usePrimitive(sdkSelect, {
    items: data,
    disabled: options.disabled,
    ...(selectedControlled ? { value: options.selectedId ?? null } : { defaultValue: options.defaultSelectedId }),
    ...(openControlled ? { open: options.open === true } : { defaultOpen: options.defaultOpen }),
    modal: false,
    onValueChange(value, details) {
      const item = typeof value === "string" ? byId.get(value) : undefined;
      if (!item || item.disabled) details.cancel();
      else options.onSelectionChange?.(item.id);
    },
    onOpenChange(next, details) {
      if (!next && details.reason === "item-press") details.cancel();
      else options.onOpenChange?.(next);
    },
  });
  const readOpen = () => sdk.instance.get().open;
  const readValue = () => {
    const value = sdk.instance.get().value;
    return typeof value === "string" ? value : null;
  };
  const sdkOpen = useSyncExternalStore(sdk.instance.subscribe, readOpen, readOpen);
  const sdkValue = useSyncExternalStore(sdk.instance.subscribe, readValue, readValue);
  const value = selectedControlled ? options.selectedId : sdkValue;
  const selectedItem = value == null ? null : byId.get(value) ?? null;
  const open = openControlled ? options.open === true : sdkOpen;
  const forwardPress = (id: string) => {
    const node = route.nodes.get(id);
    if (!node) return false;
    route.forwarding = true;
    try { node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }
    finally { route.forwarding = false; }
    return true;
  };

  const renderSemanticNode: CellSemanticRenderer = (node, element) => {
    const item = byId.get(node.id);
    return item || node.id === triggerId
      ? <SelectPart key={node.id} id={node.id} item={item} sdk={sdk} element={element} route={route} />
      : element;
  };

  return {
    open,
    selectedItem,
    renderSemanticNode,
    activate(id: string) {
      if (!forwardPress(id)) sdk.api.setValue(id);
    },
    setOpen(next: boolean, trigger: boolean) {
      if (next === open || (trigger && forwardPress(triggerId))) return;
      const event = route.escape;
      sdk.api.setOpen(next, event ? { reason: "escape-key", event } : undefined);
    },
  };
}
