import type { GridCellSource, Point } from "@/shared/types";
import { clampSlidePoint, isSlidePointInBounds, type SlideSize } from "@/domains/slides/public";
import { resolveCanvasLinkHit, type CanvasLinkHit } from "./linkHitTesting";
import {
  getLocalCanvasPoint,
  resolveRawGridPointFromScreen,
  resolveHoverGridPoint,
  resolveSnappedGridPointFromScreen,
  type CanvasViewport,
} from "./coordinates";

type CanvasRect = Pick<DOMRect, "left" | "top">;

export type CanvasPointerContextResolver = {
  hasCanvasRect: () => boolean;
  resolveLocalPoint: (clientX: number, clientY: number) => Point | null;
  resolveRawGridPoint: (clientX: number, clientY: number) => Point | null;
  resolveGridPoint: (clientX: number, clientY: number) => Point | null;
  resolveClampedRawGridPoint: (clientX: number, clientY: number) => Point | null;
  resolveClampedGridPoint: (clientX: number, clientY: number) => Point | null;
  resolveLinkHit: (clientX: number, clientY: number) => CanvasLinkHit | null;
  resolveHoverPoint: (
    clientX: number,
    clientY: number
  ) => Point | null;
  resolveMoveContext: (input: {
    clientX: number;
    clientY: number;
    shouldResolveEraserHoverPoint: boolean;
  }) => {
    point: Point | null;
    linkHit: CanvasLinkHit | null;
    eraserHoverPoint: Point | null;
  };
};

export const createCanvasPointerContextResolver = ({
  getRect,
  getViewport,
  getContentSource,
  getSlideSize,
}: {
  getRect: () => CanvasRect | null | undefined;
  getViewport: () => CanvasViewport;
  getContentSource: () => GridCellSource;
  getSlideSize?: () => SlideSize | null;
}): CanvasPointerContextResolver => {
  const hasCanvasRect = () => !!getRect();

  const resolveLocalPoint = (clientX: number, clientY: number) => {
    const rect = getRect();
    if (!rect) return null;
    return getLocalCanvasPoint({ clientX, clientY, rect });
  };

  const resolveRawGridPoint = (clientX: number, clientY: number) => {
    const rect = getRect();
    if (!rect) return null;
    return resolveRawGridPointFromScreen({
      clientX,
      clientY,
      rect,
      viewport: getViewport(),
    });
  };

  const resolveSnappedGridPoint = (clientX: number, clientY: number) => {
    const rect = getRect();
    return rect
      ? resolveSnappedGridPointFromScreen({
          clientX,
          clientY,
          rect,
          viewport: getViewport(),
          source: getContentSource(),
        })
      : null;
  };

  const restrictToSlide = (point: Point | null) => {
    const size = getSlideSize?.();
    return point && size && !isSlidePointInBounds(point, size) ? null : point;
  };

  const clampToSlide = (point: Point | null) => {
    const size = getSlideSize?.();
    return point && size ? clampSlidePoint(point, size) : point;
  };

  const resolveGridPoint = (clientX: number, clientY: number) =>
    restrictToSlide(resolveSnappedGridPoint(clientX, clientY));
  const resolveClampedGridPoint = (clientX: number, clientY: number) =>
    clampToSlide(resolveSnappedGridPoint(clientX, clientY));
  const resolveClampedRawGridPoint = (clientX: number, clientY: number) =>
    clampToSlide(resolveRawGridPoint(clientX, clientY));

  const resolveLinkHit = (clientX: number, clientY: number) => {
    if (!resolveGridPoint(clientX, clientY)) return null;
    const rect = getRect();
    if (!rect) return null;
    const viewport = getViewport();
    return resolveCanvasLinkHit({
      clientX,
      clientY,
      rect,
      offset: viewport.offset,
      zoom: viewport.zoom,
      source: getContentSource(),
    });
  };

  const resolveHoverPoint = (
    clientX: number,
    clientY: number
  ) => {
    const rect = getRect();
    if (!rect) return null;
    return restrictToSlide(resolveHoverGridPoint({
      clientX,
      clientY,
      rect,
      viewport: getViewport(),
    }));
  };

  const resolveMoveContext: CanvasPointerContextResolver["resolveMoveContext"] =
    ({
      clientX,
      clientY,
      shouldResolveEraserHoverPoint,
    }) => {
      const point = resolveGridPoint(clientX, clientY);
      return {
        point,
        linkHit: resolveLinkHit(clientX, clientY),
        eraserHoverPoint: shouldResolveEraserHoverPoint
          ? resolveHoverPoint(clientX, clientY)
          : null,
      };
    };

  return {
    hasCanvasRect,
    resolveLocalPoint,
    resolveRawGridPoint,
    resolveGridPoint,
    resolveClampedRawGridPoint,
    resolveClampedGridPoint,
    resolveLinkHit,
    resolveHoverPoint,
    resolveMoveContext,
  };
};
