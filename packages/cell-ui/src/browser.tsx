import { useSdkSingleSelection } from "./browser-single-selection.js";
import { applyCellListSelectionCommand, createCellListSelection, replaceCellListSelection } from "./selection.js";
import { CELL_SURFACE_GUARD_CELLS, CellPresentationRegistry } from "./browser-presentation.js";
import { CellSvgIconLayer, type CellSvgIcons } from "./browser-svg-icons.js";
export { useCellTextField } from "./browser-field.js";
export type { CellNativeTextareaRenderer } from "./browser-input.js";
export { useCellAccordionState } from "./browser-accordion.js";
export type { CellAccordionItem } from "./browser-accordion.js";
export { useCellButtonAction, useCellCheckboxState, useCellToggleState } from "./browser-discrete-controls.js";
export type { CellSvgIcons } from "./browser-svg-icons.js";
import { createCellSurfaceGeometryTransform, registerCellSurfaceGeometry } from "./browser-surface-geometry.js";
import type { CellSurfaceGeometryTransform } from "./browser-surface-geometry.js";
export { CellInspectorOverlay, installCellDebugBridge, registerCellDebugAdapter, verifyCellSurface } from "./browser-debug.js";
export type { CellDebugAdapter, CellDebugBridge, CellInspectorOverlayProps } from "./browser-debug.js";
export { CELL_SURFACE_GUARD_CELLS } from "./browser-presentation.js";
export { resolveCellSurfaceGeometry, resolveCellSurfaceTransform, resolveCellSurfaceInspection, resolveCellSurfaceFrame, resolveCellSurfaceTrace } from "./browser-surface-geometry.js";
export type { CellSurfaceGeometrySnapshot, CellSurfaceGeometryTransform, CellSurfaceInspectionQuery } from "./browser-surface-geometry.js";
export type { CellDebugReference, CellInspectionSnapshot, CellInteractionTraceEvent, CellVerificationIssue } from "./debug.js";
export { CellOverlayHost, CellOverlayPortal, CellPopover, CellContextMenu, CellAlertDialog, positionCellOverlay } from "./browser-overlay-host.js";
export type { CellOverlayDismissReason, CellOverlayPlacement } from "./browser-overlay-host.js";
export { CellToastViewport, useCellToastState } from "./browser-toast.js";
export type { CellToastEntry, CellToastState } from "./browser-toast.js";
import { resolveCellFeedback, type CellFeedbackConfig } from "./feedback.js";
import {
  CELL_GRAPHICS_VERSION,
  drawCharDeskCanvasRange,
  resolveCharDeskCanvasGlyphSource,
  getCharDeskCanvasFont,
  loadCharDeskCanvasFonts,
  measureCharDeskCanvasNerdGlyph,
  presentCharDeskCellFrame,
  prepareCharDeskCanvasSurface,
  resolveCharDeskCanvasFontFace,
  type CharDeskCanvasPalette,
  type CharDeskFontProfile,
} from "@chardesk/rendering/canvas";
import { cellRectContainsPoint } from "@chardesk/cell-core";
import {
  createCharDeskRectRangeGeometry,
  resolveCharDeskFontRoute,
  type CharDeskCellMetrics,
  type CharDeskCellRangePhase,
} from "@chardesk/rendering";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  isValidElement,
  useSyncExternalStore,
  type ClipboardEvent,
  type ComponentProps,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  commandForInput,
  topFocusScopeId,
  dismissCommandForFocusExit,
  primarySemanticAction,
  revealCommandForTarget,
  textEditorAtPoint,
  resolveWheelInput,
  isVirtualMultiListItem,
  type WidgetCommand,
} from "./interaction.js";
import { EventManager, type CellEventHandlerMap } from "./events.js";
import { getEventPath, hitTest, hitTestCell, intersectSceneRects } from "./scene.js";
import { useSurfaceFocus } from "./browser-focus.js";
import { useCellFontMetrics } from "./browser-font-metrics.js";
import { createCellUiFontProfile } from "./browser-font-profile.js";
import { useCellFontAudit } from "./browser-font-audit.js";
export { DEFAULT_CELL_UI_METRICS, loadCellFontMetrics } from "./browser-font-metrics.js";
import {
  type GestureSignal,
} from "./gestures.js";
import type { CellDragEvent } from "./drag.js";
import { CellInteractionController, sameWidgetIdSet, type CellCommandOptions } from "./interaction-controller.js";
import { CellDefaultField, CellFieldControl, CellFieldErrorOutlet, CellFieldOutlets } from "./browser-field.js";
import { CellTextInputLayer, type CellNativeTextareaRenderer } from "./browser-input.js";
import { ariaDescribedBy } from "./browser-aria.js";
import { keyInputFromKeyboardEvent } from "@chardesk/keyboard/browser";
import { isCellKeyPress } from "./keyboard.js";
import type { CellAutoScrollRequest } from "./viewport.js";
import { sceneDragAutoScrollRequest } from "./scene-drag.js";
import { useCellRangeState } from "./browser-range.js";
import { offsetAtCellPoint } from "./text.js";
import {
  createCellRangeSnapshot,
  createCellLinearRangeSnapshot,
  equalCellRangeSnapshot,
  type CellRangeCommand,
  type CellRangeSnapshot,
} from "./range.js";

import type { RootProps } from "./react.js";
import { captureCellProbe, formatCellBuffer, type CellProbeOptions } from "./probe.js";
import type { CellProbePresentation, CellProbeSnapshot } from "./probe.js";
import { inspectCellFrame, inspectCellWidget, type CellInteractionTraceEvent } from "./debug.js";
import { CellUiRuntime } from "./runtime.js";
import { createCellUiRenderFrame } from "./frame.js";
import type { CellBuffer } from "./buffer.js";
import { paintReorderPreview, type ReorderDrag } from "./reorder-preview.js";
import { textViewportCommands } from "./text-viewport.js";
import { scrollViewportCommands } from "./scroll.js";

const tryCapturePointer = (target: Element, pointerId: number): void => {
  try { target.setPointerCapture(pointerId); } catch { /* empty */ }
};
import { usePointerAppearance } from "./browser-hover.js";
import { pressTargetAtPoint } from "./press.js";
import { CellCursorPresenter } from "./browser-cursor.js";
import { resolveCellPresentationWindow } from "./browser-presentation-window.js";
import { isDescendantOf, sameWidgetValue } from "./tree.js";
import { useCellAnimationClock } from "./browser-animation.js";
import { useCellTooltipTarget } from "./browser-tooltip.js";
import {
  commandForGestureSignal,
  gestureCandidatesForFrame,
} from "./pointer.js";
import { resolveCellUiTheme, type CellUiTheme, type CellUiThemeInput } from "./theme.js";
import type { CellUiRecipe } from "./recipe.js";
import type { CellUiPresentation } from "./presentation.js";
export { readCellCssTheme, useCellCssTheme } from "./browser-theme.js";
export { useCellAnimationClock } from "./browser-animation.js";
export { useCellViewport } from "./browser-viewport.js";
export type { CellViewportOptions, CellViewportState } from "./browser-viewport.js";
export { useCellResizeHandle } from "./browser-resize.js";
export type { CellResizeHandle, CellResizeHandleOrientation } from "./browser-resize.js";
export type { CellAnimationClock } from "./animation.js";
export type { CellCssTheme } from "./browser-theme.js";
import { FixedVirtualGrid, type VirtualRange } from "./virtual.js";
import type { CellListItem } from "./browser-collections.js";
export { useCellRadioState } from "./browser-radio.js";
export type { CellRadioItem, CellRadioOptions } from "./browser-radio.js";
import type {
  CellPoint,
  CellRect,
  CellSize,
  FrameSnapshot,
  SemanticNode,
  SemanticAction,
  SemanticSnapshot,
  WidgetId,
} from "./types.js";

export { useCellTextState } from "./browser-input.js";
export type { CellTextState } from "./browser-input.js";
export { filterCellComboboxItems, useCellComboboxState } from "./browser-combobox.js";
export type { CellComboboxItem, CellComboboxState } from "./browser-combobox.js";
export { keyInputFromKeyboardEvent } from "@chardesk/keyboard/browser";
export { useCellRangeState } from "./browser-range.js";
export { useCellSliderState } from "./browser-slider.js";
export type { CellSliderOptions } from "./slider-behavior.js";
export type { CellRangeState } from "./browser-range.js";
export { useCellTabsState } from "./browser-tabs.js";
export type { CellTabItem, CellTabsState } from "./browser-tabs.js";
export { useCellScrollState } from "./browser-scroll.js";
export type { CellScrollState } from "./browser-scroll.js";
export {
  useCellGridState,
  useCellListState,
  useCellMenuState,
  useCellSelectState,
  useCellTreeState,
} from "./browser-collections.js";
export type {
  CellGridCell,
  CellGridRow,
  CellGridState,
  CellListItem,
  CellListState,
  CellMenuState,
  CellSelectItem,
  CellSelectState,
  CellTreeItem,
  CellTreeRow,
  CellTreeState,
} from "./browser-collections.js";

export type CellVirtualListRow<Item extends CellListItem> = Readonly<{
  item: Item;
  index: number;
}>;

const nearestEnabledItemIndex = <Item extends CellListItem>(
  items: readonly Item[],
  desired: number,
  range: VirtualRange,
  direction: -1 | 1
): number | null => {
  if (range.start >= range.end) return null;
  const start = Math.max(range.start, Math.min(range.end - 1, desired));
  for (let index = start; index >= range.start && index < range.end; index += direction) {
    if (!items[index]?.disabled) return index;
  }
  for (let index = start - direction; index >= range.start && index < range.end; index -= direction) {
    if (!items[index]?.disabled) return index;
  }
  return null;
};

export type CellVirtualListState<Item extends CellListItem> = Readonly<{
  rows: readonly CellVirtualListRow<Item>[];
  focusedId: WidgetId | null;
  selectedId: WidgetId | null;
  selectedIds: ReadonlySet<WidgetId>;
  selectionCommits: number;
  replaceSelection: (ids: Iterable<WidgetId>) => void;
  scrollY: number;
  totalHeight: number;
  paddingTop: number;
  rowHeight: number;
  mountedCount: number;
  cacheRange: VirtualRange;
  dispatch: (command: WidgetCommand) => void;
  reveal: (
    id: WidgetId,
    align?: "nearest" | "start" | "center" | "end"
  ) => void;
}>;

export const useCellVirtualListState = <Item extends CellListItem>(
  items: readonly Item[],
  options: Readonly<{
    scrollId: WidgetId;
    viewportRows: number;
    rowHeight?: number;
    overscanRows?: number;
    defaultFocusedId?: WidgetId;
    defaultSelectedId?: WidgetId;
    selectionMode?: "multiple";
    defaultSelectedIds?: readonly WidgetId[];
    onAction?: (id: WidgetId) => void;
  }>
): CellVirtualListState<Item> => {
  const [rowHeight] = useState(options.rowHeight ?? 1);
  const [provider] = useState(() => new FixedVirtualGrid({
    rows: items,
    columnCount: 1,
    getRowKey: (item: Item) => item.id,
    viewport: { width: 1, height: options.viewportRows },
    rowHeight,
    overscanRows: options.overscanRows,
    overscanColumns: 0,
  }));
  const itemsRef = useRef(items);
  const viewportRowsRef = useRef(options.viewportRows);
  const [focusedId, setFocusedId] = useState<WidgetId | null>(
    options.defaultFocusedId ?? options.defaultSelectedId ?? null
  );
  const multiple = options.selectionMode === "multiple";
  const [multiSelection, setMultiSelection] = useState(() => createCellListSelection(options.defaultSelectedIds));
  const { selectedId, choose } = useSdkSingleSelection(
    options.defaultSelectedId,
    () => itemsRef.current.map(({ id }) => id),
    (id) => {
      const index = provider.indexOfRow(id);
      return index !== undefined && !itemsRef.current[index]?.disabled;
    },
  );

  useLayoutEffect(() => {
    if (itemsRef.current !== items) {
      provider.setRows(items);
      itemsRef.current = items;
    }
    if (viewportRowsRef.current !== options.viewportRows) {
      provider.setViewport({ width: 1, height: options.viewportRows });
      viewportRowsRef.current = options.viewportRows;
    }
  }, [items, options.viewportRows, provider]);
  const snapshot = useSyncExternalStore(
    useCallback((listener) => provider.subscribe(listener), [provider]),
    useCallback(() => provider.snapshot(), [provider]),
    useCallback(() => provider.snapshot(), [provider])
  );
  const reveal = useCallback((
    id: WidgetId,
    align: "nearest" | "start" | "center" | "end" = "nearest"
  ) => {
    provider.reveal(id, 0, align);
  }, [provider]);
  const replaceSelection = useCallback((ids: Iterable<WidgetId>) => {
    if (!multiple) return;
    const replacement = [...ids];
    setMultiSelection((state) => replaceCellListSelection(state, replacement));
  }, [multiple]);
  const dispatch = useCallback((command: WidgetCommand) => {
    if (command.type === "scroll" && command.targetId === options.scrollId) {
      const next = provider.scrollTo({ x: command.scrollX, y: command.scrollY });
      const currentIndex = focusedId === null ? undefined : provider.indexOfRow(focusedId);
      if (currentIndex === undefined) return;
      const direction = command.page?.direction
        ?? (currentIndex < next.visibleRows.start ? 1 : -1);
      const desired = command.page
        ? currentIndex + direction * Math.max(1, Math.floor(command.page.cellCount / rowHeight))
        : currentIndex < next.visibleRows.start
          ? next.visibleRows.start
          : currentIndex >= next.visibleRows.end
            ? next.visibleRows.end - 1
            : currentIndex;
      if (desired === currentIndex && !itemsRef.current[currentIndex]?.disabled) return;
      const searchRange = command.page
        ? { start: 0, end: itemsRef.current.length }
        : next.visibleRows;
      const targetIndex = nearestEnabledItemIndex(
        itemsRef.current,
        desired,
        searchRange,
        direction
      );
      if (targetIndex === null) return;
      const target = itemsRef.current[targetIndex]!;
      setFocusedId(target.id);
      if (targetIndex < next.visibleRows.start || targetIndex >= next.visibleRows.end) {
        provider.reveal(target.id, 0, direction > 0 ? "end" : "start");
      }
      return;
    }
    if (command.type !== "focus" && command.type !== "activate") return;
    const index = provider.indexOfRow(command.targetId);
    if (index === undefined || itemsRef.current[index]?.disabled) return;
    setFocusedId(command.targetId);
    if (command.type === "focus" && command.reveal?.targetId === options.scrollId) {
      provider.scrollTo({ x: command.reveal.scrollX, y: command.reveal.scrollY });
    }
    if (multiple && (command.type === "activate" || command.selectionAnchorId !== undefined)) {
      const items = itemsRef.current;
      const positions = provider.rowPositionSnapshot();
      setMultiSelection((state) => applyCellListSelectionCommand(state, command, {
        items, indexOf: positions.indexOf, positions,
      }));
    } else if (!multiple && command.type === "activate") {
      choose(command.targetId);
      options.onAction?.(command.targetId);
    }
  }, [choose, focusedId, multiple, options, provider, rowHeight]);

  const rows = useMemo(() => snapshot.cells
    .filter((cell) => cell.columnIndex === 0 && !cell.keptAlive)
    .map((cell) => ({ item: cell.row, index: cell.rowIndex })), [snapshot.cells]);
  const singleIds = useMemo(() => new Set(selectedId === null ? [] : [selectedId]), [selectedId]);
  return {
    rows,
    focusedId,
    selectedId: multiple ? null : selectedId,
    selectedIds: multiple ? multiSelection.selectedIds : singleIds,
    selectionCommits: multiSelection.commits,
    replaceSelection,
    scrollY: snapshot.scrollOffset.y,
    totalHeight: snapshot.contentSize.height,
    paddingTop: snapshot.cacheRows.start * rowHeight,
    rowHeight,
    mountedCount: snapshot.mountedCount,
    cacheRange: snapshot.cacheRows,
    dispatch,
    reveal,
  };
};

export const pxToCellPoint = (
  point: Readonly<{ clientX: number; clientY: number }>,
  bounds: Pick<DOMRect, "left" | "top">,
  metrics: Pick<CharDeskCellMetrics, "cellWidth" | "cellHeight">,
  guardCells = 0
): CellPoint => ({
  x: Math.floor((point.clientX - bounds.left) / metrics.cellWidth) - guardCells,
  y: Math.floor((point.clientY - bounds.top) / metrics.cellHeight) - guardCells,
});

export const pxToCellPosition = (
  point: Readonly<{ clientX: number; clientY: number }>,
  bounds: Pick<DOMRect, "left" | "top">,
  metrics: Pick<CharDeskCellMetrics, "cellWidth" | "cellHeight">,
  guardCells = 0
): CellPoint => ({
  x: (point.clientX - bounds.left) / metrics.cellWidth - guardCells,
  y: (point.clientY - bounds.top) / metrics.cellHeight - guardCells,
});

const presentFrame = (
  canvas: HTMLCanvasElement,
  frame: FrameSnapshot,
  metrics: CharDeskCellMetrics,
  palette: CharDeskCanvasPalette,
  cellRange: CellRangeSnapshot | null,
  rangePhase: CharDeskCellRangePhase,
  theme: CellUiTheme,
  fontProfile?: CharDeskFontProfile,
  plane: Readonly<{
    buffer?: CellBuffer;
    viewport?: CellRect;
    window?: CellRect;
    transparent?: boolean;
    transparentGuard?: boolean;
    guardCells?: number;
  }> = {}
): void => {
  const context = canvas.getContext("2d");
  if (!context) return;
  const buffer = plane.buffer ?? frame.buffer;
  const viewport = plane.viewport ?? frame.scene.viewport;
  const window = plane.window ?? { x: 0, y: 0, width: buffer.width, height: buffer.height };
  const visible = intersectSceneRects(viewport, window);
  const guardCells = Math.max(0, Math.trunc(plane.guardCells ?? CELL_SURFACE_GUARD_CELLS));
  const guardX = guardCells * metrics.cellWidth;
  const guardY = guardCells * metrics.cellHeight;
  const width = (buffer.width + 2 * guardCells) * metrics.cellWidth;
  const height = (window.height + 2 * guardCells) * metrics.cellHeight;
  const dpr = Math.max(1, globalThis.devicePixelRatio || 1);
  const regions = [visible];
  prepareCharDeskCanvasSurface(canvas, context, width, height, dpr);
  if (!plane.transparent) {
    context.fillStyle = palette.background;
    if (plane.transparentGuard) context.fillRect(guardX, guardY,
      buffer.width * metrics.cellWidth, window.height * metrics.cellHeight);
    else context.fillRect(0, 0, width, height);
  }
  context.translate(guardX, guardY - window.y * metrics.cellHeight);
  presentCharDeskCellFrame(
    context,
    createCellUiRenderFrame(frame, regions, { buffer, viewport: visible }),
    {
      metrics,
      palette,
      ...(fontProfile ? { fontProfile } : {}),
    }
  );
  if (cellRange) {
    const geometry = cellRange.shape === "linear"
      ? { polygons: cellRange.spans.flatMap((span) => createCharDeskRectRangeGeometry(span).polygons) }
      : createCharDeskRectRangeGeometry(cellRange.bounds);
    drawCharDeskCanvasRange(context, {
      geometry,
      phase: rangePhase,
      style: theme.rangeStyle,
      options: { metrics, clipRegions: regions },
    });
  }
};

const presentFrameWithCursor = (
  cursor: CellCursorPresenter,
  canvas: HTMLCanvasElement,
  frame: FrameSnapshot,
  metrics: CharDeskCellMetrics,
  palette: CharDeskCanvasPalette,
  cellRange: CellRangeSnapshot | null,
  rangePhase: CharDeskCellRangePhase,
  theme: CellUiTheme,
  fontProfile?: CharDeskFontProfile,
  reorderDrag?: ReorderDrag | null,
  transparentGuard = false,
  window?: CellRect,
  guardCells = CELL_SURFACE_GUARD_CELLS,
  geometry?: CellSurfaceGeometryTransform | null,
) => {
  const reorderBuffer = reorderDrag ? paintReorderPreview(frame, reorderDrag, theme) : null;
  cursor.beforeBasePresent();
  presentFrame(
    canvas,
    frame,
    metrics,
    palette,
    cellRange,
    rangePhase,
    theme,
    fontProfile,
    { buffer: reorderBuffer ?? frame.baseBuffer, viewport: frame.scene.viewport, transparentGuard, window, guardCells }
  );
  if (!cellRange) {
    cursor.afterBasePresent({
      frame,
      metrics,
      palette,
      style: theme.cursorStyle,
      originRow: window?.y ?? 0,
      guardCells,
      geometry,
      ...(fontProfile ? { fontProfile } : {}),
    });
  }
};

const hiddenSemanticStyle: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
  pointerEvents: "none",
};

export type CellSemanticRenderer = (node: SemanticNode, element: ReactElement<ComponentProps<"div">>) => ReactNode;

export const SemanticDom = ({
  renderSemanticNode,
  fieldNodes,
  snapshot,
  onAction,
  showFocus,
  probeState,
}: Readonly<{
  snapshot: SemanticSnapshot;
  fieldNodes?: FrameSnapshot["tree"]["nodes"];
  renderSemanticNode?: CellSemanticRenderer;
  onAction: (targetId: WidgetId, action: SemanticAction) => void;
  showFocus?: () => void;
  probeState?: Readonly<{
    hoveredId: WidgetId | null;
    focusedId: WidgetId | null;
    activeFocusId: WidgetId | null;
    pressActiveId: WidgetId | null;
    activationFlashId: WidgetId | null;
    activationFlashGroupId: string | null;
    confirmationPhase: number | null;
    focusVisible: boolean;
    manipulating: boolean;
  }>;
  metrics?: Pick<CharDeskCellMetrics, "cellWidth" | "cellHeight">;
  guardCells?: number;
  origin?: Readonly<{ left: number; top: number }>;
}>) => {
  const childrenByParent = useMemo(() => {
    const index = new Map<WidgetId, SemanticNode[]>();
    for (const node of snapshot.nodes.values()) {
      if (node.hidden || node.semanticParentId === null) continue;
      const children = index.get(node.semanticParentId);
      if (children) children.push(node);
      else index.set(node.semanticParentId, [node]);
    }
    for (const children of index.values()) {
      children.sort((left, right) => left.traversalOrder - right.traversalOrder);
    }
    return index;
  }, [snapshot]);
  const childrenOf = (parentId: WidgetId) => childrenByParent.get(parentId) ?? [];
  const renderNode = (node: SemanticNode): ReactNode => {
    if (node.role === "textbox" || node.role === "combobox") return null;
    const children = childrenOf(node.id);
    const focusable = node.actions.includes("focus");
    const primaryAction = primarySemanticAction(node);
    const Element = node.role === "link" ? "a" : "div";
    const element = (
      <Element
        id={`cell-semantic-${node.id}`}
        key={node.id}
        role={node.role}
        aria-label={node.labelledById ? undefined : node.label}
        aria-labelledby={node.labelledById
          ? `cell-semantic-${node.labelledById}`
          : undefined}
        aria-controls={node.controlsId
          ? `cell-semantic-${node.controlsId}`
          : undefined}
        aria-describedby={ariaDescribedBy(node)}
        aria-activedescendant={node.activeDescendantId
          ? `cell-semantic-${node.activeDescendantId}`
          : undefined}
        aria-selected={node.selected}
        aria-current={node.current}
        aria-expanded={node.expanded}
        aria-haspopup={node.hasPopup}
        aria-disabled={node.disabled || undefined}
        aria-invalid={node.invalid || undefined}
        aria-modal={node.role === "dialog" && node.modal ? true : undefined}
        aria-orientation={node.orientation}
        aria-level={node.level}
        aria-rowindex={node.rowIndex}
        aria-colindex={node.columnIndex}
        aria-rowcount={node.rowCount}
        aria-colcount={node.columnCount}
        aria-multiselectable={node.multiselectable}
        aria-posinset={node.positionInSet}
        aria-setsize={node.setSize}
        aria-checked={node.checked}
        aria-pressed={node.pressed}
        aria-valuenow={node.valueNow}
        aria-valuemin={node.valueMin}
        aria-valuemax={node.valueMax}
        aria-valuetext={node.valueText}
        data-focused={snapshot.focusedId === node.id || undefined}
        data-cell-semantic-id={node.id}
        data-cell-probe={node.probeId}
        data-cell-hovered={node.probeId ? probeState?.hoveredId ?? undefined : undefined}
        data-cell-focused={node.probeId ? probeState?.focusedId ?? undefined : undefined}
        data-cell-active-focus={node.probeId ? probeState?.activeFocusId ?? undefined : undefined}
        data-cell-press-active={node.probeId ? probeState?.pressActiveId ?? undefined : undefined}
        data-cell-activation-flash={node.probeId ? probeState?.activationFlashId ?? undefined : undefined}
        data-cell-activation-group={node.probeId ? node.id === probeState?.activationFlashId ? probeState?.activationFlashGroupId ?? undefined : undefined : undefined}
        data-cell-confirmation-phase={node.probeId ? probeState?.confirmationPhase ?? undefined : undefined}
        data-cell-focus-visible={node.probeId && probeState?.focusVisible ? true : undefined}
        data-cell-manipulating={node.probeId && probeState?.manipulating ? true : undefined}
        data-href={node.href}
        href={node.role === "link" ? node.href : undefined}
        target={node.role === "link" ? node.target : undefined}
        rel={node.role === "link" && node.target === "_blank" ? "noopener noreferrer" : undefined}
        tabIndex={focusable ? -1 : undefined}
        onFocus={focusable
          ? (event) => {
              if (event.target !== event.currentTarget) return;
              showFocus?.();
              if (snapshot.focusedId !== node.id) {
                onAction(node.id, "focus");
              }
            }
          : undefined}
        onClick={primaryAction
          ? (event) => {
              if (node.role === "link") event.preventDefault();
              onAction(node.id, primaryAction);
            }
          : undefined}
      >
        {children.length > 0 ? children.map(renderNode) : node.label}
      </Element>
    );
    const rendered = renderSemanticNode ? renderSemanticNode(node, element) : element;
    if (node.role !== "alert" && node.role !== "button") return rendered;
    const model = fieldNodes?.get(node.id);
    if (!model?.field) return rendered;
    if (model.kind === "text" && rendered === element) {
      return <CellFieldErrorOutlet key={node.id} id={node.id} fieldId={model.field.id} fallback={element} />;
    }
    if (model.kind !== "select-trigger" || !isValidElement<ComponentProps<"div">>(rendered)) return rendered;
    const native = rendered.type === "div" || rendered.type === "button";
    return <CellDefaultField key={node.id} field={model.field}>
      {native ? <CellFieldControl id={rendered.props.id ?? element.props.id} element={rendered} /> : rendered}
    </CellDefaultField>;
  };
  const roots = snapshot.roots
    .map((id) => snapshot.nodes.get(id))
    .filter((node): node is SemanticNode => node !== undefined && !node.hidden);
  return (
    <div style={hiddenSemanticStyle} data-semantic-revision={snapshot.revision}>
      {roots.map(renderNode)}
    </div>
  );
};

export type CellSurfaceProps = Readonly<{
  baseCutout?: Readonly<{ id: WidgetId; onBounds?: (bounds: CellRect) => void }>;
  renderSemanticNode?: CellSemanticRenderer;
  renderNativeTextarea?: CellNativeTextareaRenderer;
  viewport: CellSize;
  overlayViewport?: CellSize;
  overlayPolicy?: CellOverlayViewportPolicy;
  overlayOverflow?: "clip" | "visible";
  svgIcons?: CellSvgIcons;
  children: ReactElement<RootProps>;
  focusedId?: WidgetId | null;
  theme?: CellUiThemeInput;
  recipe?: CellUiRecipe;
  presentation?: CellUiPresentation;
  feedback?: Partial<CellFeedbackConfig>;
  metrics?: CharDeskCellMetrics;
  fontSize?: number;
  fontProfile?: CharDeskFontProfile;
  palette?: CharDeskCanvasPalette;
  label?: string;
  className?: string;
  probeId?: string;
  fontAudit?: boolean;
  guardCells?: number;
  onCommand: (command: WidgetCommand) => void;
  onHoverChange?: (targetId: WidgetId | null) => void;
  /** For hosts that accept mounted virtual List pointer range commands synchronously. */
  focusMountedRangeTarget?: boolean;
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onDragStateChange?: (event: CellDragEvent) => void;
  onAutoScrollRequest?: (request: CellAutoScrollRequest) => void;
  onDebugTrace?: (event: CellInteractionTraceEvent) => void;
  debugTrace?: boolean;
  linearSelection?: boolean;
  cellRange?: CellRangeSnapshot | null;
  onCellRangeCommand?: (command: CellRangeCommand) => void;
}>;

export type CellOverlayViewportPolicy = Readonly<{
  mode?: "auto" | "base";
  extraRows?: number;
  extraColumns?: number;
  maxRows?: number;
  maxColumns?: number;
}>;

export const CELL_SURFACE_AUTO_OVERLAY_ROWS = 3;

export const CELL_SURFACE_PROBE_PROPERTY = "__chardeskCellProbeV5" as const;

type CellProbeHost = HTMLElement & {
  [CELL_SURFACE_PROBE_PROPERTY]?: CellProbeSnapshot;
  __chardeskCaptureCellProbeV5?: (options: CellProbeOptions) => CellProbeSnapshot;
};

export const readCellSurfaceProbe = (element: Element, options?: CellProbeOptions): CellProbeSnapshot | null => {
  const surface = element.matches("[data-cell-probe]")
    ? element
    : element.closest("[data-cell-probe]");
  if (!surface) return null;
  const host = surface as CellProbeHost;
  return options ? host.__chardeskCaptureCellProbeV5?.(options) ?? null
    : host[CELL_SURFACE_PROBE_PROPERTY] ?? null;
};

const CELL_PROBE_FONT_SAMPLES = {
  display: "A",
  "cell-glyph": "─",
  cjk: "界",
  nerd: "\ue0b0",
  symbol: "∞",
  emoji: "👋",
} as const;

const roundProbePixels = (value: number) => Math.round(value * 1000) / 1000;

const captureCellProbePresentation = (
  frame: FrameSnapshot,
  canvas: HTMLCanvasElement,
  metrics: CharDeskCellMetrics,
  fontProfile?: CharDeskFontProfile
): CellProbePresentation => {
  const requestedFontRoutes = Object.fromEntries(
    Object.entries(CELL_PROBE_FONT_SAMPLES).filter(([, text]) => resolveCharDeskCanvasGlyphSource(text) === "font").map(([capability, grapheme]) => {
      const face = resolveCharDeskCanvasFontFace({
        grapheme,
        route: resolveCharDeskFontRoute(grapheme),
        bold: false,
        italic: false,
        ...(fontProfile ? { fontProfile } : {}),
      });
      return [capability, {
        family: face.family,
        fontSize: metrics.fontSize * face.fontSizeScale,
        baselineShiftEm: face.baselineShiftEm,
        boldStrategy: face.boldStrategy,
        boldOverdrawEm: face.boldOverdrawEm,
      }];
    })
  ) as CellProbePresentation["requestedFontRoutes"];
  const context = canvas.getContext("2d");
  const glyphInkOverhang: Array<CellProbePresentation["glyphInkOverhang"][number]> = [];
  const graphicCells: NonNullable<CellProbePresentation["cellGraphics"]>["cells"][number][] = [];
  if (context && typeof context.measureText === "function") {
    const measured = new Set<string>();
    context.save();
    try {
      context.textAlign = "center";
      for (let row = 0; row < frame.buffer.height; row += 1) {
        for (let col = 0; col < frame.buffer.width; col += 1) {
          const cell = frame.buffer.get(col, row);
          if (!cell || cell.continuation || !cell.text.trim()) continue;
          if (resolveCharDeskCanvasGlyphSource(cell.text) === "cell-graphics") {
            graphicCells.push({ text: cell.text, codePoint: cell.text.codePointAt(0)!, row, col,
              width: cell.width * metrics.cellWidth, height: metrics.cellHeight });
            continue;
          }
          const bold = !!cell.style.bold;
          const italic = !!cell.style.italic;
          const key = `${bold}:${italic}:${cell.text}`;
          if (measured.has(key)) continue;
          measured.add(key);
          const route = resolveCharDeskFontRoute(cell.text);
          const face = resolveCharDeskCanvasFontFace({
            grapheme: cell.text,
            route,
            bold,
            italic,
            ...(fontProfile ? { fontProfile } : {}),
          });
          context.font = getCharDeskCanvasFont(metrics, 1, {
            bold,
            route,
            fontFamily: face.family,
            fontSizeScale: face.fontSizeScale,
            boldStrategy: face.boldStrategy,
          });
          const overdrawWidth = bold && face.boldStrategy === "overdraw"
            ? face.boldOverdrawEm * metrics.fontSize * face.fontSizeScale
            : 0;
          const placement = face.capability === "nerd"
            ? measureCharDeskCanvasNerdGlyph(context, { grapheme: cell.text, metrics,
              bold, italic, ...(fontProfile ? { fontProfile } : {}) })
            : null;
          const measurement = placement ? null : context.measureText(cell.text);
          const halfAdvance = (measurement?.width ?? 0) / 2;
          let leftExtent = placement ? -placement.inkLeft : halfAdvance;
          let rightExtent = placement ? placement.inkRight : halfAdvance;
          if (measurement && Number.isFinite(measurement.actualBoundingBoxLeft)) {
            leftExtent = measurement.actualBoundingBoxLeft;
          }
          if (measurement && Number.isFinite(measurement.actualBoundingBoxRight)) {
            rightExtent = measurement.actualBoundingBoxRight;
          }
          rightExtent += overdrawWidth;
          const allocatedLeft = col * metrics.cellWidth;
          const allocatedRight = allocatedLeft + cell.width * metrics.cellWidth;
          const center = (allocatedLeft + allocatedRight) / 2;
          const inkLeft = center - leftExtent;
          const inkRight = center + rightExtent;
          const overhangLeft = Math.max(0, allocatedLeft - inkLeft);
          const overhangRight = Math.max(0, inkRight - allocatedRight);
          if (overhangLeft <= 0.5 && overhangRight <= 0.5) continue;
          glyphInkOverhang.push({
            text: cell.text,
            row,
            col,
            spanCells: cell.width,
            inkLeft: roundProbePixels(inkLeft),
            inkRight: roundProbePixels(inkRight),
            allocatedLeft: roundProbePixels(allocatedLeft),
            allocatedRight: roundProbePixels(allocatedRight),
            overhangLeft: roundProbePixels(overhangLeft),
            overhangRight: roundProbePixels(overhangRight),
          });
        }
      }
    } finally {
      context.restore();
    }
  }
  return {
    metrics: {
      cellWidth: metrics.cellWidth,
      cellHeight: metrics.cellHeight,
      fontSize: metrics.fontSize,
      ...(metrics.baseline === undefined ? {} : { baseline: metrics.baseline }),
    },
    fontProfileId: fontProfile?.id ?? "default",
    requestedFontRoutes,
    cellGraphics: { source: "cell-graphics", version: CELL_GRAPHICS_VERSION, cells: graphicCells },
    glyphInkOverhang,
  };
};

const isCellRangePointerChord = (event: Pick<PointerEvent, "altKey" | "metaKey">) => {
  const applePlatform = typeof navigator !== "undefined"
    && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  return event.altKey && (!applePlatform || event.metaKey);
};

const refreshCellRange = (buffer: CellBuffer, range: CellRangeSnapshot) =>
  range.shape === "linear"
    ? createCellLinearRangeSnapshot(buffer, range.anchor, range.head)
    : createCellRangeSnapshot(buffer, range.anchor, range.head);

export const CellSurface = (props: CellSurfaceProps): ReactNode => {
  const {
    viewport,
    overlayViewport: requestedOverlayViewport,
    overlayPolicy: requestedOverlayPolicy,
    overlayOverflow = "visible",
    svgIcons,
    children,
    focusedId = null,
    theme,
    recipe,
    presentation,
    feedback,
    metrics: explicitMetrics,
    fontSize,
    fontProfile: requestedFontProfile,
    palette: paletteOverride,
    label = "Cell interface",
    className,
    probeId,
    fontAudit: auditFonts = false,
    guardCells: requestedGuardCells = CELL_SURFACE_GUARD_CELLS,
    onCommand,
    onHoverChange,
    focusMountedRangeTarget = false,
    onContextMenu,
    onDragStateChange,
    onAutoScrollRequest,
    onDebugTrace,
    debugTrace = false,
    linearSelection = false,
    cellRange: controlledCellRange,
    onCellRangeCommand,
  } = props;
  const guardCells = Math.max(0, Math.trunc(requestedGuardCells));
  const overlayViewport = useMemo(() => {
    if (requestedOverlayViewport) return { ...requestedOverlayViewport };
    const policy = requestedOverlayPolicy ?? { mode: "auto" as const };
    const extraRows = policy.mode === "base" ? 0 : Math.max(0, Math.trunc(policy.extraRows ?? CELL_SURFACE_AUTO_OVERLAY_ROWS));
    const extraColumns = policy.mode === "base" ? 0 : Math.max(0, Math.trunc(policy.extraColumns ?? 0));
    return {
      width: Math.max(viewport.width, Math.min(
        policy.maxColumns === undefined ? Number.POSITIVE_INFINITY : Math.max(viewport.width, Math.trunc(policy.maxColumns)),
        viewport.width + extraColumns,
      )),
      height: Math.max(viewport.height, Math.min(
        policy.maxRows === undefined ? Number.POSITIVE_INFINITY : Math.max(viewport.height, Math.trunc(policy.maxRows)),
        viewport.height + extraRows,
      )),
    };
  }, [requestedOverlayPolicy?.extraColumns, requestedOverlayPolicy?.extraRows, requestedOverlayPolicy?.maxColumns,
    requestedOverlayPolicy?.maxRows, requestedOverlayPolicy?.mode, requestedOverlayViewport, viewport.height, viewport.width]);
  const fontProfile = useMemo(() => createCellUiFontProfile(requestedFontProfile), [requestedFontProfile]);
  const fontMetrics = useCellFontMetrics(fontProfile, fontSize, explicitMetrics);
  const fontAudit = useCellFontAudit(
    !!probeId && auditFonts && fontMetrics.ready,
    fontProfile,
    fontMetrics.metrics
  );
  const { metrics } = fontMetrics;
  const resolvedOverlayViewport = useMemo(() => ({ ...overlayViewport }), [overlayViewport.width, overlayViewport.height]);
  const resolvedFeedback = useMemo(() => resolveCellFeedback(feedback), [feedback]);
  const resolvedTheme = useMemo(() => resolveCellUiTheme(theme), [theme]);
  const palette = useMemo(() => paletteOverride ?? {
    color: resolvedTheme.foreground, background: resolvedTheme.background,
  }, [paletteOverride, resolvedTheme]);
  const {
    snapshot: internalCellRange,
    dispatch: dispatchInternalCellRange,
  } = useCellRangeState();
  const rangeControlled = controlledCellRange !== undefined;
  const cellRange = rangeControlled ? controlledCellRange : internalCellRange;
  const rangeEditable = !rangeControlled || onCellRangeCommand !== undefined;
  const dispatchCellRange = useCallback((command: CellRangeCommand) => {
    if (!rangeControlled) dispatchInternalCellRange(command);
    onCellRangeCommand?.(command);
  }, [dispatchInternalCellRange, onCellRangeCommand, rangeControlled]);
  const [canvasRef] = useState(() => new CellPresentationRegistry());
  const registerHitRegion = useCallback((element: HTMLDivElement | null) => {
    canvasRef.setHitRegion(element);
  }, [canvasRef]);
  const cursorPresenterRef = useRef<CellCursorPresenter | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const onDebugTraceRef = useRef(onDebugTrace);
  onDebugTraceRef.current = onDebugTrace;
  const debugTraceEnabledRef = useRef(debugTrace);
  debugTraceEnabledRef.current = debugTrace;
  const debugTraceRef = useRef<CellInteractionTraceEvent[]>([]);
  const emitDebugTrace = (event: CellInteractionTraceEvent) => {
    if (!debugTraceEnabledRef.current && !onDebugTraceRef.current) return;
    debugTraceRef.current = [...debugTraceRef.current.slice(-127), event];
    onDebugTraceRef.current?.(event);
  };
  const pointerFocusRequestRef = useRef(false);
  const virtualListPointerFocusTargetRef = useRef<HTMLElement | null>(null);
  const focusSemanticTarget = useCallback((target: HTMLElement, pointerFocus: boolean) => {
    const previousPointerRequest = pointerFocusRequestRef.current;
    const previousVirtualTarget = virtualListPointerFocusTargetRef.current;
    pointerFocusRequestRef.current = pointerFocus;
    virtualListPointerFocusTargetRef.current = pointerFocus ? target : null;
    try { target.focus({ preventScroll: true }); }
    finally {
      virtualListPointerFocusTargetRef.current = previousVirtualTarget;
      pointerFocusRequestRef.current = previousPointerRequest;
    }
  }, []);
  const pointerRangeDispatchRef = useRef(false);
  const [activeFocusId, setActiveFocusId] = useState<WidgetId | null>(null);
  const scenePointForClient = useCallback((point: Readonly<{ clientX: number; clientY: number }>) => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    return createCellSurfaceGeometryTransform({
      surface,
      viewport,
      overlayViewport: resolvedOverlayViewport,
      metrics,
      guardCells,
    }).clientToScenePoint(point);
  }, [guardCells, metrics, resolvedOverlayViewport, viewport]);
  const scenePositionForClient = useCallback((point: Readonly<{ clientX: number; clientY: number }>) => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    return createCellSurfaceGeometryTransform({
      surface,
      viewport,
      overlayViewport: resolvedOverlayViewport,
      metrics,
      guardCells,
    }).clientToScenePosition(point);
  }, [guardCells, metrics, resolvedOverlayViewport, viewport]);
  const focusFromPointer = (surface: HTMLDivElement) => {
    setActiveFocusId(null);
    pointerFocusRequestRef.current = true;
    try { surface.focus({ preventScroll: true }); }
    finally { pointerFocusRequestRef.current = false; }
  };
  const runtimeRef = useRef<CellUiRuntime | null>(null);
  const frameRef = useRef<FrameSnapshot | null>(null);
  useLayoutEffect(() => {
    canvasRef.origin = surfaceRef.current;
    return () => { canvasRef.origin = null; };
  }, [canvasRef]);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const geometryInput = { surface, viewport, overlayViewport: resolvedOverlayViewport, metrics, guardCells } as const;
    const transform = () => createCellSurfaceGeometryTransform(geometryInput);
    const rectFor = (bounds: CellRect): DOMRect | null => transform().sceneToClientRect(bounds);
    return registerCellSurfaceGeometry(surface, {
      contentRect: () => rectFor({ x: 0, y: 0, ...viewport }),
      targetRect: (id) => {
        const entry = frameRef.current?.scene.entries.get(id);
        return entry?.paintVisible ? rectFor(entry.layoutBounds) : null;
      },
      inspect: (point) => {
        const frame = frameRef.current;
        return frame ? inspectCellFrame(frame, point) : null;
      },
      inspectWidget: (id) => {
        const frame = frameRef.current;
        return frame ? inspectCellWidget(frame, id) : null;
      },
      frame: () => frameRef.current,
      trace: () => [...debugTraceRef.current],
      snapshot: () => {
        const elementRectPx = surface.getBoundingClientRect();
        const canvasRectPx = surface.querySelector("canvas")?.getBoundingClientRect() ?? null;
        const overlayCanvasRectPx = surface.querySelector("[data-cell-overlay-root]")?.getBoundingClientRect() ?? null;
        const resolved = transform();
        return {
          elementRectPx,
          canvasRectPx,
          overlayCanvasRectPx,
          viewport,
          overlayViewport: resolvedOverlayViewport,
          metrics,
          guardCells: guardCells,
          contentOriginPx: resolved.contentOriginPx,
          contentRectCells: { x: 0, y: 0, width: viewport.width, height: viewport.height },
        };
      },
      transform,
    });
  }, [canvasRef, guardCells, metrics, resolvedOverlayViewport, viewport]);
  const hostedSurface = () => !!surfaceRef.current?.closest("[data-cell-overlay-portal],[data-cell-toast]");
  const presentationMetricsRef = useRef(metrics);
  const [interactionRevision, setInteractionRevision] = useState(0);
  const invalidateInteraction = useCallback(() => setInteractionRevision((value) => value + 1), []);
  const [controller] = useState(() => new CellInteractionController(
    () => {
      setManipulatingIds((current) => sameWidgetIdSet(current, controller.gestures.manipulatingIds) ? current : controller.gestures.manipulatingIds);
      invalidateInteraction();
    },
    (command) => {
      emitDebugTrace({
        type: "command",
        commandType: command.type,
        targetId: "targetId" in command ? command.targetId : undefined,
        frameRevision: frameRef.current?.revision ?? null,
      });
      if (command.type === "text-preview-scroll") {
        runtimeRef.current?.setTextAreaPreviewScroll(command.targetId, {
          x: command.scrollX,
          y: command.scrollY,
        });
        invalidateInteraction();
        return;
      }
      onCommandRef.current(command);
      if (!focusMountedRangeTargetRef.current || !pointerRangeDispatchRef.current
        || (command.type !== "focus" && command.type !== "activate")
        || command.selectionAnchorId === undefined) return;
      const surface = surfaceRef.current;
      const node = frameRef.current?.tree.nodes.get(command.targetId);
      if (!surface || !node || node.disabled || !isVirtualMultiListItem(node)
        || !surface.contains(surface.ownerDocument.activeElement)) return;
      const target = [...surface.querySelectorAll<HTMLElement>('[role="option"][data-cell-semantic-id]')]
        .find((element) => element.dataset.cellSemanticId === command.targetId);
      if (!target || target === surface.ownerDocument.activeElement) return;
      focusSemanticTarget(target, true);
    },
  ));
  const focusRef = useRef(controller.focus);
  const eventsRef = useRef(new EventManager());
  const gesturesRef = useRef(controller.gestures);
  const pressRef = useRef(controller.press);
  const activationFeedbackRef = useRef(controller.feedback);
  const activationBlinkCountRef = useRef(resolvedFeedback.activationBlinkCount);
  const focusMountedRangeTargetRef = useRef(focusMountedRangeTarget);
  focusMountedRangeTargetRef.current = focusMountedRangeTarget;
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;
  const onAutoScrollRequestRef = useRef(onAutoScrollRequest);
  onAutoScrollRequestRef.current = onAutoScrollRequest;
  const inputModalityRef = useRef<"keyboard" | "pointer">("keyboard");
  const [inputModality, setInputModalityState] = useState<"keyboard" | "pointer">("keyboard");
  const setInputModality = useCallback((next: "keyboard" | "pointer") => {
    controller.setInputSource(next);
    inputModalityRef.current = next;
    setInputModalityState(next);
  }, [controller]);
  const surfaceFocus = useSurfaceFocus(surfaceRef);
  const focusVisible = surfaceFocus.active && inputModality === "keyboard";
  const runtimeActiveFocusId = surfaceFocus.active ? activeFocusId : null;
  const ownsFocus = surfaceFocus.ownsFocus;
  const focusedIdRef = useRef<WidgetId | null | undefined>(undefined);
  const lifetimeRef = useRef<object | null>(null);
  const projectionRef = useRef<Readonly<{
    children: ReactElement<RootProps>;
    focusedId: WidgetId | null;
    hoveredId: WidgetId | null;
    scrollbarHoverId: WidgetId | null;
    recentScrollId: WidgetId | null;
    tooltipTargetId: WidgetId | null;
    manipulatingIds: ReadonlySet<WidgetId>;
    pressActiveId: WidgetId | null;
    activationFlashId: WidgetId | null;
    activationFlashGroupId: string | null;
    theme: CellUiThemeInput | undefined;
    recipe: CellUiRecipe | undefined;
    presentation: CellUiPresentation | undefined;
    feedback: Partial<CellFeedbackConfig> | undefined;
    interactionRevision: number;
    animationTimeMs: number;
    activeFocusId: WidgetId | null;
    focusVisible: boolean;
    width: number;
    height: number;
    overlayWidth: number;
    overlayHeight: number;
  }> | null>(null);
  const textDragRef = useRef<Readonly<{
    targetId: WidgetId;
    anchor: number;
    pointerId: number;
  }> | null>(null);
  const rangeDragRef = useRef<Readonly<{
    anchor: CellPoint;
    pointerId: number;
  }> | null>(null);
  const linearDragRef = useRef<Readonly<{
    anchor: CellPoint;
    head: CellPoint;
    pointerId: number;
    active: boolean;
    clientX: number;
    clientY: number;
  }> | null>(null);
  const linearScrollFrameRef = useRef<number | null>(null);
  const stopLinearScroll = useCallback(() => {
    if (linearScrollFrameRef.current !== null) cancelAnimationFrame(linearScrollFrameRef.current);
    linearScrollFrameRef.current = null;
  }, []);
  useEffect(() => {
    const view = surfaceRef.current?.ownerDocument.defaultView;
    const cancel = () => {
      linearDragRef.current = null;
      stopLinearScroll();
    };
    view?.addEventListener("blur", cancel);
    return () => {
      view?.removeEventListener("blur", cancel);
      cancel();
    };
  }, [metrics, stopLinearScroll]);
  const cellRangePhase = (): CharDeskCellRangePhase =>
    rangeDragRef.current || linearDragRef.current?.active ? "selecting" : "resting";
  const reorderCandidateRef = useRef<Readonly<{ pointerId: number; sourceId: WidgetId }> | null>(null);
  const [reorderDrag, setReorderDrag] = useState<ReorderDrag | null>(null);
  const reorderDragRef = useRef(reorderDrag);
  useLayoutEffect(() => { reorderDragRef.current = reorderDrag; }, [reorderDrag]);
  const [recentScrollId, setRecentScrollId] = useState<WidgetId | null>(null);
  const scrollHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRecentScroll = useCallback(() => {
    if (scrollHideTimerRef.current !== null) clearTimeout(scrollHideTimerRef.current);
    scrollHideTimerRef.current = null;
    setRecentScrollId(null);
  }, []);
  const revealRecentScroll = useCallback((id: WidgetId) => {
    if (scrollHideTimerRef.current !== null) clearTimeout(scrollHideTimerRef.current);
    setRecentScrollId(id);
    scrollHideTimerRef.current = setTimeout(() => {
      scrollHideTimerRef.current = null;
      setRecentScrollId(null);
    }, 1200);
  }, []);
  useEffect(() => {
    window.addEventListener("blur", clearRecentScroll);
    return () => {
      window.removeEventListener("blur", clearRecentScroll);
      if (scrollHideTimerRef.current !== null) clearTimeout(scrollHideTimerRef.current);
    };
  }, [clearRecentScroll]);
  const [manipulatingIds, setManipulatingIds] = useState<ReadonlySet<WidgetId>>(() => new Set());
  const pressActiveId = controller.press.activeId;
  const activationFlashId = controller.feedback.activeId;
  const [fontPresentationRevision, setFontPresentationRevision] = useState(0);
  const [frame, setFrame] = useState<FrameSnapshot | null>(null);
  const hasAnimatedWidget = frame
    ? [...frame.tree.nodes.values()].some((node) =>
        frame.scene.entries.has(node.id) && (node.kind === "spinner" || node.progress?.value === null))
    : false;
  const animationClock = useCellAnimationClock({ playing: hasAnimatedWidget, fps: 60 });
  const animationTimeMs = hasAnimatedWidget ? animationClock.elapsedMs : 0;
  const pointerAppearance = usePointerAppearance(canvasRef, frame, metrics, guardCells, scenePointForClient);
  const hoveredId = activationFeedbackRef.current.settling
    ? null
    : pointerAppearance.hoveredId;
  const onHoverChangeRef = useRef(onHoverChange);
  onHoverChangeRef.current = onHoverChange;
  useEffect(() => {
    if (inputModality === "pointer") onHoverChangeRef.current?.(hoveredId);
  }, [hoveredId, inputModality]);
  const availableTooltipTargets = new Set(
    [...(frame?.tree.nodes.values() ?? [])].flatMap((node) =>
      node.kind === "tooltip" && node.tooltipTargetId ? [node.tooltipTargetId] : []),
  );
  const logicalFocusedId = frame?.semantics.focusedId ?? focusedId ?? null;
  const tooltip = useCellTooltipTarget(
    hoveredId && availableTooltipTargets.has(hoveredId) ? hoveredId : null,
    logicalFocusedId && availableTooltipTargets.has(logicalFocusedId) ? logicalFocusedId : null,
    focusVisible,
    pressActiveId,
  );
  const tooltipTargetId = tooltip.targetId;
  const focusOwnsTooltip = focusVisible && logicalFocusedId === tooltipTargetId;
  useEffect(() => {
    if (!tooltipTargetId) return;
    const dismiss = () => tooltip.dismiss();
    if (!focusOwnsTooltip) window.addEventListener("scroll", dismiss, true);
    window.addEventListener("blur", dismiss);
    return () => {
      if (!focusOwnsTooltip) window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("blur", dismiss);
    };
  }, [focusOwnsTooltip, tooltipTargetId]);
  useLayoutEffect(() => {
    const current = frameRef.current;
    if (current && inputModality === "pointer") controller.setHovered(current, hoveredId);
  }, [controller, hoveredId, inputModality]);
  const syncManipulatingIds = useCallback(() => {
    const next = gesturesRef.current.manipulatingIds;
    setManipulatingIds((current) => sameWidgetIdSet(current, next) ? current : next);
  }, []);

  const cancelActivationFeedback = useCallback(() => {
    if (controller.cancel()) invalidateInteraction();
  }, [controller, invalidateInteraction]);

  useEffect(() => {
    if (activationBlinkCountRef.current === resolvedFeedback.activationBlinkCount) return;
    activationBlinkCountRef.current = resolvedFeedback.activationBlinkCount;
    controller.settle();
  }, [controller, resolvedFeedback.activationBlinkCount]);

  const confirmationThemeRef = useRef(resolvedTheme);
  const confirmationPaletteRef = useRef(palette);
  useLayoutEffect(() => {
    if (!sameWidgetValue(confirmationThemeRef.current, resolvedTheme)
      || !sameWidgetValue(confirmationPaletteRef.current, palette)) controller.settle();
    confirmationThemeRef.current = resolvedTheme;
    confirmationPaletteRef.current = palette;
  }, [controller, resolvedTheme, palette]);

  useEffect(() => {
    const deactivate = () => controller.deactivate();
    const visibility = () => { if (document.hidden) deactivate(); };
    window.addEventListener("blur", deactivate);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", deactivate);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [controller]);

  useEffect(() => {
    const token = {};
    lifetimeRef.current = token;
    return () => {
      queueMicrotask(() => {
        if (lifetimeRef.current !== token) return;
        runtimeRef.current?.dispose();
        runtimeRef.current = null;
      });
    };
  }, []);

  useEffect(() => () => {
    cursorPresenterRef.current?.dispose();
    cursorPresenterRef.current = null;
    controller.cancelSliderPointers();
    controller.cancel();
  }, [controller]);

  useLayoutEffect(() => {
    const previousProjection = projectionRef.current;
    if (
      previousProjection?.children === children
      && previousProjection.focusedId === focusedId
      && previousProjection.hoveredId === hoveredId
      && previousProjection.scrollbarHoverId === pointerAppearance.scrollbarHoverId
      && previousProjection.recentScrollId === recentScrollId
      && previousProjection.tooltipTargetId === tooltipTargetId
      && previousProjection.manipulatingIds === manipulatingIds
      && previousProjection.pressActiveId === pressActiveId
      && previousProjection.activationFlashId === activationFlashId
      && previousProjection.activationFlashGroupId === (controller.renderState.activationFlashGroupId ?? null)
      && previousProjection.theme === theme
      && previousProjection.recipe === recipe
      && previousProjection.presentation === presentation
      && previousProjection.feedback === feedback
      && previousProjection.interactionRevision === interactionRevision
      && previousProjection.animationTimeMs === animationTimeMs
      && previousProjection.activeFocusId === runtimeActiveFocusId
      && previousProjection.focusVisible === focusVisible
      && previousProjection.width === viewport.width
      && previousProjection.height === viewport.height
      && previousProjection.overlayWidth === overlayViewport.width
      && previousProjection.overlayHeight === overlayViewport.height
    ) return;

    let runtime = runtimeRef.current;
    if (!runtime) {
      runtime = new CellUiRuntime({ viewport, overlayViewport, theme, recipe, presentation, feedback });
      runtimeRef.current = runtime;
    } else {
      runtime.resize(viewport, overlayViewport);
      runtime.setTheme(theme);
      runtime.setRecipe(recipe);
      runtime.setPresentation(presentation);
      runtime.setFeedback(feedback);
    }
    const focusedChanged = focusedIdRef.current !== focusedId;
    const next = runtime.render(children, {
      ...controller.renderState,
      hoveredId,
      visibleScrollbarIds: new Set([pointerAppearance.scrollbarHoverId, recentScrollId].filter(
        (id): id is WidgetId => id !== null)),
      tooltipTargetId,
      animationTimeMs,
      colors: { color: palette.color, backgroundColor: palette.background },
      activeFocusId: runtimeActiveFocusId,
      focusVisible,
      resolveFocusedId: (tree) => {
        focusRef.current.sync(tree, focusedChanged ? focusedId : undefined);
        if (!focusRef.current.focusedId && focusedId && tree.nodes.has(focusedId)) {
          focusRef.current.sync(tree, focusedId);
        }
        return focusRef.current.focusedId;
      },
    });
    const invalidCaptures = eventsRef.current.sync(next);
    const pressChanged = controller.reconcilePointerTargets(next, invalidCaptures, (pointerId, drag) => {
      eventsRef.current.cancel(pointerId);
      emitSceneDrag(drag);
      const surface = surfaceRef.current;
      if (surface?.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId);
    });
    syncManipulatingIds();
    const feedbackChanged = controller.sync(next);
    if (feedbackChanged) controller.flush();
    if (pressChanged || feedbackChanged || controller.press.activeId !== pressActiveId) invalidateInteraction();
    focusedIdRef.current = focusedId;
    for (const command of [...textViewportCommands(next), ...scrollViewportCommands(next)]) onCommand(command);
    if (focusedChanged && focusedId) {
      const reveal = revealCommandForTarget(next, focusedId);
      if (reveal) onCommand(reveal);
    }
    frameRef.current = next;
    projectionRef.current = {
      children,
      focusedId,
      hoveredId,
      scrollbarHoverId: pointerAppearance.scrollbarHoverId,
      recentScrollId,
      tooltipTargetId,
      manipulatingIds,
      pressActiveId,
      activationFlashId,
      activationFlashGroupId: controller.renderState.activationFlashGroupId ?? null,
      theme,
      recipe,
      presentation,
      feedback,
      interactionRevision,
      animationTimeMs,
      activeFocusId: runtimeActiveFocusId,
      focusVisible,
      width: viewport.width,
      height: viewport.height,
      overlayWidth: overlayViewport.width,
      overlayHeight: overlayViewport.height,
    };
    setFrame(next);
  }, [controller, palette.color, palette.background, activationFlashId, animationTimeMs, children, focusedId, focusVisible, hoveredId, pointerAppearance.scrollbarHoverId, recentScrollId, tooltipTargetId, interactionRevision, invalidateInteraction, manipulatingIds, onCommand, overlayViewport, pressActiveId, recipe, presentation, runtimeActiveFocusId, syncManipulatingIds, theme, feedback, viewport]);

  const presentationWindowRef = useRef<CellRect | null>(null);
  const presentCurrentFrame = (current: FrameSnapshot, force = true): void => {
    const canvas = canvasRef.current;
    const surface = surfaceRef.current;
    if (!canvas || !surface) return;
    const window = resolveCellPresentationWindow(surface, viewport, metrics, presentationWindowRef.current);
    const previous = presentationWindowRef.current;
    if (!force && (window === previous || (window && previous
      && window.y === previous.y && window.height === previous.height
      && window.width === previous.width))) return;
    presentationWindowRef.current = window;
    if (!sameWidgetValue(presentationMetricsRef.current, metrics)) {
      const pointerIds = new Set(gesturesRef.current.sync(() => false));
      if (rangeDragRef.current) pointerIds.add(rangeDragRef.current.pointerId);
      if (linearDragRef.current) pointerIds.add(linearDragRef.current.pointerId);
      if (textDragRef.current) pointerIds.add(textDragRef.current.pointerId);
      rangeDragRef.current = null;
      linearDragRef.current = null;
      stopLinearScroll();
      textDragRef.current = null;
      const previousPress = pressRef.current.activeId;
      for (const id of pointerIds) {
        controller.cancelSliderPointer(id);
        eventsRef.current.cancel(id);
        pressRef.current.cancelPointer(id);
        if (surfaceRef.current?.hasPointerCapture(id)) surfaceRef.current.releasePointerCapture(id);
      }
      if (pressRef.current.activeId !== previousPress) invalidateInteraction();
      syncManipulatingIds();
    }
    const cursor = cursorPresenterRef.current ??= new CellCursorPresenter(canvas);
    const geometry = createCellSurfaceGeometryTransform({
      surface,
      viewport,
      overlayViewport: resolvedOverlayViewport,
      metrics,
      guardCells,
    });
    presentFrameWithCursor(
      cursor,
      canvas,
      current,
      metrics,
      palette,
      cellRange,
      cellRangePhase(),
      resolvedTheme,
      fontProfile,
      reorderDrag,
      hostedSurface(),
      window ?? undefined,
      guardCells,
      geometry,
    );
    canvas.style.top = `${(window?.y ?? 0) * metrics.cellHeight}px`;
    const bounds = props.baseCutout && current.scene.entries.get(props.baseCutout.id)?.contentClip;
    const hole = bounds && geometry.sceneToBaseCanvasRect(bounds, window?.y);
    canvas.style.clipPath = hole
      ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${hole.left}px ${hole.top}px, ${hole.right}px ${hole.top}px, ${hole.right}px ${hole.bottom}px, ${hole.left}px ${hole.bottom}px, ${hole.left}px ${hole.top}px)`
      : "";
    let allPlanesPresented = true;
    for (const plane of current.overlayPlanes) {
      const overlayCanvas = canvasRef.overlay(plane.rootId);
      if (!overlayCanvas) { allPlanesPresented = false; continue; }
      const visible = plane.bounds;
      if (visible.width <= 0 || visible.height <= 0) {
        overlayCanvas.style.display = "none";
        overlayCanvas.width = 0;
        overlayCanvas.height = 0;
        continue;
      }
      overlayCanvas.style.display = "block";
      const overlayWidth = current.overlayBuffer.width * metrics.cellWidth;
      const overlayHeight = current.overlayBuffer.height * metrics.cellHeight;
      overlayCanvas.style.width = `${overlayWidth}px`;
      overlayCanvas.style.height = `${overlayHeight}px`;
      overlayCanvas.style.clipPath = geometry.overlayPlaneClipPath(plane.bounds);
      presentFrame(
        overlayCanvas,
        current,
        metrics,
        palette,
        cellRange,
        cellRangePhase(),
        resolvedTheme,
        fontProfile,
        {
          buffer: current.overlayBuffer,
          viewport: plane.bounds,
          window: undefined,
          transparent: true,
          guardCells: 0,
        }
      );
      overlayCanvas.style.left = `${guardCells * metrics.cellWidth}px`;
      overlayCanvas.style.top = `${guardCells * metrics.cellHeight}px`;
    }
    presentationMetricsRef.current = metrics;
    surfaceRef.current?.dispatchEvent(new Event("cell-surface-geometry-change", { bubbles: true }));
    if (allPlanesPresented) controller.presented(current.confirmation);
  };
  const presentCurrentRef = useRef(presentCurrentFrame);
  presentCurrentRef.current = presentCurrentFrame;
  useLayoutEffect(() => {
    if (!frame || frameRef.current !== frame) return;
    presentCurrentRef.current(frame);
  }, [controller, canvasRef, props.baseCutout?.id, cellRange, fontProfile, frame, metrics, palette, reorderDrag, resolvedTheme, stopLinearScroll, syncManipulatingIds]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const view = surface?.ownerDocument.defaultView;
    if (!surface || !view) return;
    let pending = 0;
    const schedule = () => {
      if (pending) return;
      pending = view.requestAnimationFrame(() => {
        pending = 0;
        const current = frameRef.current;
        if (current) presentCurrentRef.current(current, false);
      });
    };
    const coverScrolledRows = () => {
      const current = frameRef.current;
      if (current) presentCurrentRef.current(current, false);
    };
    surface.ownerDocument.addEventListener("scroll", coverScrolledRows, true);
    view.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(surface);
    for (let ancestor = surface.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const overflow = view.getComputedStyle(ancestor).overflowY;
      if (overflow === "auto" || overflow === "scroll" || overflow === "hidden" || overflow === "clip") {
        observer?.observe(ancestor);
      }
    }
    return () => {
      if (pending) view.cancelAnimationFrame(pending);
      surface.ownerDocument.removeEventListener("scroll", coverScrolledRows, true);
      view.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const current = frameRef.current;
      if (!current) return;
      const windowHeight = presentationWindowRef.current?.height ?? viewport.height;
      const width = (viewport.width + 2 * guardCells) * metrics.cellWidth;
      const height = (windowHeight + 2 * guardCells) * metrics.cellHeight;
      if (canvas.style.width !== `${width}px` || canvas.style.height !== `${height}px`) {
        presentCurrentRef.current(current);
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvasRef, metrics, viewport]);

  const fontPresentRef = useRef<() => void>(() => undefined);
  const scheduleFontPresentRef = useRef<() => void>(() => undefined);
  const requestedFontsRef = useRef(new Set<string>());
  useLayoutEffect(() => {
    fontPresentRef.current = () => {
      const current = frameRef.current;
      if (current) {
        presentCurrentRef.current(current);
        setFontPresentationRevision((revision) => revision + 1);
      }
    };
  }, [canvasRef, metrics, palette, cellRange, resolvedTheme, fontProfile]);
  useEffect(() => {
    requestedFontsRef.current.clear();
  }, [fontProfile]);
  useEffect(() => {
    if (!frame || !document.fonts) return;
    const samples: { grapheme: string; bold: boolean; italic: boolean }[] = [];
    for (let y = 0; y < frame.buffer.height; y++) {
      for (let x = 0; x < frame.buffer.width; x++) {
        const cell = frame.buffer.get(x, y);
        if (!cell || cell.continuation || !cell.text.trim()) continue;
        const bold = !!cell.style.bold;
        const italic = !!cell.style.italic;
        const key = `${bold}:${italic}:${cell.text}`;
        if (requestedFontsRef.current.has(key)) continue;
        requestedFontsRef.current.add(key);
        samples.push({ grapheme: cell.text, bold, italic });
      }
    }
    if (!samples.length) return;
    void loadCharDeskCanvasFonts(samples, {
      metrics,
      ...(fontProfile ? { fontProfile } : {}),
    }).then(() => {
      scheduleFontPresentRef.current();
    });
  }, [fontProfile, frame, metrics]);

  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts) return;
    let active = true;
    let pending: number | null = null;
    const schedule = () => {
      if (!active || pending !== null) return;
      pending = requestAnimationFrame(() => {
        pending = null;
        if (active) fontPresentRef.current();
      });
    };
    scheduleFontPresentRef.current = schedule;
    fonts.addEventListener("loadingdone", schedule);
    void fonts.ready.then(schedule, () => undefined);
    return () => {
      active = false;
      fonts.removeEventListener("loadingdone", schedule);
      if (pending !== null) cancelAnimationFrame(pending);
    };
  }, []);

  useLayoutEffect(() => {
    const surface = surfaceRef.current as CellProbeHost | null;
    if (!surface || !probeId || !frame) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const snapshot: CellProbeSnapshot = {
      ...captureCellProbe(frame, { probeId }),
      presentation: {
        ...captureCellProbePresentation(frame, canvas, metrics, fontProfile),
        measurement: { source: fontMetrics.source, ready: fontMetrics.ready },
        ...(auditFonts ? { fontAudit } : {}),
      },
    };
    surface[CELL_SURFACE_PROBE_PROPERTY] = snapshot;
    const subprobes: CellProbeHost[] = [];
    for (const semantic of frame.semantics.nodes.values()) {
      if (!semantic.probeId) continue;
      const region = frame.scene.entries.get(semantic.id)?.layoutBounds;
      const target = [...surface.querySelectorAll<CellProbeHost>("[data-cell-semantic-id]")]
        .find((element) => element.dataset.cellSemanticId === semantic.id);
      if (!region || !target) continue;
      const captured = captureCellProbe(frame, { region, probeId: semantic.probeId });
      let scopeId = frame.tree.nodes.get(semantic.id)?.parentId ?? null;
      while (scopeId && !frame.tree.nodes.get(scopeId)?.overlayScope) {
        scopeId = frame.tree.nodes.get(scopeId)?.parentId ?? null;
      }
      const scope = scopeId ? frame.scene.entries.get(scopeId)?.contentBounds : null;
      target[CELL_SURFACE_PROBE_PROPERTY] = {
        ...captured,
        region: { x: 0, y: 0, width: region.width, height: region.height },
        viewport: { width: region.width, height: region.height },
        overlayViewport: { width: scope?.width ?? region.width, height: scope?.height ?? region.height },
        cells: captured.cells.map((cell) => ({ ...cell, x: cell.x - region.x, y: cell.y - region.y })),
        overlays: captured.overlays.filter((overlay) => isDescendantOf(frame.tree, overlay.rootId, semantic.id))
          .map((overlay) => ({ ...overlay,
            bounds: { ...overlay.bounds, x: overlay.bounds.x - region.x, y: overlay.bounds.y - region.y },
            cells: overlay.cells.map((cell) => ({ ...cell, x: cell.x - region.x, y: cell.y - region.y })),
          })),
        presentation: snapshot.presentation,
      };
      target.dataset.cellProbeOrigin = `${region.x},${region.y}`;
      subprobes.push(target);
    }
    const capture = (options: CellProbeOptions): CellProbeSnapshot => ({
      ...captureCellProbe(frame, { ...options, probeId: options.probeId ?? probeId }),
      presentation: snapshot.presentation,
    });
    surface.__chardeskCaptureCellProbeV5 = capture;
    return () => {
      if (surface[CELL_SURFACE_PROBE_PROPERTY] === snapshot) {
        delete surface[CELL_SURFACE_PROBE_PROPERTY];
      }
      if (surface.__chardeskCaptureCellProbeV5 === capture) delete surface.__chardeskCaptureCellProbeV5;
      for (const target of subprobes) {
        delete target[CELL_SURFACE_PROBE_PROPERTY];
        delete target.dataset.cellProbeOrigin;
      }
    };
  }, [canvasRef, auditFonts, fontPresentationRevision, fontProfile, frame, metrics, probeId, fontMetrics, fontAudit]);

  useEffect(() => {
    if (!frame || !cellRange || !rangeEditable) return;
    const next = refreshCellRange(frame.buffer, cellRange);
    if (!equalCellRangeSnapshot(cellRange, next)) {
      dispatchCellRange(next ? { type: "set", snapshot: next } : { type: "clear" });
    }
  }, [cellRange, dispatchCellRange, frame, rangeEditable]);

  const outsideComboboxPressRef = useRef<{
    event: MouseEvent;
    input: HTMLElement;
    inputId: WidgetId;
    contentId: WidgetId;
  } | null>(null);
  const pendingComboboxExitRef = useRef<{
    focusout: globalThis.FocusEvent;
    inputId: WidgetId;
    contentId: WidgetId;
  } | null>(null);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const document = surface?.ownerDocument;
    const view = document?.defaultView;
    if (!surface || !document || !view) return;
    let expiration: number | undefined;
    const clearOutsideExit = () => {
      outsideComboboxPressRef.current = null;
      pendingComboboxExitRef.current = null;
    };
    const captureOutsidePress = (event: MouseEvent) => {
      clearOutsideExit();
      view.clearTimeout(expiration);
      if (!event.isTrusted || event.button !== 0 || !document.hasFocus()) return;
      const input = document.activeElement;
      const current = frameRef.current;
      if (!(input instanceof view.HTMLElement) || !surface.contains(input) || !current) return;
      const inputId = input.dataset.cellTextEditor;
      const inputNode = inputId ? current.tree.nodes.get(inputId) : undefined;
      if (!inputId || inputNode?.kind !== "combobox-input") return;
      const command = dismissCommandForFocusExit(current);
      const content = command ? current.tree.nodes.get(command.targetId) : undefined;
      if (content?.kind !== "combobox-content" || content.parentId !== inputNode.parentId) return;
      const path = event.composedPath();
      const target = path[0];
      if (!(target instanceof view.Element) || target.ownerDocument !== document || path.includes(surface)) return;
      const interactive = "a,area,button,input,select,textarea,label,summary,iframe,frame,object,embed,"
        + "audio[controls],video[controls],[tabindex],[contenteditable]:not([contenteditable=false]),"
        + "[data-cell-surface]";
      if (path.some((part) => canvasRef.owns(part)
        || (part instanceof view.Element && part.matches(interactive)))) return;
      outsideComboboxPressRef.current = { event, input, inputId, contentId: content.id };
      expiration = view.setTimeout(clearOutsideExit, 0);
    };
    const captureFocusout = (event: globalThis.FocusEvent) => {
      const press = outsideComboboxPressRef.current;
      if (!event.isTrusted || !press || press.input !== event.target) return;
      outsideComboboxPressRef.current = null;
      if (event.relatedTarget !== null || press.event.defaultPrevented || !document.hasFocus()
        || !surface.contains(press.input)) return;
      pendingComboboxExitRef.current = { focusout: event, inputId: press.inputId, contentId: press.contentId };
    };
    document.addEventListener("mousedown", captureOutsidePress, true);
    view.addEventListener("focusout", captureFocusout, true);
    return () => {
      document.removeEventListener("mousedown", captureOutsidePress, true);
      view.removeEventListener("focusout", captureFocusout, true);
      view.clearTimeout(expiration);
      clearOutsideExit();
    };
  }, [canvasRef]);

  const syncDomFocus = useCallback(() => {
    const surface = surfaceRef.current;
    const targetId = frame?.semantics.focusedId;
    if (!surface || !targetId) return;
    const pointerFocus = inputModalityRef.current === "pointer";
    const targetNode = frame.tree.nodes.get(targetId);
    if (pointerFocus && (!targetNode || !isVirtualMultiListItem(targetNode))) return;
    if (!ownsFocus() || pendingComboboxExitRef.current?.inputId === targetId) return;
    const active = document.activeElement;
    const semanticTarget = [...surface.querySelectorAll<HTMLElement>("[data-cell-semantic-id]")]
      .find((element) => element.dataset.cellSemanticId === targetId);
    const textTarget = [...surface.querySelectorAll<HTMLTextAreaElement>("textarea[data-cell-text-editor]")]
      .find((textarea) => textarea.dataset.cellTextEditor === targetId);
    const target = textTarget ?? semanticTarget;
    if (!target || target === active) return;
    focusSemanticTarget(target, pointerFocus);
  }, [focusSemanticTarget, frame, ownsFocus]);

  useLayoutEffect(syncDomFocus, [syncDomFocus]);

  const dispatch = useCallback((command: WidgetCommand | null, options?: CellCommandOptions) => {
    const current = frameRef.current;
    emitDebugTrace({
      type: "command",
      commandType: command?.type ?? "none",
      targetId: command && "targetId" in command ? command.targetId : undefined,
      frameRevision: current?.revision ?? null,
    });
    if (command?.type === "scroll" || command?.type === "text-preview-scroll") {
      revealRecentScroll(command.targetId);
    }
    if (current) controller.commit(command, current, resolvedFeedback.activationBlinkCount, options);
  }, [controller, resolvedFeedback.activationBlinkCount, revealRecentScroll]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const wheel = (event: WheelEvent) => {
      const current = frameRef.current;
      if (!current || event.ctrlKey || !canvasRef.owns(event.target)) return;
      const result = resolveWheelInput(current, {
        type: "wheel",
        point: scenePointForClient(event) ?? pxToCellPoint(event, surface.getBoundingClientRect(), metrics, guardCells),
        deltaX: event.deltaX,
        deltaY: event.deltaY,
      });
      if (result.consumed) event.preventDefault();
      dispatch(result.command);
    };
    surface.addEventListener("wheel", wheel, { passive: false });
    return () => surface.removeEventListener("wheel", wheel);
  }, [canvasRef, dispatch, frame, metrics]);

  const setCellRange = (anchor: CellPoint, head: CellPoint, shape: "rectangle" | "linear" = "rectangle") => {
    if (!frame || !rangeEditable) return;
    const snapshot = shape === "linear"
      ? createCellLinearRangeSnapshot(frame.buffer, anchor, head)
      : createCellRangeSnapshot(frame.buffer, anchor, head);
    dispatchCellRange(snapshot ? { type: "set", snapshot } : { type: "clear" });
  };

  const scheduleLinearScroll = () => {
    if (linearScrollFrameRef.current !== null) return;
    const tick = () => {
      linearScrollFrameRef.current = null;
      const drag = linearDragRef.current;
      const canvas = canvasRef.current;
      const surface = surfaceRef.current;
      const current = frameRef.current;
      if (!drag?.active || !canvas || !surface || !current || !canvas.ownerDocument.hasFocus()) return;
      const bounds = surface.getBoundingClientRect();
      const view = canvas.ownerDocument.defaultView;
      if (!view || drag.clientX < bounds.left || drag.clientX >= bounds.right) return;
      const edge = 48;
      const atTop = drag.clientY < edge && bounds.top < edge;
      const atBottom = drag.clientY > view.innerHeight - edge && bounds.bottom > view.innerHeight - edge;
      if (!atTop && !atBottom) return;
      const proximity = atTop ? edge - drag.clientY : drag.clientY - (view.innerHeight - edge);
      const speed = Math.ceil(2 + 18 * Math.min(1, proximity / edge) ** 2);
      const before = view.scrollY;
      view.scrollBy({ top: (atTop ? -1 : 1) * speed, behavior: "instant" });
      if (view.scrollY === before) return;
      const point = scenePointForClient(drag);
      if (!point) return;
      if (point.x !== drag.head.x || point.y !== drag.head.y) {
        linearDragRef.current = { ...drag, head: point };
        const snapshot = createCellLinearRangeSnapshot(current.buffer, drag.anchor, point);
        if (snapshot) dispatchCellRange({ type: "set", snapshot });
      }
      linearScrollFrameRef.current = requestAnimationFrame(tick);
    };
    linearScrollFrameRef.current = requestAnimationFrame(tick);
  };

  const emitSceneDrag = (event: CellDragEvent | null) => {
    if (event) onDragStateChangeRef.current?.(event);
  };

  const applyGestureSignals = (
    current: FrameSnapshot,
    signals: readonly GestureSignal[],
    shift = false,
  ) => {
    for (const signal of signals) {
      emitDebugTrace({
        type: "gesture",
        phase: signal.phase,
        pointerId: signal.pointerId,
        targetId: signal.targetId,
        point: { ...signal.point },
        frameRevision: current.revision,
      });
      const drag = controller.updateSceneDrag(current, signal);
      if (drag?.type === "start") {
        eventsRef.current.captureDrag(current, signal.pointerId, signal.targetId, signal.point);
      }
      emitSceneDrag(drag);
      if (onAutoScrollRequestRef.current) {
        const request = sceneDragAutoScrollRequest(current, drag);
        if (request) onAutoScrollRequestRef.current?.(request);
      }
      if (signal.kind === "drag" && current.tree.nodes.get(signal.targetId)?.kind === "list-item"
        && current.tree.nodes.get(signal.targetId)?.reorderable) {
        if (signal.phase === "start" || signal.phase === "update") {
          const candidate = reorderCandidateRef.current;
          if (candidate?.pointerId === signal.pointerId && candidate.sourceId === signal.targetId) {
            setReorderDrag({ pointerId: signal.pointerId, sourceId: signal.targetId,
              point: signal.precisePoint ?? signal.point });
          }
        } else setReorderDrag(null);
      }
      const command = commandForGestureSignal(current, signal, focusRef.current, shift);
      if (shift && signal.kind === "tap" && signal.phase === "end") {
        const previous = pointerRangeDispatchRef.current;
        pointerRangeDispatchRef.current = true;
        try { dispatch(command); }
        finally { pointerRangeDispatchRef.current = previous; }
      } else dispatch(command);
    }
  };

  const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
    const { pointerId, currentTarget } = event;
    controller.cancelSliderPointer(pointerId);
    eventsRef.current.cancel(pointerId);
    gesturesRef.current.cancel(pointerId);
    emitSceneDrag(controller.cancelSceneDrag(pointerId));
    if (reorderCandidateRef.current?.pointerId === pointerId) reorderCandidateRef.current = null;
    setReorderDrag((current) => current?.pointerId === pointerId ? null : current);
    syncManipulatingIds();
    if (pressRef.current.cancelPointer(pointerId)) invalidateInteraction();
    if (rangeDragRef.current?.pointerId === pointerId) rangeDragRef.current = null;
    if (linearDragRef.current?.pointerId === pointerId) linearDragRef.current = null;
    stopLinearScroll();
    if (textDragRef.current?.pointerId === pointerId) textDragRef.current = null;
    if (currentTarget.hasPointerCapture(pointerId)) currentTarget.releasePointerCapture(pointerId);
  };

  const focusTextarea = (targetId: WidgetId) => {
    const textareas = canvasRef.current?.parentElement?.querySelectorAll<HTMLTextAreaElement>(
      "textarea[data-cell-text-editor]"
    );
    [...(textareas ?? [])]
      .find((textarea) => textarea.dataset.cellTextEditor === targetId)
      ?.focus({ preventScroll: true });
  };

  const adoptTextAreaPreviewScroll = (current: FrameSnapshot, targetId: WidgetId) => {
    const node = current.tree.nodes.get(targetId);
    if (node?.kind !== "text-area" || node.focusActive || !node.textEditor) return;
    dispatch({
      type: "text",
      targetId,
      command: { type: "set-scroll", x: node.textEditor.scrollX, y: node.textEditor.scrollY },
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    setInputModality("keyboard");
    const input = keyInputFromKeyboardEvent(event.nativeEvent);
    const cancelledDrag = controller.cancelSceneDragFromKey(input);
    if (cancelledDrag) {
      emitSceneDrag(cancelledDrag);
      const { pointerId } = cancelledDrag.state;
      if (pointerId !== null) {
        eventsRef.current.cancel(pointerId);
        if (event.currentTarget.hasPointerCapture(pointerId)) event.currentTarget.releasePointerCapture(pointerId);
      }
      syncManipulatingIds();
      event.preventDefault();
      return;
    }
    if (isCellKeyPress(input, "Escape") && tooltipTargetId) {
      tooltip.dismiss();
      event.preventDefault();
      return;
    }
    if (activationFeedbackRef.current.settling) {
      if (isCellKeyPress(input, "Tab")) return;
      if (isCellKeyPress(input, "Escape") && frame) {
        controller.key(frame, input, resolvedFeedback.activationBlinkCount);
      }
      event.preventDefault();
      return;
    }
    if (isCellKeyPress(input, "Escape") && cellRange && rangeEditable) {
      event.preventDefault();
      dispatchCellRange({ type: "clear" });
      return;
    }
    if (
      !frame
      || (event.target instanceof HTMLTextAreaElement && event.key !== "Escape"
        && !(event.key === "Tab" && frame.tree.nodes.get(topFocusScopeId(frame.tree) ?? "")?.dialog))
    ) return;
    if (controller.key(frame, input, resolvedFeedback.activationBlinkCount)) event.preventDefault();
  };

  const onSurfaceBlur = (event: FocusEvent<HTMLDivElement>) => {
    surfaceFocus.leave(event);
    const surface = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && surface.contains(relatedTarget)) return;
    const cancelTransientFeedback = () => {
      const drag = controller.cancelSceneDrag();
      emitSceneDrag(drag);
      const pointerIds = gesturesRef.current.sync(() => false);
      const dragPointerId = drag?.state.pointerId;
      for (const pointerId of dragPointerId != null ? [...pointerIds, dragPointerId] : pointerIds) {
        controller.cancelSliderPointer(pointerId);
        eventsRef.current.cancel(pointerId);
        if (surface.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId);
      }
      rangeDragRef.current = null;
      linearDragRef.current = null;
      stopLinearScroll();
      textDragRef.current = null;
      reorderCandidateRef.current = null;
      setReorderDrag(null);
      syncManipulatingIds();
      if (pressRef.current.cancel()) invalidateInteraction();
      cancelActivationFeedback();
    };
    const confirmExit = (outsideComboboxContentId?: WidgetId) => {
      tooltip.dismiss();
      setActiveFocusId(null);
      cancelTransientFeedback();
      const current = frameRef.current;
      if (current) {
        const command = dismissCommandForFocusExit(current);
        if (outsideComboboxContentId === undefined) dispatch(command);
        else if (command?.type === "dismiss" && command.targetId === outsideComboboxContentId) {
          dispatch({ ...command, source: "outside-combobox-blank" });
        }
      }
      if (cellRange && rangeEditable) dispatchCellRange({ type: "clear" });
    };
    if (relatedTarget) {
      confirmExit();
      return;
    }
    if (!surface.ownerDocument.hasFocus()) {
      cancelTransientFeedback();
      return;
    }
    const pendingExit = pendingComboboxExitRef.current;
    const outsideCombobox = pendingExit?.focusout === event.nativeEvent ? pendingExit : null;
    queueMicrotask(() => {
      if (outsideCombobox && pendingComboboxExitRef.current !== outsideCombobox) return;
      if (outsideCombobox) pendingComboboxExitRef.current = null;
      const document = surface.ownerDocument;
      if (!surface.isConnected || !document.hasFocus() || surface.contains(document.activeElement)) return;
      if (outsideCombobox) {
        const current = frameRef.current;
        if (!current || dismissCommandForFocusExit(current)?.targetId !== outsideCombobox.contentId) return;
      }
      confirmExit(outsideCombobox?.contentId);
    });
  };

  const renderGeometry = surfaceRef.current ? createCellSurfaceGeometryTransform({
    surface: surfaceRef.current,
    viewport,
    overlayViewport: resolvedOverlayViewport,
    metrics,
    guardCells,
  }) : null;

  const cutout = props.baseCutout && frame?.scene.entries.get(props.baseCutout.id)?.contentClip;
  const onBounds = props.baseCutout?.onBounds;
  const { x, y, width, height } = cutout ?? {};
  useLayoutEffect(() => {
    if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
      onBounds?.({ x, y, width, height });
    }
  }, [onBounds, x, y, width, height]);
  return (
    <div
      ref={surfaceRef}
      className={className}
      data-cell-surface=""
      tabIndex={0}
      aria-label={label}
      data-cell-probe={probeId}
      data-cell-range={cellRange
        ? `${cellRange.bounds.x},${cellRange.bounds.y},${cellRange.bounds.width},${cellRange.bounds.height}`
        : undefined}
      data-cell-focused={frame?.semantics.focusedId ?? undefined}
      data-cell-active-focus={frame
        ? [...frame.tree.nodes.values()].find((node) => node.focusActive)?.id
        : undefined}
      data-cell-hovered={hoveredId ?? undefined}
      data-cell-manipulating={manipulatingIds.size > 0 || undefined}
      data-cell-press-active={pressActiveId ?? undefined}
      data-cell-activation-flash={activationFlashId ?? undefined}
      data-cell-confirmation-session={frame?.confirmation?.sessionId}
      data-cell-confirmation-phase={frame?.confirmation?.phase}
      data-cell-overlay-count={frame?.overlayPlanes.length || undefined}
      data-cell-overlay-overflow={overlayOverflow}
      data-cell-overlay-viewport={`${overlayViewport.width}x${overlayViewport.height}`}
      data-cell-focus-visible={frame?.semantics.focusedId
        && frame.tree.nodes.get(frame.semantics.focusedId)?.focusVisible
        ? true
        : undefined}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        tooltip.dismiss();
        pointerAppearance.suspend();
        if (event.button !== 0) return;
        setInputModality("pointer");
        if (!frame) return;
        const point = scenePointForClient(event);
        if (!point) return;
        emitDebugTrace({
          type: "pointer",
          phase: "down",
          pointerId: event.pointerId,
          point: { ...point },
          frameRevision: frame.revision,
        });
        if (!canvasRef.owns(event.target)) {
          const textarea = event.target instanceof HTMLTextAreaElement ? event.target : null;
          const editorId = textarea?.dataset.cellTextEditor;
          if (!editorId || editorId !== hitTest(frame.scene, point)[0]) return;
          event.preventDefault();
        }
        if (controller.interceptPointer(frame, point)) {
          const command = commandForInput(
            { type: "pointer", phase: "down", point, button: event.button },
            frame,
            focusRef.current
          );
          if (command?.type === "dismiss") dispatch(command);
          event.preventDefault();
          focusFromPointer(event.currentTarget);
          return;
        }
        cancelActivationFeedback();
        if (isCellRangePointerChord(event) && rangeEditable) {
          event.preventDefault();
          rangeDragRef.current = { anchor: point, pointerId: event.pointerId };
          linearDragRef.current = null;
          stopLinearScroll();
          textDragRef.current = null;
          tryCapturePointer(event.currentTarget, event.pointerId);
          setCellRange(point, point);
          focusFromPointer(event.currentTarget);
          return;
        }
        if (cellRange && rangeEditable) dispatchCellRange({ type: "clear" });
        const immediate = commandForInput(
          { type: "pointer", phase: "down", point, button: event.button },
          frame,
          focusRef.current
        );
        if (immediate?.type === "dismiss" || immediate?.type === "set-expanded") {
          dispatch(immediate);
          const target = frame.tree.nodes.get(immediate.targetId);
          if (target?.kind === "combobox-input") focusTextarea(target.id);
          else focusFromPointer(event.currentTarget);
          return;
        }
        const editor = textEditorAtPoint(frame, point);
        const textLayout = editor ? frame.textLayouts.get(editor.id) : undefined;
        const hitPart = hitTestCell(frame.scene, point)?.part;
        const onScrollbar = hitPart === "scrollbar-x" || hitPart === "scrollbar-y" || hitPart === "scrollbar-corner";
        if (editor && textLayout && !editor.disabled && !onScrollbar) {
          event.preventDefault();
          adoptTextAreaPreviewScroll(frame, editor.id);
          const contentClip = frame.scene.entries.get(editor.id)?.contentClip;
          if (contentClip && cellRectContainsPoint(contentClip, point)) {
            const offset = offsetAtCellPoint(textLayout, point);
            textDragRef.current = { targetId: editor.id, anchor: offset, pointerId: event.pointerId };
            tryCapturePointer(event.currentTarget, event.pointerId);
            dispatch({
              type: "text",
              targetId: editor.id,
              command: { type: "set-selection", anchor: offset },
            });
          } else {
            dispatch({ type: "focus", targetId: editor.id });
          }
          focusTextarea(editor.id);
          return;
        }
        if (immediate?.type === "focus") dispatch(immediate);
        const targetId = eventsRef.current.resolveTarget(frame, point, event.pointerId);
        const bounds = surfaceRef.current!.getBoundingClientRect();
        const precisePoint = scenePositionForClient(event) ?? pxToCellPosition(event, bounds, metrics, guardCells);
        const candidates = gestureCandidatesForFrame(frame, targetId ? getEventPath(frame.scene, targetId) : [], point, precisePoint);
        const canSelect = linearSelection && rangeEditable && event.pointerType === "mouse"
          && !candidates.some((candidate) => candidate.kind === "drag") && !onScrollbar
          && pressTargetAtPoint(frame, point) === null;
        linearDragRef.current = canSelect
          ? { anchor: point, head: point, pointerId: event.pointerId, active: false,
            clientX: event.clientX, clientY: event.clientY }
          : null;
        const reorderCandidate = candidates.find((candidate) => candidate.kind === "drag"
          && frame.tree.nodes.get(candidate.targetId)?.kind === "list-item"
          && frame.tree.nodes.get(candidate.targetId)?.reorderable);
        reorderCandidateRef.current = reorderCandidate
          ? { pointerId: event.pointerId, sourceId: reorderCandidate.targetId }
          : null;
        const handlers: CellEventHandlerMap = targetId && candidates.length > 0
          ? new Map([[targetId, { bubble: (cellEvent) => cellEvent.capturePointer() }]])
          : new Map();
        eventsRef.current.dispatch(frame, {
          type: "pointer-down",
          pointerId: event.pointerId,
          point,
          button: event.button,
        }, handlers);
        if (candidates.length > 0) {
          event.preventDefault();
          emitSceneDrag(controller.beginPointer(frame, event.pointerId, point, candidates, precisePoint));
          tryCapturePointer(event.currentTarget, event.pointerId);
        } else if (canSelect) tryCapturePointer(event.currentTarget, event.pointerId);
        if (editor && !editor.disabled && onScrollbar) {
          adoptTextAreaPreviewScroll(frame, editor.id);
          dispatch({ type: "focus", targetId: editor.id });
          focusTextarea(editor.id);
        } else {
          focusFromPointer(event.currentTarget);
        }
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === "mouse" && event.buttons === 0) setInputModality("pointer");
        pointerAppearance.move(event);
        const rangeDrag = rangeDragRef.current;
        const point = scenePointForClient(event);
        if (rangeDrag && rangeDrag.pointerId === event.pointerId && point) {
          setCellRange(rangeDrag.anchor, point);
          return;
        }
        const linearDrag = linearDragRef.current;
        if (linearDrag && linearDrag.pointerId === event.pointerId && point) {
          if (!linearDrag.active && point.x === linearDrag.anchor.x && point.y === linearDrag.anchor.y) return;
          if (!linearDrag.active) {
            eventsRef.current.cancel(event.pointerId);
            gesturesRef.current.cancel(event.pointerId);
            if (pressRef.current.cancelPointer(event.pointerId)) invalidateInteraction();
            syncManipulatingIds();
          }
          linearDragRef.current = { ...linearDrag, head: point, active: true,
            clientX: event.clientX, clientY: event.clientY };
          setCellRange(linearDrag.anchor, point, "linear");
          stopLinearScroll();
          scheduleLinearScroll();
          return;
        }
        const drag = textDragRef.current;
        if (!frame || !point) return;
        if (drag && drag.pointerId === event.pointerId) {
          const layout = frame.textLayouts.get(drag.targetId);
          if (!layout) return;
          dispatch({
            type: "text",
            targetId: drag.targetId,
            command: {
              type: "set-selection",
              anchor: drag.anchor,
              head: offsetAtCellPoint(layout, point),
            },
          });
          return;
        }
        if (!gesturesRef.current.has(event.pointerId)) return;
        eventsRef.current.dispatch(frame, {
          type: "pointer-move",
          pointerId: event.pointerId,
          point,
        });
        const bounds = surfaceRef.current!.getBoundingClientRect();
        const signals = controller.movePointer(frame, event.pointerId, point,
          scenePositionForClient(event) ?? pxToCellPosition(event, bounds, metrics, guardCells));
        applyGestureSignals(frame, signals);
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        const gesture = gesturesRef.current.has(event.pointerId);
        const point = scenePointForClient(event);
        try {
        if (gesture && frame && point) {
            emitDebugTrace({
              type: "pointer",
              phase: "up",
              pointerId: event.pointerId,
              point: { ...point },
              frameRevision: frame.revision,
            });
            eventsRef.current.dispatch(frame, {
              type: "pointer-up",
              pointerId: event.pointerId,
              point,
            });
            const bounds = surfaceRef.current!.getBoundingClientRect();
            const signals = controller.endPointer(frame, event.pointerId, point,
              scenePositionForClient(event) ?? pxToCellPosition(event, bounds, metrics, guardCells));
            applyGestureSignals(frame, signals, event.shiftKey);
          }
        } finally {
          finishPointer(event);
          pointerAppearance.resume(event);
        }
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && event.buttons === 0) setInputModality("pointer");
        pointerAppearance.move(event);
        const point = scenePointForClient(event);
        if (frame && point && pressRef.current.movePointer(frame, event.pointerId, point)) {
          invalidateInteraction();
        }
      }}
      onPointerLeave={(event) => {
        pointerAppearance.clear();
        const point = scenePointForClient(event);
        if (frame && point && pressRef.current.movePointer(frame, event.pointerId, point)) {
          invalidateInteraction();
        }
      }}
      onPointerCancel={(event) => { finishPointer(event); pointerAppearance.clear(); }}
      onLostPointerCapture={(event) => {
        const interrupted = eventsRef.current.capturedTarget(event.pointerId) !== null
          || gesturesRef.current.has(event.pointerId)
          || textDragRef.current?.pointerId === event.pointerId
          || rangeDragRef.current?.pointerId === event.pointerId
          || linearDragRef.current?.pointerId === event.pointerId;
        finishPointer(event);
        if (interrupted) pointerAppearance.clear();
      }}
      onCopy={(event: ClipboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || !frame || !cellRange) return;
        const current = refreshCellRange(frame.buffer, cellRange);
        if (!current) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", current.text);
        if (rangeEditable && !equalCellRangeSnapshot(cellRange, current)) {
          dispatchCellRange({ type: "set", snapshot: current });
        }
      }}
      onFocus={(event) => {
        const target = event.target;
        setActiveFocusId(target instanceof HTMLElement
          ? target.dataset.cellTextEditor ?? target.dataset.cellSemanticId ?? null
          : null);
        if (event.target === event.currentTarget && !pointerFocusRequestRef.current) setInputModality("keyboard");
        surfaceFocus.enter();
        if (event.target === event.currentTarget) syncDomFocus();
        if (!frame || focusRef.current.focusedId) return;
        const targetId = focusRef.current.first(frame.tree);
        if (targetId) dispatch({ type: "focus", targetId });
      }}
      onBlur={onSurfaceBlur}
      onWheelCapture={() => tooltip.dismiss()}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        if (event.key === "Escape" && tooltip.dismissedId
          && availableTooltipTargets.has(tooltip.dismissedId)) return;
        const input = keyInputFromKeyboardEvent(event.nativeEvent);
        if (event.defaultPrevented || !frame || (event.target instanceof HTMLTextAreaElement && event.key !== "Escape")) return;
        if (controller.key(frame, input, resolvedFeedback.activationBlinkCount)) event.preventDefault();
      }}
      style={{ position: "relative",
        width: (viewport.width + 2 * guardCells) * metrics.cellWidth,
        height: (viewport.height + 2 * guardCells) * metrics.cellHeight,
        overflow: overlayOverflow === "clip" ? "hidden" : "visible",
        outline: "none",
        pointerEvents: hostedSurface() || cutout ? "none" : undefined }}
    >
      <canvas
        ref={canvasRef}
        style={{ display: "block", position: "absolute", left: 0, top: 0,
          pointerEvents: cutout ? "auto" : undefined, cursor: pointerAppearance.cursor }}
        aria-hidden="true"
        data-cell-text={frame ? formatCellBuffer(frame.buffer, {
          region: frame.scene.viewport,
          trimEnd: true,
        }) : undefined}
      />
      {frame?.overlayPlanes.map((plane) => (
        <canvas
          key={plane.rootId}
          ref={(canvas) => {
            canvasRef.setOverlay(plane.rootId, canvas);
          }}
          aria-hidden="true"
          data-cell-overlay-root={plane.rootId}
          data-cell-text={formatCellBuffer(frame.overlayBuffer, {
            region: plane.bounds,
            trimEnd: true,
          })}
          style={{
            display: "block",
            position: "absolute",
            left: 0,
            top: 0,
            zIndex: plane.layer,
            cursor: pointerAppearance.cursor,
            pointerEvents: cutout ? "auto" : undefined,
            clipPath: renderGeometry?.overlayPlaneClipPath(plane.bounds),
          }}
        />
      ))}
      {frame && svgIcons && <CellSvgIconLayer frame={frame} metrics={metrics}
        icons={svgIcons} foreground={resolvedTheme.foreground}
        geometry={renderGeometry} />}
      {hostedSurface() && <div ref={registerHitRegion}
        data-cell-hit-region="" aria-hidden="true" style={{
        position: "absolute",
        left: guardCells * metrics.cellWidth,
        top: guardCells * metrics.cellHeight,
        width: viewport.width * metrics.cellWidth,
        height: viewport.height * metrics.cellHeight,
        pointerEvents: "auto",
        cursor: pointerAppearance.cursor,
      }} />}
      {frame && <CellFieldOutlets>
        <SemanticDom
          snapshot={frame.semantics}
          fieldNodes={frame.tree.nodes}
          renderSemanticNode={props.renderSemanticNode}
          probeState={{
            hoveredId,
            focusedId: frame.semantics.focusedId,
            activeFocusId: [...frame.tree.nodes.values()].find((node) => node.focusActive)?.id ?? null,
            pressActiveId,
            activationFlashId,
            activationFlashGroupId: controller.renderState.activationFlashGroupId ?? null,
            confirmationPhase: frame.confirmation?.phase ?? null,
            focusVisible: !!(frame.semantics.focusedId
              && frame.tree.nodes.get(frame.semantics.focusedId)?.focusVisible),
            manipulating: manipulatingIds.size > 0,
          }}
          onAction={(targetId, action) => {
            dispatch(commandForInput(
              { type: "semantic", targetId, action },
              frame,
              focusRef.current
            ));
          }}
          showFocus={() => {
            const pointerTarget = virtualListPointerFocusTargetRef.current;
            if (!pointerTarget || pointerTarget.ownerDocument.activeElement !== pointerTarget) {
              setInputModality("keyboard");
            }
          }}
        />
        <CellTextInputLayer
          frame={frame}
          metrics={metrics}
          guardCells={guardCells}
          geometry={renderGeometry}
          renderNativeTextarea={props.renderNativeTextarea}
          dispatch={dispatch}
          focusTarget={(targetId) => {
            if (focusRef.current.focusedId === targetId) return;
            if (frame.tree.nodes.get(targetId)?.kind === "combobox-input") {
              dispatch({ type: "focus", targetId });
              return;
            }
            dispatch(commandForInput({ type: "semantic", targetId, action: "focus" }, frame, focusRef.current));
          }}
        />
      </CellFieldOutlets>}
    </div>
  );
};
