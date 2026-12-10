import { describe, expect, it, vi } from "vitest";
import { resolveCanvasClickDecision } from "@/widgets/canvas-editor/hooks/interaction/gestures/clickInteraction";
import type { CanvasLinkHit } from "@/widgets/canvas-editor/hooks/interaction/core/linkHitTesting";
import { createCanvasClickRouteHandler } from "./clickExecution";

const linkHit: CanvasLinkHit = {
  y: 2,
  startX: 1,
  endX: 4,
  href: "https://example.com",
};

describe("canvas click interaction decisions", () => {
  it("consumes pending color-picker clicks before other click routes", () => {
    expect(
      resolveCanvasClickDecision({
        colorPickerClickPending: true,
        interactionMode: "idle",
        linkHit,
        shouldOpenLink: true,
      })
    ).toEqual({ type: "consume-color-picker-click" });
  });

  it("ignores clicks while an interaction is active", () => {
    expect(
      resolveCanvasClickDecision({
        colorPickerClickPending: false,
        interactionMode: "drawing",
        linkHit,
        shouldOpenLink: true,
      })
    ).toEqual({ type: "none" });
  });

  it("routes eligible link clicks", () => {
    expect(
      resolveCanvasClickDecision({
        colorPickerClickPending: false,
        interactionMode: "idle",
        linkHit,
        shouldOpenLink: true,
      })
    ).toEqual({ type: "open-link", hit: linkHit });
  });

  it("ignores link hits without the open modifier", () => {
    expect(
      resolveCanvasClickDecision({
        colorPickerClickPending: false,
        interactionMode: "idle",
        linkHit,
        shouldOpenLink: false,
      })
    ).toEqual({ type: "none" });
  });

  it("consumes the pending picker click and opens the link on the next eligible click", () => {
    const colorPickerClick = { current: true };
    const openLink = vi.fn();
    const setHoveredLink = vi.fn();
    const route = createCanvasClickRouteHandler({
      colorPickerClick,
      getInteractionMode: () => "idle",
      openLink,
      setHoveredLink,
    });
    const input = {
      clientPoint: { x: 10, y: 20 },
      preventDefault: vi.fn(),
      resolveLinkHit: vi.fn(() => linkHit),
      shouldOpenLink: () => true,
    };

    expect(route(input)).toBe(true);
    expect(colorPickerClick.current).toBe(false);
    expect(openLink).not.toHaveBeenCalled();
    expect(route(input)).toBe(true);
    expect(openLink).toHaveBeenCalledExactlyOnceWith(linkHit.href);
    expect(setHoveredLink).toHaveBeenCalledExactlyOnceWith(linkHit);
    expect(input.preventDefault).toHaveBeenCalledTimes(2);
  });
});
