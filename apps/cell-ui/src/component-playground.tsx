import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Box, Root, ScrollArea, Text, type CellUiPresentation, type WidgetCommand } from "@chardesk/cell-ui";
import { CELL_SURFACE_GUARD_CELLS, DEFAULT_CELL_UI_METRICS, useCellSelectState, type CellSelectState, type CellSurfaceProps, type CellSvgIcons } from "@chardesk/cell-ui/browser";
import { GallerySurface } from "./appearance";
import { renderGallerySelect } from "./gallery-component-recipes";
import { useDocumentScene } from "./document-scene";
import {
  MIN_SPLIT_COLUMNS,
  PLAYGROUND_CONTROL_COLUMNS,
  PLAYGROUND_ROWS,
  columnsForPixelWidth,
  resolveComponentPlaygroundLayout,
} from "./component-playground-layout";

const defaultComponentRecipe: NonNullable<CellSurfaceProps["recipe"]> = {};
const presentationSelectWidth = 15;

type ScopedControl = Readonly<{
  presentation: CellUiPresentation;
  node: ReactNode;
  select?: CellSelectState;
}>;
type PlaygroundControl = ReactNode | ScopedControl;
type PresentationValue<T> = T | ((presentation: CellUiPresentation) => T);
const isScopedControl = (control: PlaygroundControl): control is ScopedControl =>
  typeof control === "object" && control !== null && "presentation" in control && "node" in control;

export const richOnly = (node: ReactNode, select?: CellSelectState): ScopedControl => ({
  presentation: "rich", node, select,
});

export function ComponentPlayground({
  id,
  label,
  probeId,
  focusedId,
  onCommand,
  onHoverChange,
  onContextMenu,
  preview,
  svgIcons,
  renderSemanticNode,
  renderNativeTextarea,
  controls,
  previewMinColumns,
  controlsColumns,
  showConfig = true,
  modalScope = false,
  rows = PLAYGROUND_ROWS,
  presentation: controlledPresentation,
  onPresentationChange,
}: Readonly<{
  id: string;
  label: string;
  probeId: string;
  focusedId: string | null;
  onCommand: (command: WidgetCommand) => void;
  onHoverChange?: (targetId: string | null) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  preview: PresentationValue<ReactNode>;
  svgIcons?: CellSvgIcons;
  renderSemanticNode?: CellSurfaceProps["renderSemanticNode"];
  renderNativeTextarea?: CellSurfaceProps["renderNativeTextarea"];
  controls?: readonly PlaygroundControl[];
  previewMinColumns: number;
  controlsColumns?: number;
  showConfig?: boolean;
  modalScope?: boolean;
  rows?: number;
  presentation?: CellUiPresentation;
  onPresentationChange?: (presentation: CellUiPresentation) => void;
}>) {
  const hostRef = useRef<HTMLDivElement>(null);
  const documentScene = useDocumentScene();
  const [totalColumns, setTotalColumns] = useState(MIN_SPLIT_COLUMNS);
  const [visibleOverlayRows, setVisibleOverlayRows] = useState(PLAYGROUND_ROWS);
  const measuredColumnsRef = useRef(MIN_SPLIT_COLUMNS);
  const [previewScroll, setPreviewScroll] = useState({ x: 0, y: 0 });
  const [controlsScroll, setControlsScroll] = useState({ x: 0, y: 0 });
  const [localPresentation, setLocalPresentation] = useState<CellUiPresentation>("rich");
  const presentation = controlledPresentation ?? localPresentation;
  const [localFocusedId, setLocalFocusedId] = useState<string | null>(null);
  const presentationRichId = `${id}-presentation-rich`;
  const presentationTextId = `${id}-presentation-text`;
  const presentationItems = useMemo(() => [
    { id: presentationRichId, label: "Rich" },
    { id: presentationTextId, label: "Text" },
  ], [id]);
  const presentationSelect = useCellSelectState(`${id}-presentation`, presentationItems, {
    defaultSelectedId: presentationRichId,
    onSelectionChange: (itemId) => {
      const next = itemId === presentationTextId ? "text" : "rich";
      controls?.forEach((control) => {
        if (isScopedControl(control) && control.presentation !== next && control.select?.open) {
          control.select.dispatch({ type: "dismiss", targetId: control.select.contentId });
        }
      });
      setLocalPresentation(next);
      onPresentationChange?.(next);
    },
  });
  const effectiveFocusedId = presentationSelect.open
    ? presentationSelect.focusedId
    : localFocusedId ?? focusedId;
  const controlColumns = Math.max(controlsColumns ?? 1, PLAYGROUND_CONTROL_COLUMNS);
  const resolvedPreview = typeof preview === "function" ? preview(presentation) : preview;
  const layout = resolveComponentPlaygroundLayout(
    documentScene?.width ?? totalColumns,
    previewMinColumns,
    controlColumns,
    showConfig,
    rows,
  );
  const previewScrollId = `${id}-preview-scroll`;
  const controlsScrollId = `${id}-controls-scroll`;
  useLayoutEffect(() => {
    if (documentScene) return;
    const host = hostRef.current;
    if (!host) return;
    const measure = () => {
      const viewportRows = Math.ceil(window.innerHeight / DEFAULT_CELL_UI_METRICS.cellHeight);
      const visibleRows = Math.ceil((window.innerHeight - host.getBoundingClientRect().top)
        / DEFAULT_CELL_UI_METRICS.cellHeight);
      setVisibleOverlayRows(Math.max(rows, Math.min(rows + viewportRows, visibleRows)));
      if (host.clientWidth <= 0) return;
      const next = Math.max(1, columnsForPixelWidth(
        host.clientWidth,
        DEFAULT_CELL_UI_METRICS.cellWidth,
      ) - 2 * CELL_SURFACE_GUARD_CELLS);
      if (measuredColumnsRef.current === next) return;
      measuredColumnsRef.current = next;
      setTotalColumns(next);
      setPreviewScroll({ x: 0, y: 0 });
      setControlsScroll({ x: 0, y: 0 });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(host);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      observer?.disconnect();
    };
  }, [documentScene, rows]);
  const dispatch = (command: WidgetCommand) => {
    presentationSelect.dispatch(command);
    if (command.type === "focus") {
      const isPresentationFocus = command.targetId === presentationSelect.triggerId
        || presentationSelect.items.some(({ id: itemId }) => itemId === command.targetId);
      setLocalFocusedId(isPresentationFocus ? command.targetId : null);
    }
    if (command.type === "activate" && presentationSelect.items.some(({ id: itemId }) => itemId === command.targetId)) {
      setLocalFocusedId(presentationSelect.triggerId);
    }
    if (command.type === "dismiss" && command.targetId === presentationSelect.contentId) {
      setLocalFocusedId(presentationSelect.triggerId);
    }
    if (command.type === "scroll" && command.targetId === previewScrollId) {
      setPreviewScroll({ x: command.scrollX, y: command.scrollY });
    }
    if (command.type === "scroll" && command.targetId === controlsScrollId) {
      setControlsScroll({ x: command.scrollX, y: command.scrollY });
    }
    if (command.type === "focus") {
      for (const reveal of command.reveals ?? (command.reveal ? [command.reveal] : [])) {
        if (reveal.targetId === previewScrollId) setPreviewScroll({ x: reveal.scrollX, y: reveal.scrollY });
        if (reveal.targetId === controlsScrollId) setControlsScroll({ x: reveal.scrollX, y: reveal.scrollY });
      }
    }
    onCommand(command);
  };

  const playgroundContent = <>
      <ScrollArea
        id={previewScrollId}
        variant="ghost"
        scrollX={previewScroll.x}
        scrollY={previewScroll.y}
        style={{ width: layout.previewColumns, height: rows }}
      >
        <Box id={`${id}-preview`} variant="ghost" style={{ minHeight: rows }}>
          <Box id={`${id}-preview-top`} variant="ghost" style={{ flexGrow: 1 }} />
          <Box id={`${id}-preview-row`} variant="ghost" style={{ direction: "row" }}>
            <Box id={`${id}-preview-left`} variant="ghost" style={{ flexGrow: 1 }} />
            {resolvedPreview}
            <Box id={`${id}-preview-right`} variant="ghost" style={{ flexGrow: 1 }} />
          </Box>
          <Box id={`${id}-preview-bottom`} variant="ghost" style={{ flexGrow: 1 }} />
        </Box>
      </ScrollArea>
      {showConfig && (layout.stacked
        ? <Text id={`${id}-divider`} textStyle={{ dim: true }}>{"─".repeat(layout.viewport.width)}</Text>
        : <Box id={`${id}-divider`} variant="ghost" style={{ width: 1, height: rows }}>
            {Array.from({ length: rows }, (_, row) => (
              <Text id={`${id}-divider-${row}`} key={row} textStyle={{ dim: true }}>│</Text>
            ))}
          </Box>)}
      {showConfig && <ScrollArea
        id={controlsScrollId}
        variant="ghost"
        scrollX={controlsScroll.x}
        scrollY={controlsScroll.y}
        style={{ width: layout.propsColumns, height: rows }}
      >
        <Box
          id={`${id}-controls-alignment`}
          variant="ghost"
          style={{
            width: layout.controlsExtentColumns,
            minHeight: layout.controlsMinRows,
          }}
        >
          <Box id={`${id}-controls-before`} variant="ghost" style={{ flexGrow: 1 }} />
          <Box
            id={`${id}-controls`}
            variant="ghost"
            style={{
              width: layout.controlsInset + controlColumns,
              paddingLeft: layout.controlsInset,
            }}
          >
            <Box id={`${id}-presentation-control`} variant="ghost">
              <Text id={`${id}-presentation-label`}>presentation</Text>
              {renderGallerySelect({
                label: "presentation",
                select: presentationSelect,
                focusedId: effectiveFocusedId,
                width: presentationSelectWidth,
                showLabel: false,
              })}
            </Box>
            {controls?.map((control) => isScopedControl(control)
              ? control.presentation === presentation ? control.node : null
              : control)}
          </Box>
          <Box id={`${id}-controls-after`} variant="ghost" style={{ flexGrow: 1 }} />
        </Box>
      </ScrollArea>}
      </>;
  const surface = <GallerySurface
      className="component-playground__surface"
      viewport={layout.viewport}
      overlayViewport={{
        width: layout.viewport.width,
        height: documentScene ? layout.viewport.height : Math.max(layout.viewport.height, visibleOverlayRows),
      }}
      focusedId={effectiveFocusedId}
      onCommand={dispatch}
      onHoverChange={onHoverChange}
      onContextMenu={onContextMenu}
      label={label}
      probeId={probeId}
      svgIcons={svgIcons}
      renderSemanticNode={renderSemanticNode}
      renderNativeTextarea={renderNativeTextarea}
      recipe={defaultComponentRecipe}
      presentation={presentation}
    >
      <Root id={`${id}-root`} style={{ direction: layout.stacked ? "column" : "row" }}>
        {modalScope
          ? <Box id={`${id}-layout`} variant="ghost" overlayScope
              style={{ direction: layout.stacked ? "column" : "row", width: layout.viewport.width,
                height: layout.viewport.height }}>{playgroundContent}</Box>
          : playgroundContent}
      </Root>
    </GallerySurface>;
  return documentScene ? surface : <div ref={hostRef} className="component-playground">{surface}</div>;
}
