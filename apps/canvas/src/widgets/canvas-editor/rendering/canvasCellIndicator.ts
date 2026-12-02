import { normalizeContentRgb, resolveContrastingColor } from "@chardesk/rendering/theme";
import { resolveGridSlot } from "@/shared/utils/grid-occupancy";
import { projectWelcomeSurface } from "@/shared/canvas-appearance/welcome";
import { resolveCharDeskCellVisual } from "@chardesk/rendering";
import {
  drawCharDeskCanvasCursor,
  resolveCharDeskCanvasCellVisual,
  type CharDeskCanvasContext,
  type CharDeskFontProfile,
} from "@chardesk/rendering/canvas";
import type { CanvasInteractionPalette } from "@/shared/canvas-appearance/runtime";
import type { CanvasArtifactPalette } from "@/shared/canvas-appearance/artifact-style";
import {
  toCanvasVisual,
} from "@/shared/cell-rendering/canvas-drawing";
import { getCellViewportRect as gridCellRect } from "@chardesk/rendering";
import { DEFAULT_CANVAS_CELL_METRICS } from "@/shared/fonts/canvas-profile";
import type { GridCellSource, Point } from "@/shared/types";
import type { CanvasCellIndicator } from "../presentation/canvasCellPresentation";

type CanvasCellIndicatorPalette = Pick<
  CanvasInteractionPalette,
  | "selectionSurface"
  | "selectionBorder"
  | "textCursorSurface"
  | "textCursorForeground"
>;

type CanvasCellIndicatorViewport = Readonly<{
  offset: Point;
  zoom: number;
}>;

const drawCanvasNavigationFocus = (
  ctx: CharDeskCanvasContext,
  point: Point,
  viewport: CanvasCellIndicatorViewport,
  palette: CanvasCellIndicatorPalette
) => {
  const position = gridCellRect(point, viewport, DEFAULT_CANVAS_CELL_METRICS);
  ctx.save();
  ctx.fillStyle = palette.selectionSurface;
  ctx.strokeStyle = palette.selectionBorder;
  ctx.lineWidth = Math.max(1, Math.round(1.5 * viewport.zoom));
  ctx.fillRect(
    Math.round(position.x),
    Math.round(position.y),
    Math.round(position.width),
    Math.round(position.height)
  );
  ctx.strokeRect(
    Math.round(position.x),
    Math.round(position.y),
    Math.round(position.width),
    Math.round(position.height)
  );
  ctx.restore();
};

let colorProbe: CanvasRenderingContext2D | null | undefined;
const displayColors = new Map<string, string>();

const displayRgb = (color: string, fallback: string) => {
  const rgb = normalizeContentRgb(color) ?? displayColors.get(color);
  if (rgb) return rgb;
  colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!colorProbe) return fallback;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = fallback;
  colorProbe.fillStyle = color;
  colorProbe.fillRect(0, 0, 1, 1);
  const bytes = colorProbe.getImageData(0, 0, 1, 1).data;
  const value = "#" + Array.from(bytes.slice(0, 3), byte => byte.toString(16).padStart(2, "0")).join("");
  if (displayColors.size >= 128) displayColors.clear();
  displayColors.set(color, value);
  return value;
};

export const drawCanvasCellIndicator = (
  ctx: CharDeskCanvasContext,
  indicator: CanvasCellIndicator,
  input: Readonly<{
    source: GridCellSource;
    offset: Point;
    zoom: number;
    palette: CanvasCellIndicatorPalette;
    artifactPalette: CanvasArtifactPalette;
    fontProfile: CharDeskFontProfile;
  }>
) => {
  if (indicator.kind === "navigation-focus") {
    drawCanvasNavigationFocus(ctx, indicator.point, input, input.palette);
    return;
  }

  const slot = resolveGridSlot(projectWelcomeSurface(input.source, input.artifactPalette), indicator.point);
  const position = gridCellRect(slot?.anchor ?? indicator.point, input, DEFAULT_CANVAS_CELL_METRICS);
  const cell = slot
    ? toCanvasVisual(slot.cell, input.artifactPalette)
    : resolveCharDeskCellVisual({ text: " " });
  const visible = resolveCharDeskCanvasCellVisual(cell, input.artifactPalette);
  const background = displayRgb(visible.bgColor ?? input.artifactPalette.background, "#ffffff");
  const color = resolveContrastingColor(displayRgb(input.palette.textCursorSurface, "#000000"), background, 3);
  const textColor = resolveContrastingColor(displayRgb(input.palette.textCursorForeground, background), color, 4.5);
  drawCharDeskCanvasCursor(ctx, {
    cell,
    x: position.x,
    y: position.y,
    style: {
      shape: indicator.shape,
      color,
      textColor,
    },
    options: {
      metrics: DEFAULT_CANVAS_CELL_METRICS,
      zoom: input.zoom,
      fontProfile: input.fontProfile,
    },
    drawText: !!slot,
  });
};
