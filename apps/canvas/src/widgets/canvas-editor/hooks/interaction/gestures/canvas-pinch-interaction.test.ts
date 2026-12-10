import { describe, expect, it, vi } from "vitest";
import {
  createCanvasPinchRouteHandler,
  resolveCanvasPinchDecision,
  type CanvasPinchStart,
} from "@/widgets/canvas-editor/hooks/interaction/gestures/pinchInteraction";

const pinchStart: CanvasPinchStart = {
  viewport: { offset: { x: 10, y: 20 }, zoom: 1 },
  anchor: { x: 100, y: 80 },
};

describe("canvas pinch interaction", () => {
  it("keeps the initial world anchor fixed while zooming", () => {
    expect(
      resolveCanvasPinchDecision({
        pinchStart,
        scale: 2,
        currentViewport: pinchStart.viewport,
        currentAnchor: pinchStart.anchor,
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({
      type: "viewport",
      viewport: { offset: { x: -80, y: -40 }, zoom: 2 },
    });
  });

  it("pans when the pinch center moves without changing scale", () => {
    expect(
      resolveCanvasPinchDecision({
        pinchStart,
        scale: 1,
        currentViewport: pinchStart.viewport,
        currentAnchor: { x: 130, y: 120 },
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({
      type: "viewport",
      viewport: { offset: { x: 40, y: 60 }, zoom: 1 },
    });
  });

  it("combines pinch-center movement and zoom without incremental drift", () => {
    expect(
      resolveCanvasPinchDecision({
        pinchStart,
        scale: 2,
        currentViewport: pinchStart.viewport,
        currentAnchor: { x: 130, y: 120 },
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({
      type: "viewport",
      viewport: { offset: { x: -50, y: 0 }, zoom: 2 },
    });
  });

  it("uses the clamped zoom when resolving the anchored offset", () => {
    expect(
      resolveCanvasPinchDecision({
        pinchStart: {
          viewport: { offset: { x: 0, y: 0 }, zoom: 2 },
          anchor: { x: 50, y: 40 },
        },
        scale: 3,
        currentViewport: { offset: { x: 0, y: 0 }, zoom: 2 },
        currentAnchor: { x: 50, y: 40 },
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({
      type: "viewport",
      viewport: { offset: { x: -50, y: -40 }, zoom: 4 },
    });
  });

  it("returns none for an unchanged or invalid pinch", () => {
    expect(
      resolveCanvasPinchDecision({
        pinchStart,
        scale: 1,
        currentViewport: pinchStart.viewport,
        currentAnchor: pinchStart.anchor,
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({ type: "none" });
    expect(
      resolveCanvasPinchDecision({
        pinchStart,
        scale: 0,
        currentViewport: pinchStart.viewport,
        currentAnchor: pinchStart.anchor,
        zoomBounds: { min: 0.25, max: 4 },
      })
    ).toEqual({ type: "none" });
  });

  it("queues one viewport update from the current local pinch center", () => {
    const queueViewport = vi.fn();
    const preventDefault = vi.fn();
    const resolveAnchor = vi.fn(() => ({ x: 130, y: 120 }));
    const route = createCanvasPinchRouteHandler(queueViewport);
    route({
      pinchStart,
      scale: 2,
      currentViewport: pinchStart.viewport,
      origin: { x: 150, y: 160 },
      zoomBounds: { min: 0.25, max: 4 },
      preventDefault,
      resolveAnchor,
    });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(resolveAnchor).toHaveBeenCalledWith({ x: 150, y: 160 });
    expect(queueViewport).toHaveBeenCalledExactlyOnceWith({ offset: { x: -50, y: 0 }, zoom: 2 });
  });

  it.each([null, pinchStart.anchor])("suppresses native pinch without a changed viewport for %j", (anchor) => {
    const queueViewport = vi.fn();
    const preventDefault = vi.fn();
    const route = createCanvasPinchRouteHandler(queueViewport);
    route({
      pinchStart,
      scale: 1,
      currentViewport: pinchStart.viewport,
      origin: { x: 30, y: 40 },
      zoomBounds: { min: 0.25, max: 4 },
      preventDefault,
      resolveAnchor: () => anchor,
    });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(queueViewport).not.toHaveBeenCalled();
  });
});
