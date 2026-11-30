import { expect, it } from "vitest";
import { List, ListItem, Root } from "./react.js";
import { applyCellListSelectionCommand, createCellListSelection, replaceCellListSelection } from "./selection.js";
import { TestPilot } from "./testing.js";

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
