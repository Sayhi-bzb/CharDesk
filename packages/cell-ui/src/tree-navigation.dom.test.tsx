import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it } from "vitest";
import { useCellTreeState, type CellTreeItem } from "./browser-collections.js";

import { SemanticDom } from "./browser.js";
import { CellUiRuntime, Root, Text } from "./index.js";
import { Tree, TreeItem } from "./react.js";

afterEach(cleanup);

it("restores nested expansion after the visible parent is collapsed and reopened", () => {
  const file = { id: "file", label: "file.txt" };
  const subfolder = { id: "subfolder", label: "subfolder", children: [file] };
  const folder = { id: "folder", label: "folder", children: [subfolder] };
  const leaf = { id: "other", label: "other", children: [] };
  const items: readonly CellTreeItem[] = [folder, leaf];
  const { result } = renderHook(() => useCellTreeState(items, { defaultExpandedIds: ["subfolder"] }));
  const ids = () => result.current.rows.map(({ item }) => item.id);

  expect(ids()).toEqual(["folder", "other"]);
  expect(result.current.rows[1]).toMatchObject({ hasChildren: false, expanded: false });
  act(() => result.current.dispatch({ type: "set-expanded", targetId: "folder", expanded: true }));
  expect(ids()).toEqual(["folder", "subfolder", "file", "other"]);
  expect(result.current.rows[2]).toMatchObject({ item: file, level: 3, parentId: "subfolder" });

  act(() => result.current.dispatch({ type: "set-expanded", targetId: "folder", expanded: false }));
  expect(ids()).toEqual(["folder", "other"]);
  expect([...result.current.expandedIds]).toEqual(["subfolder"]);

  act(() => result.current.dispatch({ type: "set-expanded", targetId: "folder", expanded: true }));
  expect(ids()).toEqual(["folder", "subfolder", "file", "other"]);
});

it("shares Files expansion across Cell commands, semantic nodes and Agent", async () => {
  const items: readonly CellTreeItem[] = [
    { id: "src", label: "src", children: [{ id: "file", label: "index.ts" }] },
    { id: "locked", label: "locked", disabled: true, children: [{ id: "secret", label: "locked.txt" }] },
  ];
  const runtime = new CellUiRuntime({ viewport: { width: 26, height: 6 } });
  const agent = createAgent({ allow: (step) => step.action !== "collapseAll" });
  let dispatch: ReturnType<typeof useCellTreeState>["dispatch"];
  let buffer = "";
  function Files() {
    const tree = useCellTreeState(items, { treeId: "files" });
    dispatch = tree.dispatch;
    const frame = runtime.render(
      <Root><Tree id="files" label="Files">
        {tree.rows.map(({ item, level, parentId, hasChildren, expanded }) => (
          <TreeItem id={item.id} key={item.id} label={item.label} level={level} parentItemId={parentId ?? undefined}
            hasChildren={hasChildren} expanded={expanded} disabled={item.disabled}><Text>{item.label}</Text></TreeItem>
        ))}
      </Tree></Root>,
    );
    buffer = frame.buffer.toText();
    return <SemanticDom snapshot={frame.semantics} renderSemanticNode={tree.renderSemanticNode}
      onAction={(id, action) => {
        if (action === "expand" || action === "collapse") {
          dispatch({ type: "set-expanded", targetId: id, expanded: action === "expand" });
        }
      }} />;
  }

  const view = render(<Files />);
  try {
    const { ref } = agent.snapshot().find(({ label }) => label === "Files")!;
    expect(await agent.query({ within: ref })).toEqual([expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ value: "src" })]),
    })]);
    const src = screen.getByRole("treeitem", { name: "src" });
    fireEvent.click(src);
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(buffer).toContain("index.ts");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, expanded: ["src"] })]));

    const run = async (action: string, args?: string[]) => {
      let result!: Awaited<ReturnType<typeof agent.act>>;
      await act(async () => { result = await agent.act({ steps: [{ ref, action, args }] }); });
      return result;
    };
    expect(await run("collapseAll")).toMatchObject({ ok: false });
    expect(await run("expand", ["locked"])).toMatchObject({ steps: [{ result: false }] });
    expect(await run("expand", ["file"])).toMatchObject({ steps: [{ result: false }] });
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("locked.txt")).toBeNull();
    expect(await run("collapse", ["src"])).toMatchObject({ ok: true });
    expect(src.getAttribute("aria-expanded")).toBe("false");
    expect(buffer).not.toContain("index.ts");
    act(() => dispatch({ type: "set-expanded", targetId: "src", expanded: true }));
    expect(screen.getByRole("treeitem", { name: "index.ts" })).toBeDefined();
  } finally {
    view.unmount();
    runtime.dispose();
  }
});
