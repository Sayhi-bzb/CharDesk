import { expect, it } from "vitest";
import { reorderGalleryItemsWithSdk } from "./reorder-sdk";

it("projects the SDK's order into a new application array of the original entries", () => {
  const first = { id: "title", label: "Title" };
  const second = { id: "chart", label: "Chart" };
  const third = { id: "notes", label: "Notes" };
  const items = Object.freeze([first, second, third]);

  const forward = reorderGalleryItemsWithSdk(items, "title", 2);
  expect(forward.map(({ id }) => id)).toEqual(["chart", "notes", "title"]);
  expect(forward[0]).toBe(second);
  expect(forward[1]).toBe(third);
  expect(forward[2]).toBe(first);
  expect(reorderGalleryItemsWithSdk(forward, "title", 0)).toEqual(items);
  expect(items.map(({ id }) => id)).toEqual(["title", "chart", "notes"]);
});

it("retains the app's array for invalid and stationary commands", () => {
  const items = [{ id: "title" }, { id: "notes" }];
  for (const target of [-1, 0, 0.5, 2, Infinity]) {
    expect(reorderGalleryItemsWithSdk(items, "title", target)).toBe(items);
  }
  expect(reorderGalleryItemsWithSdk(items, "missing", 1)).toBe(items);
});
