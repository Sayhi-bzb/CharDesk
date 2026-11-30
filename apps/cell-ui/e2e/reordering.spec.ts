import { expect, test } from "@playwright/test";
import { cellPoint, ownerBounds, readCellProbe } from "./helpers/cell-probe";

test("the Reordering primitive commits indices and preserves focus across keyboard, drag, and cancel", async ({ page }) => {
  await page.goto("/#/primitives/reordering");
  const surface = page.getByLabel("Reordering primitive example");
  const layers = surface.getByRole("listbox", { name: "Layers" });
  const title = layers.getByRole("option", { name: "Title" });
  const order = () => layers.getByRole("option");
  await expect(order()).toHaveText(["Title", "Chart", "Notes"]);

  await title.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(order()).toHaveText(["Chart", "Title", "Notes"]);
  await expect(title).toBeFocused();

  const before = await readCellProbe(surface);
  const source = ownerBounds(before, "primitive-reorder-title");
  const target = ownerBounds(before, "primitive-reorder-notes");
  const start = await cellPoint(surface, source.x, source.y);
  const end = await cellPoint(surface, target.x, target.y);
  const outside = await cellPoint(surface, source.x + 31, source.y, { scrollIntoView: false });

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.move(outside.x, outside.y, { steps: 4 });
  await page.mouse.up();
  await expect(order()).toHaveText(["Chart", "Title", "Notes"]);
  await expect(surface).not.toHaveAttribute("data-cell-manipulating", "true");
  await expect(surface).toHaveAttribute("data-cell-focused", "primitive-reorder-title");

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await expect(order()).toHaveText(["Chart", "Title", "Notes"]);
  await page.mouse.up();
  await expect(order()).toHaveText(["Chart", "Notes", "Title"]);
  await expect(surface).toHaveAttribute("data-cell-focused", "primitive-reorder-title");
  const after = await readCellProbe(surface);
  expect(ownerBounds(after, "primitive-reorder-title").y).toBe(target.y);
});
