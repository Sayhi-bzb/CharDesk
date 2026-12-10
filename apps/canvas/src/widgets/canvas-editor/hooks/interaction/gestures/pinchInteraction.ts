import type { CanvasViewportState } from "@/domains/canvas/public";
import type { Point } from "@/shared/types";

export type CanvasPinchStart = {
  viewport: CanvasViewportState;
  anchor: Point;
};

type CanvasPinchDecision =
  | {
      type: "viewport";
      viewport: CanvasViewportState;
    }
  | { type: "none" };

const pointsEqual = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

export const resolveCanvasPinchDecision = ({
  pinchStart,
  scale,
  currentViewport,
  currentAnchor,
  zoomBounds,
}: {
  pinchStart: CanvasPinchStart;
  scale: number;
  currentViewport: CanvasViewportState;
  currentAnchor: Point;
  zoomBounds: { min: number; max: number };
}): CanvasPinchDecision => {
  if (pinchStart.viewport.zoom <= 0 || !Number.isFinite(scale) || scale <= 0) {
    return { type: "none" };
  }

  const nextZoom = Math.max(
    zoomBounds.min,
    Math.min(zoomBounds.max, pinchStart.viewport.zoom * scale)
  );
  const worldAnchor = {
    x:
      (pinchStart.anchor.x - pinchStart.viewport.offset.x) /
      pinchStart.viewport.zoom,
    y:
      (pinchStart.anchor.y - pinchStart.viewport.offset.y) /
      pinchStart.viewport.zoom,
  };
  const nextViewport = {
    offset: {
      x: currentAnchor.x - worldAnchor.x * nextZoom,
      y: currentAnchor.y - worldAnchor.y * nextZoom,
    },
    zoom: nextZoom,
  };

  return nextViewport.zoom === currentViewport.zoom &&
    pointsEqual(nextViewport.offset, currentViewport.offset)
    ? { type: "none" }
    : { type: "viewport", viewport: nextViewport };
};

export type CanvasPinchRouteHandler = (input: {
  pinchStart: CanvasPinchStart;
  scale: number;
  currentViewport: CanvasViewportState;
  origin: Point;
  zoomBounds: { min: number; max: number };
  preventDefault: () => void;
  resolveAnchor: (origin: Point) => Point | null;
}) => void;

export const createCanvasPinchRouteHandler = (
  queueViewport: (viewport: CanvasViewportState) => void
): CanvasPinchRouteHandler =>
  ({
    pinchStart,
    scale,
    currentViewport,
    origin,
    zoomBounds,
    preventDefault,
    resolveAnchor,
  }) => {
    preventDefault();
    const currentAnchor = resolveAnchor(origin);
    if (!currentAnchor) return;

    const decision = resolveCanvasPinchDecision({
      pinchStart,
      scale,
      currentViewport,
      currentAnchor,
      zoomBounds,
    });
    if (decision.type === "viewport") queueViewport(decision.viewport);
  };
