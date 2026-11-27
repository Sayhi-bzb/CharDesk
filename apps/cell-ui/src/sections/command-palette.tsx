import type { WidgetCommand } from "@chardesk/cell-ui";
import type { CellSemanticRenderer } from "@chardesk/cell-ui/browser";
import { command, type CommandData, type CommandDataItem } from "@ui-sdk/core/command";
import { createDialogController, dialog } from "@ui-sdk/core/dialog";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

export const paletteId = "command-palette";
export const paletteListId = "commands";
export const paletteTriggerId = "show-palette";

const commands: CommandDataItem[] = [
  { value: "open-file", label: "Open file" },
  { value: "new-file", label: "New file" },
  { value: "save-file", label: "Save file" },
];
const initialCommand = "open-file";

type CommandHandle = PrimitiveHandle<typeof command>;
type SemanticElement = Parameters<CellSemanticRenderer>[1];

function CommandResults({ element, items, report }: {
  element: SemanticElement;
  items: CommandData;
  report: (items: readonly CommandDataItem[]) => void;
}) {
  useLayoutEffect(() => {
    report(items.filter((entry): entry is CommandDataItem => typeof entry === "object" && "value" in entry));
  }, [items, report]);
  return element;
}

function CommandList({ sdk, element, report }: {
  sdk: CommandHandle;
  element: SemanticElement;
  report: (items: readonly CommandDataItem[]) => void;
}) {
  return usePart(sdk, "list", {}, {
    id: element.props.id,
    role: element.props.role,
    render: ({ ref }, state) => (
      <CommandResults element={cloneElement(element, { ref })} items={state.items} report={report} />
    ),
  });
}

function CommandRoot({ sdk, element, empty }: {
  sdk: CommandHandle;
  element: SemanticElement;
  empty: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = root.current;
    const view = panel?.ownerDocument.defaultView;
    if (!empty || !panel || !view) return;
    const frame = view.requestAnimationFrame(() => {
      const active = panel.ownerDocument.activeElement;
      if (active?.contains(panel) || panel.contains(active)) panel.focus({ preventScroll: true });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [empty]);
  return usePart(sdk, "root", {}, {
    id: element.props.id,
    role: element.props.role,
    ref: root,
    render: ({ ref }) => cloneElement(element, { ref, tabIndex: empty ? -1 : element.props.tabIndex }),
  });
}

function CommandItem({ sdk, item, element }: {
  sdk: CommandHandle;
  item: CommandDataItem;
  element: SemanticElement;
}) {
  return usePart(sdk, "item", { value: item.value, label: item.label }, {
    id: element.props.id,
    role: element.props.role,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export function useGalleryCommandPalette() {
  const [controller] = useState(() => createDialogController());
  const [items, setItems] = useState<readonly CommandDataItem[]>(commands);
  const sdk = usePrimitive(command, {
    items: commands,
    defaultValue: initialCommand,
    onAction(value) {
      if (!controller.isOpen()) return;
      sdk.api.setValue(value, { reason: "item-press" });
      controller.close();
    },
  });
  const reportItems = useCallback((next: readonly CommandDataItem[]) => {
    setItems((current) => current.length === next.length
      && current.every((item, index) => item.value === next[index]?.value) ? current : next);
  }, []);
  const dialogState = usePrimitive(dialog, {
    controller,
    modal: false,
    onOpenChange(next) {
      if (next) return;
      const lastActive = sdk.api.getValue() ?? initialCommand;
      sdk.api.setQuery("");
      sdk.api.setValue(lastActive);
      reportItems(commands);
    },
  });
  const readOpen = () => dialogState.instance.get().open;
  const open = useSyncExternalStore(dialogState.instance.subscribe, readOpen, readOpen);
  const readActive = () => sdk.api.getValue();
  const activeId = useSyncExternalStore(sdk.instance.subscribe, readActive, readActive);

  const dispatch = (input: WidgetCommand) => {
    if (input.type === "dismiss" && input.targetId === paletteId) {
      controller.close();
    } else if (input.type === "focus" && items.some(({ value }) => value === input.targetId)) {
      sdk.api.setValue(input.targetId, { reason: "list-navigation" });
    } else if (input.type === "activate" && items.some(({ value }) => value === input.targetId)) {
      sdk.api.run(input.targetId);
    }
  };

  const renderSemanticNode: CellSemanticRenderer = (node, element) => {
    if (node.id === paletteId) return <CommandRoot key={node.id} sdk={sdk} element={element} empty={items.length === 0} />;
    if (node.id === paletteListId) return <CommandList key={node.id} sdk={sdk} element={element} report={reportItems} />;
    const item = items.find(({ value }) => value === node.id);
    if (item) return <CommandItem key={node.id} sdk={sdk} item={item} element={element} />;
    return element;
  };

  return {
    open,
    show: () => controller.setOpen(true),
    activeId,
    items,
    dispatch,
    renderSemanticNode,
  };
}
