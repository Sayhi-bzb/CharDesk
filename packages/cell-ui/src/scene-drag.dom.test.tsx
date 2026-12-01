import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CellSurface } from "./browser.js";
import { DragSource, DropTarget, type CellAutoScrollRequest, type CellDragEvent } from "./editor.js";
import { Box, Root, Text, type WidgetCommand } from "./index.js";

it("projects the shared Scene drag lifecycle through the public CellSurface", () => {
  const events: CellDragEvent[] = [];
  const requests: CellAutoScrollRequest[] = [];
  const sequence: string[] = [];
  const commands: WidgetCommand[] = [];
  const payload = { type: "asset", data: { value: 7 } };
  const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const view = render(<CellSurface label="Scene drag"
    viewport={{ width: 24, height: 6 }} metrics={{ cellWidth: 10, cellHeight: 20, fontSize: 16 }}
    onCommand={(command) => commands.push(command)}
    onDragStateChange={(event) => { events.push(event); sequence.push(event.type); }}
    onAutoScrollRequest={(request) => { requests.push(request); sequence.push("request"); }}>
    <Root><Box style={{ width: 24, height: 6 }}>
      <DragSource id="source" axis="x" payload={payload}
        style={{ position: "absolute", left: 1, top: 1, width: 4, height: 2 }}><Text>Item</Text></DragSource>
      <DropTarget id="lower" accepts={["asset"]}
        style={{ position: "absolute", left: 11, top: 1, width: 7, height: 2 }}><Text>Destination</Text></DropTarget>
      <DropTarget id="upper" accepts={["asset"]}
        style={{ position: "absolute", left: 11, top: 1, width: 3, height: 2 }}><Text>Top</Text></DropTarget>
      <DropTarget id="wrong" accepts={["other"]}
        style={{ position: "absolute", left: 15, top: 1, width: 3, height: 2 }}><Text>Wrong</Text></DropTarget>
    </Box></Root>
  </CellSurface>);
  const surface = view.getByLabelText("Scene drag");
  const canvas = surface.querySelector("canvas")!;
  const captured = new Set<number>();
  Object.defineProperties(surface, {
    setPointerCapture: { value: (id: number) => captured.add(id) },
    hasPointerCapture: { value: (id: number) => captured.has(id) },
    releasePointerCapture: { value: (id: number) => captured.delete(id) },
  });
  const pointer = (id: number, x: number) => ({ pointerId: id, clientX: 10 * (x + 1.5), clientY: 50 });
  try {
    fireEvent.pointerDown(canvas, { ...pointer(41, 2), button: 0 });
    expect(events).toEqual([]);
    fireEvent.pointerMove(surface, { ...pointer(41, 12), buttons: 1 });
    fireEvent.pointerMove(surface, { ...pointer(41, 16), buttons: 1 });
    fireEvent.pointerUp(surface, { ...pointer(41, 17), button: 0 });
    fireEvent.pointerUp(surface, { ...pointer(41, 17), button: 0 });
    expect(events.map(({ type, state }) => [type, state.targetId, state.point])).toEqual([
      ["start", "upper", { x: 12, y: 1 }],
      ["preview", "lower", { x: 16, y: 1 }],
      ["commit", "lower", { x: 17, y: 1 }],
    ]);
    expect(events[0]!.state.origin).toEqual({ x: 2.5, y: 1.5 });
    expect(events[2]!.state.payload).toBe(payload);
    expect(events[2]!.state.precisePoint).toEqual({ x: 17.5, y: 1.5 });
    expect(events[2]!.state.delta).toEqual({ x: 15, y: 0 });
    expect(events[2]!.state.active).toBe(false);

    fireEvent.pointerDown(canvas, { ...pointer(42, 2), button: 0 });
    fireEvent.pointerMove(surface, { ...pointer(42, 12), buttons: 1 });
    expect(captured.has(42)).toBe(true);
    fireEvent.pointerMove(surface, { ...pointer(42, 22), buttons: 1 });
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(captured.has(42)).toBe(false);
    fireEvent.lostPointerCapture(surface, { pointerId: 42 });
    fireEvent.pointerUp(surface, { ...pointer(42, 17), button: 0 });
    expect(events.slice(3).map(({ type, state }) => [type, state.pointerId])).toEqual([
      ["start", 42], ["preview", 42], ["cancel", 42],
    ]);
    expect(sequence).toEqual(["start", "preview", "request", "commit", "start", "preview", "request", "cancel"]);
    expect(requests).toEqual([
      { axis: "y", direction: "negative", velocity: 2, pointer: { x: 16, y: 1 }, velocityX: 0, velocityY: -2 },
      { axis: "both", direction: "positive", velocity: 2, pointer: { x: 22, y: 1 }, velocityX: 2, velocityY: -2 },
    ]);
    expect(commands).toEqual([]);
  } finally {
    view.unmount();
    canvasContext.mockRestore();
  }
});
