import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCellResizeHandle, type CellResizeHandleOrientation } from "./browser-resize.js";

afterEach(cleanup);

it.each([
  ["vertical", "ArrowRight", "ArrowLeft", "ArrowDown"],
  ["horizontal", "ArrowDown", "ArrowUp", "ArrowRight"],
] as const)("resizes a %s separator along its Cell axis", (orientation, increase, decrease, perpendicular) => {
  const onChange = vi.fn();
  const Handle = ({ orientation }: { orientation: CellResizeHandleOrientation }) => {
    const handle = useCellResizeHandle({ orientation, value: 5, min: 2, max: 9, cellSize: 10, step: 2, onChange });
    return <div {...handle.props} />;
  };
  const { getByRole } = render(<Handle orientation={orientation} />);
  const separator = getByRole("separator");

  expect(fireEvent.keyDown(separator, { key: increase, shiftKey: true })).toBe(false);
  expect(fireEvent.keyDown(separator, { key: decrease, altKey: true })).toBe(false);
  expect(fireEvent.keyDown(separator, { key: "Home" })).toBe(false);
  expect(fireEvent.keyDown(separator, { key: "End" })).toBe(false);
  expect(fireEvent.keyDown(separator, { key: perpendicular })).toBe(true);
  expect(fireEvent.keyDown(separator, { key: "PageDown" })).toBe(true);

  expect(onChange.mock.calls).toEqual([[7], [3], [2], [9]]);
});
