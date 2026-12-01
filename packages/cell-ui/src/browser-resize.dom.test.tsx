import { useState } from "react";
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

it.each(["vertical", "horizontal"] as const)("uses the shared pointer lifetime for a %s DOM handle", (orientation) => {
  const changed = vi.fn();
  const Handle = ({ cellSize }: { cellSize: number }) => {
    const [value, setValue] = useState(5);
    const handle = useCellResizeHandle({
      orientation, value, min: 2, max: 9, cellSize,
      onChange(next) { changed(next); setValue(next); },
    });
    return <div {...handle.props} data-dragging={handle.dragging} />;
  };
  const { getByRole, rerender } = render(<Handle cellSize={10} />);
  const handle = getByRole("separator");
  const capture = new Set<number>();
  Object.defineProperties(handle, {
    setPointerCapture: { value: (id: number) => capture.add(id) },
    hasPointerCapture: { value: (id: number) => capture.has(id) },
    releasePointerCapture: { value: (id: number) => capture.delete(id) },
  });
  const at = (coordinate: number, pointerId = 4) => ({
    pointerId, clientX: orientation === "vertical" ? coordinate : 80,
    clientY: orientation === "horizontal" ? coordinate : 80,
  });

  fireEvent.pointerDown(handle, { ...at(20), button: 0 });
  expect(handle.getAttribute("data-dragging")).toBe("true");
  expect(capture.has(4)).toBe(true);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.pointerMove(handle, at(45, 5));
  expect(changed).not.toHaveBeenCalled();
  fireEvent.pointerMove(handle, at(24.9));
  fireEvent.pointerMove(handle, at(25.1));
  expect(changed.mock.calls).toEqual([[5], [6]]);
  expect(handle.getAttribute("aria-valuenow")).toBe("6");

  rerender(<Handle cellSize={20} />);
  fireEvent.pointerMove(handle, at(45));
  fireEvent.pointerMove(handle, at(200));
  expect(changed.mock.calls).toEqual([[5], [6], [6], [9]]);
  fireEvent.pointerUp(handle, at(1));
  expect(handle.getAttribute("data-dragging")).toBe("false");
  expect(capture.has(4)).toBe(false);
  fireEvent.pointerMove(handle, at(1));
  expect(changed).toHaveBeenCalledTimes(4);

  fireEvent.pointerDown(handle, { ...at(40), button: 0 });
  fireEvent.pointerMove(handle, at(10));
  fireEvent.pointerCancel(handle, at(10, 5));
  expect(handle.getAttribute("data-dragging")).toBe("true");
  fireEvent.pointerCancel(handle, at(10));
  fireEvent.pointerUp(handle, at(100));
  expect(changed.mock.calls).toEqual([[5], [6], [6], [9], [8]]);
  expect(handle.getAttribute("aria-valuenow")).toBe("8");
  expect(handle.getAttribute("data-dragging")).toBe("false");
  expect(capture.has(4)).toBe(false);

  fireEvent.pointerDown(handle, { ...at(40), button: 0 });
  capture.delete(4);
  fireEvent.lostPointerCapture(handle, at(40));
  fireEvent.pointerMove(handle, at(1));
  expect(handle.getAttribute("data-dragging")).toBe("false");
  expect(changed).toHaveBeenCalledTimes(5);
});
