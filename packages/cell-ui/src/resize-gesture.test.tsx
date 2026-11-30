import { expect, it } from "vitest";
import { Pane, ResizeHandle, Root, Split, Splitter, TestPilot, type WidgetCommand } from "./index.js";

it("keeps Scene Resize on the half-Cell threshold and commits the release coordinate", async () => {
  let width = 6;
  const commands: WidgetCommand[] = [];
  const pilot = new TestPilot({
    viewport: { width: 20, height: 6 },
    render: () => <Root><Split orientation="horizontal" style={{ width: 18, height: 4 }}>
      <Pane style={{ width, height: 4 }} />
      <Splitter orientation="vertical" style={{ height: 4 }}>
        <ResizeHandle id="handle" label="Resize left pane" resize={{ value: width, min: 2, max: 10 }} />
      </Splitter>
      <Pane style={{ flexGrow: 1, height: 4 }} />
    </Split></Root>,
    onCommand: (command) => {
      if (command.type === "set-value") {
        commands.push(command);
        width = command.value;
      }
    },
  });
  const widths = () => commands.map((command) => command.type === "set-value" ? command.value : null);
  try {
    expect(typeof document).toBe("undefined");
    const hit = pilot.scene("handle").hitBounds;
    const point = { x: hit.x, y: hit.y + 1 };
    const exact = { x: point.x + 0.2, y: point.y + 0.5 };
    await pilot.pointerDown(point, 4, exact);
    await pilot.pointerMove(point, 4, { ...exact, x: exact.x + 0.49 });
    expect(widths()).toEqual([]);
    await pilot.pointerMove(point, 4, { ...exact, x: exact.x + 0.51 });
    expect(widths()).toEqual([7]);
    await pilot.pointerUp({ ...point, x: point.x + 3 }, 4, { ...exact, x: exact.x + 3.2 });
    expect(widths()).toEqual([7, 9]);
    expect(pilot.scene("handle").hitBounds.x).toBe(point.x + 3);

    const next = { ...point, x: point.x + 3 };
    const nextExact = { x: next.x + 0.2, y: exact.y };
    await pilot.pointerDown(next, 5, nextExact);
    await pilot.pointerMove({ ...next, x: next.x + 2 }, 5, { ...nextExact, x: nextExact.x + 2.2 });
    await pilot.pointerCancel(5);
    await pilot.pointerUp({ ...next, x: next.x - 5 }, 5);
    expect(widths()).toEqual([7, 9, 10]);
    expect(commands.every(({ type, targetId }) => type === "set-value" && targetId === "handle")).toBe(true);
  } finally {
    pilot.dispose();
  }
});
