import { describe, expect, it } from "vitest";
import { CellBuffer } from "./buffer.js";
import { createCellBufferSource, createCellUiRenderFrame } from "./frame.js";
import type { FrameSnapshot } from "./types.js";

describe("Cell UI Frame adapter", () => {
  it("exposes a bounded zero-copy Cell source", () => {
    const buffer = new CellBuffer({ width: 3, height: 2 });
    buffer.writeGrapheme(1, 0, "界", "owner", { color: "red" });
    const source = createCellBufferSource(buffer);
    const visited: string[] = [];
    source.visit({ x: 1, y: 0, width: 2, height: 1 }, (x, y, cell) => {
      visited.push(`${x},${y}:${cell.text}:${cell.continuation}`);
    });
    expect(visited).toEqual(["1,0:界:false", "2,0::true"]);
    expect(source.getContentBounds()).toEqual({ x: 0, y: 0, width: 3, height: 2 });
    expect(source.get({ x: 1, y: 0 })).toBe(buffer.get(1, 0));
  });

  it("presents backgrounds and decorated spaces without drawing plain space glyphs", () => {
    const viewport = { x: 0, y: 0, width: 4, height: 1 };
    const buffer = new CellBuffer(viewport);
    buffer.fillSpace({ ...viewport, width: 1 }, "bg", { backgroundColor: "blue" });
    buffer.writeGrapheme(1, 0, " ", "underline", { underline: true });
    buffer.writeGrapheme(2, 0, " ", "strike", { strike: true });
    const frame = createCellUiRenderFrame({ revision: 1, buffer, scene: { viewport } } as FrameSnapshot, "full");
    const painted: unknown[] = [];
    frame.source.visit(viewport, (x, _, cell) => painted.push([x, cell.drawBackground, cell.drawText]));
    expect(painted).toEqual([[0, true, false], [1, false, true], [2, false, true]]);
  });
});
