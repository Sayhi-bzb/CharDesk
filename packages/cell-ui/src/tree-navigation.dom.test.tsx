import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useCellTreeState, type CellTreeItem } from "./browser-collections.js";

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
