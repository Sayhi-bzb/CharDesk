import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCellTooltipTarget } from "./browser-tooltip.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

type Inputs = Readonly<{
  hover?: string;
  focus?: string;
  visible?: boolean;
  press?: string;
}>;

const renderTooltip = (initialProps: Inputs) => {
  vi.useFakeTimers();
  return renderHook(({ hover, focus, visible, press }: Inputs) =>
    useCellTooltipTarget(hover ?? null, focus ?? null, visible ?? false, press ?? null),
  { initialProps });
};

const advance = (milliseconds: number) => act(() => vi.advanceTimersByTime(milliseconds));

it("waits 500 ms after a hover change or release and ignores the previous wait", () => {
  const { result, rerender } = renderTooltip({ hover: "first" });
  advance(499);
  expect(result.current.targetId).toBeNull();
  rerender({ hover: "second" });
  advance(1);
  expect(result.current.targetId).toBeNull();
  advance(499);
  expect(result.current.targetId).toBe("second");

  rerender({ hover: "second", press: "trigger" });
  advance(500);
  expect(result.current.targetId).toBeNull();
  rerender({ hover: "second" });
  advance(499);
  expect(result.current.targetId).toBeNull();
  advance(1);
  expect(result.current.targetId).toBe("second");
});

it("shows keyboard focus immediately and suppresses it until hover and focus both leave", () => {
  const { result, rerender } = renderTooltip({ hover: "save", focus: "save", visible: true });
  expect(result.current.targetId).toBe("save");
  act(() => result.current.dismiss());
  expect(result.current).toMatchObject({ targetId: null, dismissedId: "save" });
  rerender({ hover: "save", focus: "save", visible: false });
  advance(500);
  expect(result.current.targetId).toBeNull();
  rerender({ focus: "save", visible: true });
  expect(result.current.targetId).toBeNull();
  rerender({});
  expect(result.current.dismissedId).toBeNull();
  rerender({ focus: "save", visible: true });
  expect(result.current.targetId).toBe("save");
});
