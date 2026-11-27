import { expect, it } from "vitest";
import { reorderCellItems } from "./reorder.js";

it("moves an item by stable id without mutating app data", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(reorderCellItems(items, "a", 2).map((item) => item.id)).toEqual(["b", "c", "a"]);
  expect(items.map((item) => item.id)).toEqual(["a", "b", "c"]);
  expect(reorderCellItems(items, "missing", 2)).toBe(items);
});

it("keeps the same array for invalid and stationary moves and preserves object identity", () => {
  const items = Object.freeze([{ id: "a" }, { id: "b" }, { id: "c" }]);
  const [a, b, c] = items;
  const result = reorderCellItems(items, "c", 0);
  expect([result[0] === c, result[1] === a, result[2] === b]).toEqual([true, true, true]);
  for (const index of [-1, 0, 3, 1.5, Infinity, NaN]) {
    expect(reorderCellItems(items, "a", index)).toBe(items);
  }
});

it("uses the first matching id if application data contains duplicates", () => {
  const items = [{ id: "a", label: "First" }, { id: "b", label: "Middle" }, { id: "a", label: "Last" }];
  expect(reorderCellItems(items, "a", 2).map(({ label }) => label)).toEqual(["Middle", "Last", "First"]);
});
