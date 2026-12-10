import type { Point } from "@/shared/types";

import type { CanvasCameraManager } from "../../../engine/CanvasCameraManager";

type CanvasWheelDecision =
  | { type: "zoom"; deltaZoom: number; anchor: Point }
  | { type: "pan"; delta: Point }
  | { type: "none" };

export const getCanvasWheelOrigin = (
  event: Pick<WheelEvent, "clientX" | "clientY">
): Point => ({ x: event.clientX, y: event.clientY });

export const resolveCanvasWheelDecision = ({
  isCtrlOrMetaPressed,
  deltaX,
  deltaY,
  shiftKey,
  anchor,
  zoomWeight = 0.002,
}: {
  isCtrlOrMetaPressed: boolean;
  deltaX: number;
  deltaY: number;
  shiftKey: boolean;
  anchor: Point;
  zoomWeight?: number;
}): CanvasWheelDecision => {
  if (isCtrlOrMetaPressed) {
    return {
      type: "zoom",
      deltaZoom: 1 - deltaY * zoomWeight,
      anchor,
    };
  }

  const effectiveDeltaX =
    shiftKey && deltaX === 0 && deltaY !== 0 ? deltaY : deltaX;
  const effectiveDeltaY =
    shiftKey && deltaX === 0 && deltaY !== 0 ? 0 : deltaY;

  return {
    type: "pan",
    delta: {
      x: effectiveDeltaX === 0 ? 0 : -effectiveDeltaX,
      y: effectiveDeltaY === 0 ? 0 : -effectiveDeltaY,
    },
  };
};

export type CanvasWheelRouteHandler = ({
  isCtrlOrMetaPressed,
  gestureDeltaX,
  gestureDeltaY,
  shiftKey,
  origin,
  preventDefault,
  resolveAnchor,
}: {
  isCtrlOrMetaPressed: boolean;
  gestureDeltaX: number;
  gestureDeltaY: number;
  shiftKey: boolean;
  origin: Point;
  preventDefault: () => void;
  resolveAnchor: (origin: Point) => Point | null;
}) => void;

export const createCanvasWheelRouteHandler = (
  camera: Pick<CanvasCameraManager, "flushPan" | "queueZoomAt" | "queuePan">
): CanvasWheelRouteHandler =>
  ({
    isCtrlOrMetaPressed,
    gestureDeltaX,
    gestureDeltaY,
    shiftKey,
    origin,
    preventDefault,
    resolveAnchor,
  }) => {
    const anchor = resolveAnchor(origin);
    if (!anchor) return;
    const decision = resolveCanvasWheelDecision({
      isCtrlOrMetaPressed,
      deltaX: gestureDeltaX,
      deltaY: gestureDeltaY,
      shiftKey,
      anchor,
    });
    if (decision.type === "none") return;
    preventDefault();
    if (decision.type === "zoom") {
      camera.flushPan();
      camera.queueZoomAt(decision.deltaZoom, decision.anchor);
    } else {
      camera.queuePan(decision.delta.x, decision.delta.y);
    }
  };
