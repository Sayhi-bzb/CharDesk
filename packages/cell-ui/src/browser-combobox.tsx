import { combobox as sdkCombobox } from "@ui-sdk/core/combobox";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import { cloneElement, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { outsideComboboxDismissCommands } from "./browser-focus.js";
import { CellOwnedNativeTextarea, type CellNativeTextareaRenderer } from "./browser-input.js";
import type { WidgetCommand } from "./interaction.js";
import { CellTextEditor, normalizeCellTextValue, type CellTextSnapshot } from "./text.js";
import type { CellListItem } from "./browser-collections.js";
import type { WidgetId } from "./types.js";

export type CellComboboxItem = CellListItem;

export type CellComboboxState = Readonly<{
  id: WidgetId;
  inputId: WidgetId;
  contentId: WidgetId;
  items: readonly CellComboboxItem[];
  filteredItems: readonly CellComboboxItem[];
  inputSnapshot: CellTextSnapshot;
  open: boolean;
  focusedId: WidgetId | null;
  activeId: WidgetId | null;
  selectedId: WidgetId | null;
  selectedItem: CellComboboxItem | null;
  query: string;
  scrollY: number;
  renderNativeTextarea: CellNativeTextareaRenderer;
  dispatch: (command: WidgetCommand) => void;
}>;

function ComboboxRootPart({ sdk, element }: {
  sdk: PrimitiveHandle<typeof sdkCombobox>;
  element: Parameters<CellNativeTextareaRenderer>[1];
}) {
  return usePart(sdk, "root", {}, {
    id: element.props.id,
    ref: element.props.ref,
    render: ({ ref }) => cloneElement(element, { ref }),
  }, "textarea");
}

export const filterCellComboboxItems = (
  items: readonly CellComboboxItem[],
  query: string,
): readonly CellComboboxItem[] => {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? items.filter(({ label }) => label.toLocaleLowerCase().includes(needle)) : items;
};

export const useCellComboboxState = (
  id: WidgetId,
  items: readonly CellComboboxItem[],
  options: Readonly<{
    selectedId?: WidgetId | null;
    defaultSelectedId?: WidgetId;
    query?: string;
    defaultQuery?: string;
    open?: boolean;
    defaultOpen?: boolean;
    disabled?: boolean;
    onSelectionChange?: (id: WidgetId) => void;
    onQueryChange?: (query: string) => void;
    onOpenChange?: (open: boolean) => void;
  }> = {},
): CellComboboxState => {
  const inputId = `${id}-input`;
  const contentId = `${id}-content`;
  const selectedControlled = Object.prototype.hasOwnProperty.call(options, "selectedId");
  const queryControlled = Object.prototype.hasOwnProperty.call(options, "query");
  const openControlled = Object.prototype.hasOwnProperty.call(options, "open");
  const liveEditor = useRef<CellTextEditor | null>(null);
  const confirmingControlledClose = useRef(false);
  const requestingOutsideDismiss = useRef(false);
  const acceptsAgentChange = () => liveEditor.current !== null
    && liveEditor.current.snapshot().composition === null && !options.disabled;
  const sdkItems = useMemo(() => items.map(({ id, label, disabled }) => ({ value: id, label, disabled })), [items]);
  const sdk = usePrimitive(sdkCombobox, {
    items: sdkItems,
    disabled: options.disabled,
    ...(selectedControlled ? { value: options.selectedId ?? null } : { defaultValue: options.defaultSelectedId }),
    ...(openControlled ? { open: options.open === true } : { defaultOpen: options.defaultOpen }),
    ...(queryControlled ? { query: options.query ?? "" } : { defaultQuery: options.defaultQuery }),
    onOpenChange(next, details): void {
      const agent = details.source === "agent";
      if (!agent && !requestingOutsideDismiss.current) {
        options.onOpenChange?.(next);
        return;
      }
      if (agent && !acceptsAgentChange()) {
        details.cancel();
        return;
      }
      if (openControlled) {
        confirmingControlledClose.current = !next;
        try {
          flushSync(() => options.onOpenChange?.(next));
        } finally {
          confirmingControlledClose.current = false;
        }
        if (sdk.instance.get().open !== next) {
          details.cancel();
          return;
        }
      }
      if (!agent) return;
      setDrafting(false);
      sdk.api.setQuery("");
      if (!openControlled) options.onOpenChange?.(next);
    },
    onQueryChange(next, details): void {
      if (confirmingControlledClose.current && details.source === "programmatic" && details.reason === "imperative"
        && next === (items.find(({ id }) => id === sdk.api.getValue())?.label ?? "")) {
        details.cancel();
        return;
      }
      if (details.source === "agent" && (!acceptsAgentChange()
        || normalizeCellTextValue(next, false) !== next
        || (next !== "" && !sdk.instance.get().open))) {
        details.cancel();
        return;
      }
      options.onQueryChange?.(next);
    },
    onValueChange(value, details): void {
      const item = items.find(({ id }) => id === value);
      if (!item || item.disabled || (details.source === "agent" && !acceptsAgentChange())) {
        details.cancel();
        return;
      }
      if (details.source !== "agent") {
        options.onSelectionChange?.(item.id);
        return;
      }
      if (selectedControlled) {
        flushSync(() => options.onSelectionChange?.(item.id));
        if (sdk.api.getValue() !== item.id) {
          details.cancel();
          return;
        }
      } else {
        options.onSelectionChange?.(item.id);
      }
      sdk.api.setOpen(false);
    },
  });
  const readOpen = () => sdk.instance.get().open;
  const readValue = () => {
    const value = sdk.instance.get().value;
    return typeof value === "string" ? value : null;
  };
  const sdkOpen = useSyncExternalStore(sdk.instance.subscribe, readOpen, readOpen);
  const sdkValue = useSyncExternalStore(sdk.instance.subscribe, readValue, readValue);
  const readQuery = () => sdk.instance.get().query;
  const sdkQuery = useSyncExternalStore(sdk.instance.subscribe, readQuery, readQuery);
  const selectedCandidate = selectedControlled ? options.selectedId : sdkValue;
  const selectedItem = items.find(({ id }) => id === selectedCandidate) ?? null;
  const selectedId = selectedItem?.id ?? null;
  const query = queryControlled ? options.query ?? "" : sdkQuery;
  const open = openControlled ? options.open === true : sdkOpen;
  const [drafting, setDrafting] = useState(!!options.defaultOpen && !!options.defaultQuery);
  const filterQuery = drafting || query.length > 0 ? query : "";
  const filteredItems = useMemo(() => filterCellComboboxItems(items, filterQuery), [filterQuery, items]);
  const enabled = filteredItems.filter(({ disabled }) => !disabled);
  const preferredId = enabled.some(({ id }) => id === selectedId) ? selectedId : enabled[0]?.id ?? null;
  const [editor] = useState(() => {
    const instance = new CellTextEditor({ value: open ? query : selectedItem?.label ?? "" });
    if (!open && selectedItem?.label) instance.dispatch({ type: "select-all" });
    return instance;
  });
  useLayoutEffect(() => {
    liveEditor.current = editor;
    return () => { liveEditor.current = null; };
  }, [editor]);
  const [inputSnapshot, setInputSnapshot] = useState(() => editor.snapshot());
  const [focusedId, setFocusedId] = useState<WidgetId | null>(inputId);
  const [activeId, setActiveId] = useState<WidgetId | null>(open ? preferredId : null);
  const [scrollY, setScrollY] = useState(0);

  const replaceInput = (value: string, selectAll = false) => {
    let next = editor.dispatch({ type: "replace-document", value });
    if (selectAll) next = editor.dispatch({ type: "select-all" });
    setInputSnapshot(next);
  };
  const updateQuery = (next: string) => {
    if (next !== query) sdk.api.setQuery(next);
  };
  const updateOpen = (next: boolean) => {
    if (next !== open && !sdk.api.setOpen(next)) return;
    setScrollY(0);
    if (next) {
      setDrafting(false);
      updateQuery("");
      replaceInput(selectedItem?.label ?? "", true);
      setActiveId(preferredId);
    } else {
      setDrafting(false);
      updateQuery("");
      replaceInput(selectedItem?.label ?? "", true);
      setActiveId(null);
    }
  };

  const synchronizationKey = JSON.stringify({
    open,
    drafting,
    query,
    selected: selectedItem ? [selectedItem.id, selectedItem.label] : null,
    enabled: enabled.map(({ id, label }) => [id, label]),
  });
  const [previousSynchronizationKey, setPreviousSynchronizationKey] = useState(synchronizationKey);
  if (previousSynchronizationKey !== synchronizationKey) {
    setPreviousSynchronizationKey(synchronizationKey);
    const desired = open && (drafting || query.length > 0) ? query : selectedItem?.label ?? "";
    if (!inputSnapshot.composition && inputSnapshot.value !== desired) {
      replaceInput(desired, !open && !!desired);
    }
    if (!open) {
      if (activeId !== null) setActiveId(null);
      if (scrollY !== 0) setScrollY(0);
    } else if (!enabled.some(({ id }) => id === activeId)) setActiveId(preferredId);
  }

  const dispatch = (command: WidgetCommand) => {
    if (command.type === "text" && command.targetId === inputId) {
      const before = editor.snapshot();
      const next = editor.dispatch(command.command);
      setInputSnapshot(next);
      if (next.value !== before.value) {
        setDrafting(true);
        updateQuery(next.value);
        if (!open) sdk.api.setOpen(true, { reason: "input-change" });
      }
      return;
    }
    if (command.type === "focus") {
      setFocusedId(command.targetId);
      if (open && command.targetId !== inputId) updateOpen(false);
      return;
    }
    if (command.type === "set-expanded" && command.targetId === inputId) {
      updateOpen(command.expanded);
      setFocusedId(inputId);
      return;
    }
    if (command.type === "set-active" && enabled.some(({ id }) => id === command.targetId)) {
      setActiveId(command.targetId);
      return;
    }
    if (command.type === "activate" && command.targetId === inputId) {
      updateOpen(true);
      return;
    }
    if (command.type === "activate" && enabled.some(({ id }) => id === command.targetId)) {
      if (options.disabled) return;
      if (command.targetId !== selectedId && !sdk.api.setValue(command.targetId)) return;
      const item = items.find(({ id }) => id === command.targetId)!;
      setDrafting(false);
      updateQuery("");
      replaceInput(item.label);
      setActiveId(command.targetId);
      return;
    }
    if (command.type === "dismiss" && command.targetId === contentId) {
      requestingOutsideDismiss.current = openControlled && open && outsideComboboxDismissCommands.has(command);
      try {
        updateOpen(false);
      } finally {
        requestingOutsideDismiss.current = false;
      }
      setFocusedId(inputId);
      return;
    }
    if (command.type === "scroll" && command.targetId === contentId) setScrollY(command.scrollY);
  };

  const renderNativeTextarea: CellNativeTextareaRenderer = (node, element) => node.id === inputId
    ? <CellOwnedNativeTextarea element={element} render={(native) => <ComboboxRootPart sdk={sdk} element={native} />} />
    : element;

  return { id, inputId, contentId, items, filteredItems, inputSnapshot, open, focusedId, activeId, renderNativeTextarea,
    selectedId, selectedItem, query, scrollY, dispatch };
};
