import { expect, test } from "@playwright/test";
import { cellPoint, ownerBounds, readCellProbeWithOwner } from "./helpers/cell-probe";

test("cancelling a virtual multi-select press retains pointer focus without showing it", async ({ page }) => {
  await page.goto("/#/__fixtures/virtualization-multiple");
  const surface = page.locator('[data-cell-surface][data-cell-probe="virtualization-multiple"]');
  const list = surface.getByRole("listbox", { name: "Virtual files" });
  const first = list.locator('[role="option"][aria-posinset="1"]');
  const disabled = list.locator('[role="option"][aria-posinset="3"]');
  const commits = page.locator("[data-selection-commits]");
  await expect(first).toHaveAttribute("aria-setsize", "100000");
  await expect(disabled).toHaveAttribute("aria-disabled", "true");
  await expect(commits).toHaveAttribute("data-selection-commits", "0");

  const pointAt = async (id: string) => {
    const { x, y, width } = ownerBounds(await readCellProbeWithOwner(surface, id), id);
    return cellPoint(surface, x + (width - 1) / 2, y);
  };
  await expect(first).toHaveAttribute("data-cell-semantic-id", "virtual-file-0");
  await expect(disabled).toHaveAttribute("data-cell-semantic-id", "virtual-file-2");
  const start = await pointAt("virtual-file-0");
  const outsidePress = await pointAt("virtual-file-2");

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expect(surface).toHaveAttribute("data-cell-press-active", "virtual-file-0");
  await page.mouse.move(outsidePress.x, outsidePress.y);
  await expect(surface).not.toHaveAttribute("data-cell-press-active");
  await page.mouse.up();
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
  });

  await expect(commits).toHaveAttribute("data-selection-commits", "0");
  await expect(list.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
  await expect(surface).toHaveAttribute("data-cell-focused", "virtual-file-0");
  await expect(first).toBeFocused();
  await expect(surface).not.toHaveAttribute("data-cell-focus-visible");
});
