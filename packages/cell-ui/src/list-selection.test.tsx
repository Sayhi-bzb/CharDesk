import { expect, it } from "vitest";
import { List, ListItem, Root } from "./react.js";
import { applyCellListSelectionCommand, createCellListSelection, replaceCellListSelection } from "./selection.js";
import { TestPilot } from "./testing.js";
import { FixedVirtualGrid } from "./virtual.js";

it("uses the same virtual List transaction for semantic activation and keyboard commands without a DOM", async () => {
  const items = [{ id: "a" }, { id: "b", disabled: true }, { id: "c" }, { id: "d" }];
  const indices = new Map(items.map(({ id }, position) => [id, position]));
  const order = { items, indexOf: (id: string) => indices.get(id) };
  let selection = createCellListSelection();
  const pilot = new TestPilot({
    viewport: { width: 20, height: 6 },
    feedback: { activationBlinkCount: 0 },
    render: () => (
      <Root>
        <List id="files" label="Files" selectionMode="multiple">
          {items.map(({ id, disabled }, index) => (
            <ListItem key={id} id={id} label={id} disabled={disabled} focused={id === "a"}
              selected={selection.selectedIds.has(id)} positionInSet={index + 1} setSize={100_000} />
          ))}
        </List>
      </Root>
    ),
    onCommand: (command) => {
      selection = applyCellListSelectionCommand(selection, command, order);
    },
  });
  try {
    expect(pilot.frame.semantics.nodes.get("files")?.multiselectable).toBe(true);
    await pilot.semanticAction("a", "activate");
    await pilot.pressKey("ArrowDown", { modifiers: { shift: true } });
    expect(selection.selectedIds).toEqual(new Set(["a", "c"]));
    expect(pilot.frame.semantics.focusedId).toBe("c");
    await pilot.pressKey("ArrowUp", { modifiers: { shift: true } });
    expect(selection.selectedIds).toEqual(new Set(["a"]));
    expect(selection.commits).toBe(3);
    await pilot.semanticAction("a", "activate");
    expect(selection.selectedIds.size).toBe(0);
    expect(selection.anchor?.id).toBe("a");
    await pilot.semanticAction("b", "activate");
    expect(selection.commits).toBe(4);
    await pilot.pressKey("ArrowDown");
    await pilot.pressKey("ArrowDown", { modifiers: { shift: true } });
    expect(selection.selectedIds).toEqual(new Set(["a", "c", "d"]));
    expect(selection.commits).toBe(5);
    selection = replaceCellListSelection(selection, ["c"]);
    expect(selection.selectedIds).toEqual(new Set(["c"]));
    expect(selection.anchor).toBe(null);
    expect(selection.commits).toBe(5);
  } finally {
    pilot.dispose();
  }
});

it("keeps a position-backed ReadonlySet stable after data moves and supports the Set read contract", () => {
  const items = [{ id: "a" }, { id: "b", disabled: true }, { id: "c" }, { id: "d" }];
  const provider = new FixedVirtualGrid({
    rows: items, columnCount: 1, getRowKey: (item) => item.id, viewport: { width: 1, height: 2 },
  });
  const positions = provider.rowPositionSnapshot();
  const order = { items, positions, indexOf: positions.indexOf };
  const state = applyCellListSelectionCommand(createCellListSelection(["off-list"]), {
    type: "focus", targetId: "d", selectionAnchorId: "a",
  }, order);
  const selected = state.selectedIds;
  expect(selected.size).toBe(4);
  expect(selected.has("b")).toBe(false);
  expect(selected.has("c")).toBe(true);
  const noOp = applyCellListSelectionCommand(state, {
    type: "focus", targetId: "d", selectionAnchorId: "c",
  }, order);
  expect(noOp).toBe(state);

  const nextItems = [{ id: "d" }, { id: "c", disabled: true }, { id: "b" }];
  provider.setRows(nextItems);
  expect(selected.has("c")).toBe(true);
  expect([...selected]).toEqual(["off-list", "a", "c", "d"]);
  expect([...selected.keys()]).toEqual([...selected.values()]);
  expect([...selected.entries()]).toEqual([...selected].map((id) => [id, id]));
  const visited: string[] = [];
  selected.forEach(function (this: string[], value, key, owner) {
    expect(value).toBe(key);
    expect(owner).toBe(selected);
    this.push(value);
  }, visited);
  expect(visited).toEqual([...selected]);

  const nextPositions = provider.rowPositionSnapshot();
  const reversed = applyCellListSelectionCommand(state, {
    type: "focus", targetId: "d", selectionAnchorId: "b",
  }, { items: nextItems, positions: nextPositions, indexOf: nextPositions.indexOf });
  expect(reversed.anchor?.id).toBe("b");
  expect([...reversed.selectedIds]).toEqual(["off-list", "a", "c", "d", "b"]);
  expect(reversed.commits).toBe(2);
  const external = replaceCellListSelection(reversed, ["d"]);
  expect([...external.selectedIds]).toEqual(["d"]);
  expect(external.anchor).toBeNull();
  expect(external.commits).toBe(2);
});
