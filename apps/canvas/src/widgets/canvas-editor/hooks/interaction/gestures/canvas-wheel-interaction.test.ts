import { describe, expect, it, vi } from "vitest";
import {
  createCanvasWheelRouteHandler,
  getCanvasWheelOrigin,
  resolveCanvasWheelDecision,
} from "@/widgets/canvas-editor/hooks/interaction/gestures/wheelInteraction";

const fixture = () => {
  const camera = { flushPan: vi.fn(), queueZoomAt: vi.fn(), queuePan: vi.fn() };
  const route = createCanvasWheelRouteHandler(camera);
  const input = {
    isCtrlOrMetaPressed: true,
    gestureDeltaX: 0,
    gestureDeltaY: -100,
    shiftKey: false,
    origin: { x: 50, y: 60 },
    preventDefault: vi.fn(),
    resolveAnchor: vi.fn(() => ({ x: 20, y: 30 })),
  };
  return { camera, route, input };
};

describe("canvas wheel interaction", () => {
  it("reads the zoom origin from the native wheel client coordinates", () => {
    expect(
      getCanvasWheelOrigin({ clientX: 640, clientY: 360 } as WheelEvent)
    ).toEqual({ x: 640, y: 360 });
  });

  it("routes ctrl/meta wheels to anchored zoom", () => {
    expect(
      resolveCanvasWheelDecision({
        isCtrlOrMetaPressed: true,
        deltaX: 0,
        deltaY: -100,
        shiftKey: false,
        anchor: { x: 20, y: 30 },
      })
    ).toEqual({
      type: "zoom",
      deltaZoom: 1.2,
      anchor: { x: 20, y: 30 },
    });
  });

  it("converts shift vertical wheels into horizontal pan", () => {
    expect(
      resolveCanvasWheelDecision({
        isCtrlOrMetaPressed: false,
        deltaX: 0,
        deltaY: 8,
        shiftKey: true,
        anchor: { x: 0, y: 0 },
      })
    ).toEqual({ type: "pan", delta: { x: -8, y: 0 } });
  });

  it("flushes queued pan before applying anchored zoom", () => {
    const { camera, route, input } = fixture();
    route(input);

    expect(input.resolveAnchor).toHaveBeenCalledWith(input.origin);
    expect(input.preventDefault).toHaveBeenCalledOnce();
    expect(camera.flushPan).toHaveBeenCalledOnce();
    expect(camera.flushPan).toHaveBeenCalledBefore(camera.queueZoomAt);
    expect(camera.queueZoomAt).toHaveBeenCalledExactlyOnceWith(1.2, { x: 20, y: 30 });
    expect(camera.queuePan).not.toHaveBeenCalled();
  });

  it.each([
    { gestureDeltaX: 3, gestureDeltaY: -5, shiftKey: false, expected: [-3, 5] },
    { gestureDeltaX: 0, gestureDeltaY: 8, shiftKey: true, expected: [-8, 0] },
    { gestureDeltaX: 0.25, gestureDeltaY: -0.75, shiftKey: true, expected: [-0.25, 0.75] },
  ])("queues pan for wheel deltas $gestureDeltaX, $gestureDeltaY", ({ expected, ...gesture }) => {
    const { camera, route, input } = fixture();
    route({ ...input, ...gesture, isCtrlOrMetaPressed: false });

    expect(input.preventDefault).toHaveBeenCalledOnce();
    expect(camera.queuePan).toHaveBeenCalledExactlyOnceWith(...expected);
    expect(camera.flushPan).not.toHaveBeenCalled();
    expect(camera.queueZoomAt).not.toHaveBeenCalled();
  });

  it("skips wheel handling when the anchor cannot resolve", () => {
    const { camera, route, input } = fixture();
    const resolveAnchor = vi.fn(() => null);
    route({ ...input, resolveAnchor });

    expect(resolveAnchor).toHaveBeenCalledWith(input.origin);
    expect(input.preventDefault).not.toHaveBeenCalled();
    expect(camera.queueZoomAt).not.toHaveBeenCalled();
    expect(camera.queuePan).not.toHaveBeenCalled();
  });
});
