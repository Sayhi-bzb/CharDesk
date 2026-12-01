import { describe, expect, it } from "vitest";
import {
  Box, CellUiRuntime, commandForInput, createKeyInput, FocusManager,
  ResizeHandle, Root, ScrollArea, Splitter, type CellResizeRange,
} from "./index.js";

const command = (value: number) => ({ type: "set-value", targetId: "resize", value });

function withHandle(
  orientation: "horizontal" | "vertical",
  resize: CellResizeRange,
  run: (send: (input: Parameters<typeof createKeyInput>[0]) => ReturnType<typeof commandForInput>) => void,
  disabled = false,
) {
  const runtime = new CellUiRuntime({ viewport: { width: 12, height: 4 } });
  try {
    const frame = runtime.render(<Root><Splitter orientation={orientation}>
      <ResizeHandle id="resize" label="Resize pane" resize={resize} disabled={disabled} />
    </Splitter></Root>);
    const focus = new FocusManager();
    focus.sync(frame.tree, "resize");
    run((input) => commandForInput(createKeyInput(input), frame, focus));
  } finally {
    runtime.dispose();
  }
}

describe("root ResizeHandle keyboard", () => {
  const range = { value: 6, min: 2, max: 10 };

  it.each([
    ["vertical", "ArrowRight", "ArrowLeft", "ArrowDown"],
    ["horizontal", "ArrowDown", "ArrowUp", "ArrowRight"],
  ] as const)("preserves the %s splitter axis and controlled steps", (orientation, grow, shrink, other) => {
    withHandle(orientation, range, (send) => {
      expect(send({ key: grow })).toEqual(command(7));
      expect(send({ key: grow, repeat: true, modifiers: { shift: true } })).toEqual(command(7));
      expect(send({ key: shrink })).toEqual(command(5));
      expect(send({ key: other })).toEqual(orientation === "vertical"
        ? { type: "focus", targetId: "resize" }
        : null);
      expect(send({ key: "Home" })).toEqual(command(2));
      expect(send({ key: "End" })).toEqual(command(10));
      expect(send({ key: "PageUp" })).toBeNull();
      expect(send({ key: "PageDown" })).toBeNull();
    });
  });

  it("lets PageUp and PageDown reach the ancestor scroll path", () => {
    const runtime = new CellUiRuntime({ viewport: { width: 12, height: 4 } });
    try {
      const frame = runtime.render(<Root><ScrollArea id="scroll" scrollY={2} style={{ width: 8, height: 4 }}>
        <Box style={{ height: 12 }}>
          <Splitter orientation="vertical" style={{ height: 8 }}>
            <ResizeHandle id="resize" label="Resize pane" resize={range} />
          </Splitter>
        </Box>
      </ScrollArea></Root>);
      const focus = new FocusManager();
      focus.sync(frame.tree, "resize");
      expect(commandForInput(createKeyInput({ key: "PageUp" }), frame, focus))
        .toEqual({ type: "scroll", targetId: "scroll", scrollX: 0, scrollY: 0, page: { direction: -1, cellCount: 4 } });
      expect(commandForInput(createKeyInput({ key: "PageDown" }), frame, focus))
        .toEqual({ type: "scroll", targetId: "scroll", scrollX: 0, scrollY: 6, page: { direction: 1, cellCount: 4 } });
    } finally {
      runtime.dispose();
    }
  });

  it("preserves reverse arrows, fixed endpoints and prior one-sided boundary values", () => {
    withHandle("horizontal", { ...range, direction: "reverse" }, (send) => {
      expect(send({ key: "ArrowDown" })).toEqual(command(5));
      expect(send({ key: "ArrowUp" })).toEqual(command(7));
      expect(send({ key: "Home" })).toEqual(command(2));
      expect(send({ key: "End" })).toEqual(command(10));
    });
    withHandle("vertical", { ...range, value: 2, direction: "reverse" }, (send) => {
      expect(send({ key: "ArrowRight" })).toEqual(command(1));
      expect(send({ key: "Home" })).toBeNull();
    });
    withHandle("vertical", { ...range, value: 10, direction: "reverse" }, (send) => {
      expect(send({ key: "ArrowLeft" })).toEqual(command(11));
      expect(send({ key: "End" })).toBeNull();
    });
    withHandle("vertical", { ...range, value: 10 }, (send) => {
      expect(send({ key: "ArrowRight" })).toBeNull();
      expect(send({ key: "End" })).toBeNull();
    });
  });

  it("ignores disabled focus, modified commands, composition and key releases", () => {
    withHandle("vertical", range, (send) => {
      for (const input of [
        { key: "ArrowRight", composing: true },
        { key: "ArrowRight", phase: "up" as const },
        { key: "ArrowRight", modifiers: { alt: true } },
        { key: "ArrowRight", modifiers: { ctrl: true } },
        { key: "ArrowRight", modifiers: { meta: true } },
      ]) expect(send(input)).toBeNull();
    });
    withHandle("vertical", range, (send) => {
      expect(send({ key: "ArrowRight" })).toBeNull();
      expect(send({ key: "End" })).toBeNull();
    }, true);
  });

  it("rejects invalid rendered ranges before keyboard dispatch", () => {
    expect(() => withHandle("vertical", { ...range, value: 11 }, () => {}))
      .toThrow(RangeError);
    expect(() => withHandle("vertical", { ...range, value: 6.5 }, () => {}))
      .toThrow(RangeError);
  });
});
