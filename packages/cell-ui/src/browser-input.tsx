/* eslint-disable react-refresh/only-export-components */
import { input, textarea } from "@ui-sdk/core/input";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type ComponentPropsWithRef,
  type ReactElement,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { CharDeskCellMetrics } from "@chardesk/rendering";
import type { WidgetCommand } from "./interaction.js";
import type { CellCommandOptions } from "./interaction-controller.js";
import { keyInputFromKeyboardEvent } from "@chardesk/keyboard/browser";
import { isCellKeyPress, textCommandForKeyInput } from "./keyboard.js";
import {
  CellTextEditor,
  getCellTextPresentation,
  normalizeCellTextValue,
  type CellTextCommand,
  type CellTextEditorOptions,
  type CellTextSnapshot,
} from "./text.js";
import type { FrameSnapshot, SemanticNode, WidgetId, WidgetNode } from "./types.js";
import { commandForComboboxKey } from "./combobox.js";
import { ariaDescribedBy } from "./browser-aria.js";
import { CellDefaultField, CellFieldControl } from "./browser-field.js";
import type { CellSurfaceGeometryTransform } from "./browser-surface-geometry.js";

export type CellTextState = Readonly<{
  snapshot: CellTextSnapshot;
  dispatch: (command: WidgetCommand) => void;
}>;

export const useCellTextState = (
  targetId: WidgetId,
  options: CellTextEditorOptions & Readonly<{
    onChange?: (value: string, snapshot: CellTextSnapshot) => void;
  }> = {}
): CellTextState => {
  const [editor] = useState(() => new CellTextEditor(options));
  const [snapshot, setSnapshot] = useState(() => editor.snapshot());
  const onChange = options.onChange;
  const dispatch = useCallback((command: WidgetCommand) => {
    if (command.type !== "text" || command.targetId !== targetId) return;
    const before = editor.snapshot();
    const next = editor.dispatch(command.command);
    setSnapshot(next);
    if (next.value !== before.value) onChange?.(next.value, next);
  }, [editor, onChange, targetId]);
  return { snapshot, dispatch };
};

const commandForBeforeInput = (event: InputEvent): CellTextCommand | null => {
  if (event.inputType === "insertText" && event.data !== null) {
    return { type: "insert", text: event.data };
  }
  if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") {
    return { type: "insert", text: "\n" };
  }
  if (event.inputType === "deleteContentBackward") return { type: "delete", direction: "backward" };
  if (event.inputType === "deleteContentForward") return { type: "delete", direction: "forward" };
  if (event.inputType === "historyUndo") return { type: "undo" };
  if (event.inputType === "historyRedo") return { type: "redo" };
  return null;
};

const diffCommand = (before: string, after: string): CellTextCommand | null => {
  if (before === after) return null;
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from += 1;
  let beforeTo = before.length;
  let afterTo = after.length;
  while (beforeTo > from && afterTo > from && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo -= 1;
    afterTo -= 1;
  }
  return { type: "replace-range", from, to: beforeTo, text: after.slice(from, afterTo) };
};

const changesDocument = (command: CellTextCommand) =>
  command.type === "insert"
  || command.type === "replace-range"
  || command.type === "delete"
  || command.type === "composition-start"
  || command.type === "composition-update"
  || command.type === "composition-commit"
  || command.type === "composition-cancel"
  || command.type === "undo"
  || command.type === "redo"
  || command.type === "replace-document";

const baseTextareaStyle: CSSProperties = {
  position: "absolute",
  zIndex: 1,
  padding: 0,
  margin: 0,
  border: 0,
  outline: 0,
  resize: "none",
  overflow: "hidden",
  color: "transparent",
  background: "transparent",
  caretColor: "transparent",
  cursor: "default",
  pointerEvents: "auto",
  opacity: 0.02,
  whiteSpace: "pre",
};

type NativeTextarea = ReactElement<ComponentPropsWithRef<"textarea">>;
type NativeTextareaWrapperProps = Readonly<{
  element: NativeTextarea;
  render: (element: NativeTextarea) => ReactElement | null;
}>;

export function CellOwnedNativeTextarea({ element, render }: NativeTextareaWrapperProps) {
  return render(element);
}

export type CellNativeTextareaRenderer = (node: SemanticNode, textarea: NativeTextarea) => ReactElement | null;

type ManagedCellTextareaProps = Readonly<{
  node: WidgetNode;
  frame: FrameSnapshot;
  metrics: CharDeskCellMetrics;
  guardCells?: number;
  geometry?: CellSurfaceGeometryTransform | null;
  renderNativeTextarea?: CellNativeTextareaRenderer;
  dispatch: (command: WidgetCommand, options?: CellCommandOptions) => void;
  focusTarget: (id: WidgetId) => void;
}>;

function CellEditorSdkPart({ element, elementRef, multiline, value, disabled, readOnly, write, decorate }: {
  element: ReactElement<ComponentPropsWithRef<"textarea">>;
  elementRef: RefObject<HTMLTextAreaElement | null>;
  multiline: boolean;
  value: string;
  disabled?: boolean;
  readOnly?: boolean;
  write: (value: string) => boolean;
  decorate: (element: ReactElement<ComponentPropsWithRef<"textarea">>) => ReactElement | null;
}) {
  const sdk = usePrimitive(multiline ? textarea : input, {
    value,
    onValueChange(next, details) {
      if (details.source === "agent" ? !write(next) : details.reason !== "input-change") details.cancel();
    },
  });
  return usePart(sdk, "root", { disabled, readOnly }, {
    ref: elementRef,
    render: ({ ref }) => decorate(cloneElement(element, { ref })) ?? <></>,
  }, "textarea");
}

const ManagedCellTextarea = ({
  node,
  frame,
  metrics,
  guardCells = 0,
  geometry,
  renderNativeTextarea,
  dispatch,
  focusTarget,
}: ManagedCellTextareaProps) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const finalized = useRef<string | null>(null);
  const snapshot = node.textEditor!;
  const layout = frame.textLayouts.get(node.id)!;
  const inputBounds = frame.scene.entries.get(node.id)!.contentClip;
  const multiline = node.kind === "text-area";
  const shown = getCellTextPresentation(snapshot);
  const selectionAnchor = snapshot.selection.anchor;
  const selectionHead = snapshot.selection.head;
  const value = snapshot.value;
  const committedValue = useRef(value);
  const caretCell = {
    x: Math.max(inputBounds.x, Math.min(layout.caret.x, inputBounds.x + inputBounds.width - 1)),
    y: Math.max(inputBounds.y, Math.min(layout.caret.y, inputBounds.y + inputBounds.height - 1)),
  };
  const caretRect = geometry?.sceneToSurfaceRect({ ...caretCell, width: 1, height: 1 });

  useLayoutEffect(() => {
    committedValue.current = value;
    const textarea = ref.current;
    if (!textarea || composing.current) return;
    if (textarea.value !== value) textarea.value = value;
    textarea.setSelectionRange(Math.min(selectionAnchor, selectionHead), Math.max(selectionAnchor, selectionHead),
      selectionAnchor > selectionHead ? "backward" : "forward");
  }, [value, selectionAnchor, selectionHead]);

  const send = (command: CellTextCommand, options?: CellCommandOptions) => {
    if (node.disabled || (node.readOnly && changesDocument(command))) return;
    dispatch({ type: "text", targetId: node.id, command }, options);
  };

  const write = (next: string) => {
    if (node.disabled || node.readOnly || composing.current || snapshot.composition !== null) return false;
    if (typeof next !== "string" || normalizeCellTextValue(next, multiline) !== next) return false;
    if (next === value) return true;
    flushSync(() => send(
      { type: "replace-range", from: 0, to: value.length, text: next },
      { preserveFocus: true },
    ));
    return committedValue.current === next && ref.current?.value === next;
  };

  const onBeforeInput = (event: FormEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as InputEvent;
    if (native.isComposing || composing.current) return;
    const command = commandForBeforeInput(native);
    if (!command) return;
    event.preventDefault();
    send(command);
  };

  const onInput = (event: FormEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as InputEvent;
    if (native.isComposing || composing.current) return;
    if (finalized.current !== null) {
      const compositionText = finalized.current;
      finalized.current = null;
      if (native.data === compositionText && event.currentTarget.value === snapshot.value) return;
    }
    const command = diffCommand(snapshot.value, event.currentTarget.value);
    if (command) send(command);
  };

  const syncSelection = useCallback((textarea: HTMLTextAreaElement) => {
    if (composing.current || node.disabled) return;
    const { selectionStart, selectionEnd, selectionDirection } = textarea;
    const anchor = selectionDirection === "backward" ? selectionEnd : selectionStart;
    const head = selectionDirection === "backward" ? selectionStart : selectionEnd;
    if (anchor !== snapshot.selection.anchor || head !== snapshot.selection.head) {
      dispatch({ type: "text", targetId: node.id, command: { type: "set-selection", anchor, head } });
    }
  }, [dispatch, node.disabled, node.id, snapshot.selection.anchor, snapshot.selection.head]);

  useEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    const onSelectionChange = () => {
      if (textarea.ownerDocument.activeElement === textarea) syncSelection(textarea);
    };
    textarea.ownerDocument.addEventListener("selectionchange", onSelectionChange);
    return () => textarea.ownerDocument.removeEventListener("selectionchange", onSelectionChange);
  }, [syncSelection]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || composing.current) return;
    const input = keyInputFromKeyboardEvent(event.nativeEvent);
    if (node.kind === "combobox-input") {
      const command = commandForComboboxKey(frame.tree, node, input);
      if (command) {
        event.preventDefault();
        dispatch(command);
        return;
      }
    }
    if (!multiline && isCellKeyPress(input, "Enter")) {
      event.preventDefault();
      dispatch({ type: "activate", targetId: node.id });
      return;
    }
    const command = textCommandForKeyInput(input, multiline);
    if (!command) return;
    event.preventDefault();
    send(command);
  };

  const onCopy = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const from = Math.min(snapshot.selection.anchor, snapshot.selection.head);
    const to = Math.max(snapshot.selection.anchor, snapshot.selection.head);
    if (from === to) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", snapshot.value.slice(from, to));
  };

  const onCut = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    onCopy(event);
    if (!node.disabled && !node.readOnly && snapshot.selection.anchor !== snapshot.selection.head) {
      send({ type: "insert", text: "" });
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (node.disabled || node.readOnly) return;
    event.preventDefault();
    send({ type: "insert", text: event.clipboardData.getData("text/plain"), source: "paste" });
  };

  const element = (
    <textarea
      ref={ref}
      id={node.kind === "combobox-input" ? `cell-semantic-${node.id}` : undefined}
      data-cell-text-editor={node.id}
      aria-label={node.label ?? (multiline ? "Text area" : "Text input")}
      aria-invalid={node.invalid || undefined}
      aria-describedby={ariaDescribedBy(frame.semantics.nodes.get(node.id))}
      aria-multiline={multiline || undefined}
      role={node.kind === "combobox-input" ? "combobox" : undefined}
      aria-expanded={node.kind === "combobox-input" ? node.expanded : undefined}
      aria-controls={node.kind === "combobox-input" && node.controlsId
        ? `cell-semantic-${node.controlsId}` : undefined}
      aria-activedescendant={node.kind === "combobox-input" && node.activeDescendantId
        ? `cell-semantic-${node.activeDescendantId}` : undefined}
      aria-autocomplete={node.kind === "combobox-input" ? "list" : undefined}
      disabled={node.disabled}
      readOnly={node.readOnly}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      style={{
        ...baseTextareaStyle,
        left: caretRect?.left ?? (guardCells + caretCell.x) * metrics.cellWidth,
        top: caretRect?.top ?? (guardCells + caretCell.y) * metrics.cellHeight,
        width: Math.min(1, inputBounds.width) * metrics.cellWidth,
        height: Math.min(1, inputBounds.height) * metrics.cellHeight,
        fontSize: metrics.fontSize,
      }}
      defaultValue={shown.value}
      onFocus={() => focusTarget(node.id)}
      onBeforeInput={onBeforeInput}
      onInput={onInput}
      onKeyDown={onKeyDown}
      onCopy={onCopy}
      onCut={onCut}
      onPaste={onPaste}
      onCompositionStart={() => {
        if (node.disabled || node.readOnly) return;
        composing.current = true;
        send({ type: "composition-start" });
      }}
      onCompositionUpdate={(event: CompositionEvent<HTMLTextAreaElement>) => {
        send({ type: "composition-update", text: event.data });
      }}
      onCompositionEnd={(event: CompositionEvent<HTMLTextAreaElement>) => {
        composing.current = false;
        if (node.disabled || node.readOnly) return;
        finalized.current = event.data;
        send({ type: "composition-commit", text: event.data });
      }}
    />
  );
  const semantic = frame.semantics.nodes.get(node.id);
  const decorate = (native: ReactElement<ComponentPropsWithRef<"textarea">>) => {
    const rendered = semantic && renderNativeTextarea ? renderNativeTextarea(semantic, native) : native;
    if (node.field && isValidElement<NativeTextareaWrapperProps>(rendered)
      && rendered.type === CellOwnedNativeTextarea) {
      return <CellDefaultField field={node.field}>
        <CellFieldControl id={rendered.props.element.props.id ?? `cell-semantic-${node.id}`}
          element={rendered.props.element}
          decorate={(element) => isValidElement<ComponentPropsWithRef<"textarea">>(element)
            && element.type === "textarea" ? cloneElement(rendered, { element }) : element} />
      </CellDefaultField>;
    }
    if (!node.field || !isValidElement<ComponentPropsWithRef<"textarea">>(rendered)
      || rendered.type !== "textarea") return rendered;
    return <CellDefaultField field={node.field}>
      <CellFieldControl id={rendered.props.id ?? `cell-semantic-${node.id}`} element={rendered} />
    </CellDefaultField>;
  };
  return node.kind === "combobox-input"
    ? decorate(element)
    : <CellEditorSdkPart element={element} elementRef={ref} multiline={multiline}
        value={value} disabled={node.disabled} readOnly={node.readOnly} write={write} decorate={decorate} />;
};

export const CellTextInputLayer = ({
  frame,
  metrics,
  guardCells,
  geometry,
  renderNativeTextarea,
  dispatch,
  focusTarget,
}: Readonly<{
  frame: FrameSnapshot;
  metrics: CharDeskCellMetrics;
  guardCells?: number;
  geometry?: CellSurfaceGeometryTransform | null;
  renderNativeTextarea?: CellNativeTextareaRenderer;
  dispatch: (command: WidgetCommand, options?: CellCommandOptions) => void;
  focusTarget: (id: WidgetId) => void;
}>) => (
  <>
    {[...frame.tree.nodes.values()]
      .filter((node) => (
        node.textEditor
        && frame.textLayouts.has(node.id)
        && frame.semantics.nodes.has(node.id)
      ))
      .map((node) => (
        <ManagedCellTextarea
          key={node.id}
          node={node}
          frame={frame}
          metrics={metrics}
          guardCells={guardCells}
          geometry={geometry}
          renderNativeTextarea={renderNativeTextarea}
          dispatch={dispatch}
          focusTarget={focusTarget}
        />
      ))}
  </>
);
