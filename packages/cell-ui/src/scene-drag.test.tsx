import { expect, it } from "vitest";
import {
  Box, DragSource, DropTarget, List, ListItem, Root, ScrollArea, TestPilot, Text,
  type WidgetCommand,
} from "./index.js";
import type { CellAutoScrollRequest, CellDragEvent } from "./editor.js";

const payload = { type: "asset", data: { value: 7 } };
const point = (x: number, y = 1) => ({ x, y });

function rig() {
  const events: CellDragEvent[] = [];
  const commands: WidgetCommand[] = [];
  let left = 1;
  let disabled = false;
  let present = true;
  const pilot = new TestPilot({
    viewport: { width: 24, height: 6 },
    onDragStateChange: (event) => events.push(event),
    onCommand: (command) => commands.push(command),
    render: () => <Root><Box style={{ width: 24, height: 6 }}>
      {present ? <DragSource id="source" axis="x" payload={payload} disabled={disabled}
        style={{ position: "absolute", left, top: 1, width: 4, height: 2 }}><Text>Item</Text></DragSource> : null}
      <DropTarget id="lower" accepts={["asset"]}
        style={{ position: "absolute", left: 11, top: 1, width: 7, height: 2 }}><Text>Destination</Text></DropTarget>
      <DropTarget id="upper" accepts={["asset"]}
        style={{ position: "absolute", left: 11, top: 1, width: 3, height: 2 }}><Text>Top</Text></DropTarget>
      <DropTarget id="wrong" accepts={["other"]}
        style={{ position: "absolute", left: 15, top: 1, width: 3, height: 2 }}><Text>Wrong</Text></DropTarget>
    </Box></Root>,
  });
  return { pilot, events, commands, setLeft: (value: number) => { left = value; },
    disable: () => { disabled = true; }, remove: () => { present = false; } };
}

it("shares the no-DOM drag lifetime, drop priority and precise coordinates", async () => {
  expect(typeof document).toBe("undefined");
  const { pilot, events, commands, setLeft } = rig();
  try {
    await pilot.pointerDown(point(2), 41, point(2.25, 1.8));
    expect(events).toEqual([]);
    await pilot.pointerMove(point(12), 41, point(12.4, 1.7));
    expect(events[0]).toMatchObject({ type: "start", state: {
      phase: "dragging", pointerId: 41, sourceId: "source", targetId: "upper", origin: point(2.25, 1.8),
      point: point(12), precisePoint: point(12.4, 1.7), active: true,
    } });
    expect(events[0]!.state.payload).toBe(payload);

    setLeft(-20);
    await pilot.resize({ width: 23, height: 6 });
    expect(pilot.scene("source").paintVisible).toBe(false);
    await pilot.pointerMove(point(16), 41);
    expect(events.at(-1)).toMatchObject({ type: "preview", state: { targetId: "lower", active: true } });
    await pilot.pointerUp(point(17), 41, point(17.75, 1.85));
    await pilot.pointerUp(point(17), 41);
    expect(events.map(({ type, state }) => [type, state.phase])).toEqual([
      ["start", "dragging"], ["preview", "dragging"], ["commit", "dropping"],
    ]);
    expect(events.at(-1)!.state).toMatchObject({ targetId: "lower", point: point(17), precisePoint: point(17.75, 1.85), active: false });
    expect(events.at(-1)!.state.delta.x).toBeCloseTo(15.5);
    expect(commands).toEqual([]);
  } finally { pilot.dispose(); }
});

it.each(["pointer", "escape", "disabled", "removed", "dispose"] as const)(
  "cancels exactly once on %s and never commits a late release", async (reason) => {
    const { pilot, events, disable, remove } = rig();
    try {
      await pilot.pointerDown(point(2), 9);
      await pilot.pointerMove(point(12), 9);
      if (reason === "pointer") {
        await pilot.pointerCancel(10);
        expect(events).toHaveLength(1);
        await pilot.pointerCancel(9);
      } else if (reason === "escape") await pilot.pressKey("Escape");
      else if (reason === "dispose") pilot.dispose();
      else {
        if (reason === "disabled") disable();
        else remove();
        await pilot.resize({ width: 23, height: 6 });
      }
      if (reason !== "dispose") {
        await pilot.pointerCancel(9);
        await pilot.pointerUp(point(16), 9);
      }
      expect(events.map(({ type }) => type)).toEqual(["start", "cancel"]);
      expect(events[1]!.state).toMatchObject({ pointerId: 9, targetId: "upper", phase: "cancelled", active: false });
    } finally { pilot.dispose(); }
  },
);

it("keeps one Scene drag owner and releases with a null target outside", async () => {
  const { pilot, events } = rig();
  try {
    await pilot.pointerDown(point(2), 1);
    await pilot.pointerMove(point(12), 1);
    await pilot.pointerDown(point(2), 2);
    await pilot.pointerMove(point(12), 2);
    await pilot.pointerUp(point(16), 2);
    expect(events.map(({ type }) => type)).toEqual(["start"]);
    await pilot.pointerUp(point(22), 1);
    expect(events.map(({ type }) => type)).toEqual(["start", "commit"]);
    expect(events.at(-1)!.state.targetId).toBeNull();
  } finally { pilot.dispose(); }
});

it.each(["local", "scene"] as const)("observes edge requests in the %s viewport without scrolling", async (scope) => {
  const events: (CellDragEvent | CellAutoScrollRequest)[] = [];
  const commands: WidgetCommand[] = [];
  const source = <DragSource id="source" payload={payload}
    style={{ position: "absolute", left: 2, top: 1, width: 4, height: 2 }}><Text>Item</Text></DragSource>;
  const pilot = new TestPilot({
    viewport: { width: 26, height: 16 },
    render: () => <Root><Box style={{ width: 26, height: 16 }}>
      {scope === "scene" ? source
        : <ScrollArea id="local" axis="y" style={{ position: "absolute", left: 4, top: 3, width: 12, height: 9 }}>
          <Box style={{ height: 14 }}>{source}</Box>
        </ScrollArea>}
    </Box></Root>,
    onDragStateChange: (event) => events.push(event),
    onAutoScrollRequest: (request) => events.push(request),
    onCommand: (command) => commands.push(command),
  });
  try {
    const { x, y } = pilot.scene("source").layoutBounds;
    const anchor = point(x + 0.25, y + 0.75);
    const viewport = scope === "local"
      ? pilot.scene("local").scrollMetrics!.viewport : pilot.scene().viewport;
    const corner = point(viewport.x + viewport.width - 1, viewport.y);
    const center = point(viewport.x + 4, viewport.y + 4);
    const preciseCorner = point(corner.x + 0.75, corner.y + 0.5);
    const down = (id: number) => pilot.pointerDown(point(x, y), id, anchor);
    const edge = {
      axis: "both", direction: "positive", velocity: 3,
      pointer: corner, velocityX: 3, velocityY: -3,
    };

    await down(71);
    await pilot.pointerMove(corner, 71, preciseCorner);
    expect(events.map((event) => "type" in event ? event.type : event)).toEqual(["start"]);
    await pilot.pointerMove(center, 71);
    expect(events.map((event) => "type" in event ? event.type : event)).toEqual(["start", "preview"]);
    await pilot.pointerMove(corner, 71, preciseCorner);
    await pilot.pointerUp(corner, 71, preciseCorner);
    await pilot.pointerUp(corner, 71);

    await down(72);
    await pilot.pointerMove(center, 72);
    await pilot.pointerMove(corner, 72, preciseCorner);
    await pilot.pointerCancel(72);
    await pilot.pointerMove(corner, 72);
    await pilot.pointerUp(corner, 72);

    expect(events.map((event) => "type" in event ? event.type : event)).toEqual([
      "start", "preview", "preview", edge, "commit", "start", "preview", edge, "cancel",
    ]);
    for (const index of [2, 4, 6, 8]) {
      expect(events[index]).toMatchObject({ state: { origin: anchor, point: corner, precisePoint: preciseCorner,
        delta: point(preciseCorner.x - anchor.x, preciseCorner.y - anchor.y) } });
    }
    expect(commands).toEqual([]);
  } finally { pilot.dispose(); }
});

it("leaves named-list reorder on its existing command path", async () => {
  const events: CellDragEvent[] = [];
  const commands: WidgetCommand[] = [];
  const pilot = new TestPilot({
    viewport: { width: 20, height: 5 },
    render: () => <Root><List id="list" reorderable label="List">
      <ListItem id="first" label="First"><Text>First</Text></ListItem>
      <ListItem id="last" label="Last"><Text>Last</Text></ListItem>
    </List></Root>,
    onCommand: (command) => commands.push(command),
    onDragStateChange: (event) => events.push(event),
  });
  try {
    const first = pilot.scene("first").layoutBounds;
    const last = pilot.scene("last").layoutBounds;
    await pilot.pointerDown(first);
    await pilot.pointerMove(last);
    await pilot.pointerUp(last);
    expect(commands.filter(({ type }) => type === "reorder")).toEqual([
      { type: "reorder", targetId: "first", toIndex: 1 },
    ]);
    expect(events).toEqual([]);
  } finally { pilot.dispose(); }
});
