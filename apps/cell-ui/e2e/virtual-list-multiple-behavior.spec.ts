import { expect, test, type Locator, type Page } from "@playwright/test";
import { canvasFor, cellPoint, ownerBounds, readCellProbe, readCellProbeWithOwner } from "./helpers/cell-probe";

const MAX_MOUNTED_OPTIONS = 13;
const DISABLED_POSITIONS = new Set([3, 7]);

const optionAt = (listbox: Locator, position: number) =>
  listbox.getByRole("option").and(listbox.locator(`[aria-posinset="${position}"]`));

const readOptions = (listbox: Locator) => listbox.getByRole("option").evaluateAll((options) =>
  options.map((option) => ({
    id: option.getAttribute("data-cell-semantic-id")!,
    position: Number(option.getAttribute("aria-posinset")),
    size: Number(option.getAttribute("aria-setsize")),
    disabled: option.getAttribute("aria-disabled") === "true",
    selected: option.getAttribute("aria-selected"),
  })).sort((left, right) => left.position - right.position)
);

const openList = async (page: Page) => {
  await page.goto("/#/__fixtures/virtualization-multiple");
  const surface = page.locator('[data-cell-surface][data-cell-probe="virtualization-multiple"]');
  const listbox = surface.getByRole("listbox");
  await expect(listbox).toHaveAttribute("aria-multiselectable", "true");
  await expect(optionAt(listbox, 1)).toHaveAttribute("aria-setsize", "100000");
  const commits = page.locator("[data-selection-commits]");
  await expect(commits).toHaveAttribute("data-selection-commits", "0");
  return { surface, listbox, commits };
};

const pointAt = async (surface: Locator, option: Locator) => {
  const id = await option.getAttribute("data-cell-semantic-id");
  if (!id) throw new Error("Expected a semantic option ID.");
  const bounds = ownerBounds(await readCellProbeWithOwner(surface, id), id);
  return cellPoint(surface, bounds.x + (bounds.width - 1) / 2, bounds.y);
};

const expectSelection = async (
  surface: Locator,
  listbox: Locator,
  isSelected: (position: number) => boolean,
) => {
  await expect.poll(async () => {
    const options = await readOptions(listbox);
    const probe = await readCellProbe(surface);
    const visibleOwners = new Set(probe.cells.map((cell) => cell.ownerId));
    const markedOwners = new Set(probe.cells.filter((cell) => cell.text === "✓").map((cell) => cell.ownerId));
    const mismatches = options.flatMap(({ id, position, size, disabled, selected }) => {
      const expectedDisabled = DISABLED_POSITIONS.has(position);
      const expected = !expectedDisabled && isSelected(position);
      const agrees = selected === String(expected)
        && (!visibleOwners.has(id) || markedOwners.has(id) === expected);
      return size === 100_000 && position > 0 && position <= size && disabled === expectedDisabled && agrees
        ? []
        : [{ position, size, disabled, selected, marked: markedOwners.has(id), expected }];
    });
    return {
      hasOptions: options.length > 0,
      bounded: options.length <= MAX_MOUNTED_OPTIONS,
      mismatches,
    };
  }).toEqual({ hasOptions: true, bounded: true, mismatches: [] });
};

const expectFocus = async (surface: Locator, listbox: Locator, position: number) => {
  const option = optionAt(listbox, position);
  await expect(option).toBeFocused();
  const id = await option.getAttribute("data-cell-semantic-id");
  await expect.poll(async () => (await readCellProbe(surface)).focusedId).toBe(id);
};

test("virtual multiple List toggles via Canvas, keyboard and semantic activation", async ({ page }) => {
  const { surface, listbox, commits } = await openList(page);
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "0");
  const initial = await readCellProbe(surface);
  const visibleIds = new Set(initial.cells.map((cell) => cell.ownerId));
  const visibleOptions = (await readOptions(listbox)).filter(({ id }) => visibleIds.has(id));
  const enabled = visibleOptions.filter(({ disabled }) => !disabled);
  expect(enabled.length).toBeGreaterThanOrEqual(2);
  const [first, second] = enabled;
  if (!first || !second) throw new Error("Expected two visible enabled options.");
  const firstPoint = await pointAt(surface, optionAt(listbox, first.position));
  const secondPoint = await pointAt(surface, optionAt(listbox, second.position));

  await page.mouse.click(firstPoint.x, firstPoint.y);
  await expectSelection(surface, listbox, (position) => position === first.position);
  await expect(commits).toHaveAttribute("data-selection-commits", "1");

  const modifier = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform)) ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.click(secondPoint.x, secondPoint.y);
  await page.keyboard.up(modifier);
  await expectFocus(surface, listbox, second.position);
  await expectSelection(surface, listbox, (position) => position === first.position || position === second.position);
  await expect(commits).toHaveAttribute("data-selection-commits", "2");

  await page.keyboard.press("Enter");
  await expectSelection(surface, listbox, (position) => position === first.position);
  await expect(commits).toHaveAttribute("data-selection-commits", "3");
  await optionAt(listbox, first.position).dispatchEvent("click");
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "4");

  await optionAt(listbox, first.position).focus();
  await page.keyboard.press("Space");
  await expectSelection(surface, listbox, (position) => position === first.position);
  await expect(commits).toHaveAttribute("data-selection-commits", "5");
  await page.keyboard.press("Space");
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "6");

  const canvas = canvasFor(surface);
  await canvas.evaluate((element) => {
    element.addEventListener("pointerdown", (event) => {
      if (event instanceof PointerEvent) element.setAttribute("data-test-pointer-id", String(event.pointerId));
    }, { once: true });
  });
  await page.mouse.move(firstPoint.x, firstPoint.y);
  await page.mouse.down();
  const pointerId = await canvas.getAttribute("data-test-pointer-id");
  expect(pointerId).not.toBeNull();
  await canvas.dispatchEvent("pointercancel", { pointerId: Number(pointerId), pointerType: "mouse" });
  await page.mouse.up();
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "6");
  await page.mouse.click(firstPoint.x, firstPoint.y);
  await expectSelection(surface, listbox, (position) => position === first.position);
  await expect(commits).toHaveAttribute("data-selection-commits", "7");
});

test("virtual multiple List extends across windows and keeps the anchor when the range retracts", async ({ page }) => {
  const { surface, listbox, commits } = await openList(page);
  const initial = await readCellProbe(surface);
  const visibleIds = new Set(initial.cells.map((cell) => cell.ownerId));
  const enabled = (await readOptions(listbox)).filter(({ id, disabled }) => visibleIds.has(id) && !disabled);
  expect(enabled.length).toBeGreaterThanOrEqual(4);
  const [retained, reverseTarget, anchor, pointerEndpoint] = enabled;
  if (!retained || !reverseTarget || !anchor || !pointerEndpoint) {
    throw new Error("Expected four visible enabled options.");
  }
  const retainedPoint = await pointAt(surface, optionAt(listbox, retained.position));
  const anchorPoint = await pointAt(surface, optionAt(listbox, anchor.position));
  const endpointPoint = await pointAt(surface, optionAt(listbox, pointerEndpoint.position));
  await page.mouse.click(retainedPoint.x, retainedPoint.y);
  await page.mouse.click(anchorPoint.x, anchorPoint.y);
  await expectSelection(surface, listbox, (position) => position === retained.position || position === anchor.position);

  await page.keyboard.down("Shift");
  await page.mouse.click(endpointPoint.x, endpointPoint.y);
  await page.keyboard.up("Shift");
  await expectFocus(surface, listbox, pointerEndpoint.position);

  const selectedThrough = (endpoint: number) => (position: number) => position === retained.position
    || (position >= Math.min(anchor.position, endpoint) && position <= Math.max(anchor.position, endpoint));
  await expectSelection(surface, listbox, selectedThrough(pointerEndpoint.position));
  await expect(commits).toHaveAttribute("data-selection-commits", "3");

  for (let index = 0; index < 20; index += 1) {
    await page.keyboard.press("Shift+ArrowDown");
  }
  const expandedPosition = Number(await listbox.getByRole("option").and(page.locator(":focus")).getAttribute("aria-posinset"));
  expect(expandedPosition).toBeGreaterThanOrEqual(pointerEndpoint.position + 20);
  await expectFocus(surface, listbox, expandedPosition);
  await expect(optionAt(listbox, anchor.position)).toHaveCount(0);
  await expectSelection(surface, listbox, selectedThrough(expandedPosition));
  await expect(commits).toHaveAttribute("data-selection-commits", "23");

  await page.keyboard.press("Shift+ArrowUp");
  const retractedPosition = Number(await listbox.getByRole("option").and(page.locator(":focus")).getAttribute("aria-posinset"));
  expect(retractedPosition).toBeLessThan(expandedPosition);
  await expect(optionAt(listbox, expandedPosition)).toHaveAttribute("aria-selected", "false");
  await expectSelection(surface, listbox, selectedThrough(retractedPosition));

  await page.keyboard.press("PageUp");
  await expectSelection(surface, listbox, selectedThrough(retractedPosition));
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageUp");
  await expect(optionAt(listbox, anchor.position)).toHaveAttribute("aria-selected", "true");
  await expect(commits).toHaveAttribute("data-selection-commits", "24");
  await expectSelection(surface, listbox, selectedThrough(retractedPosition));

  const reversePoint = await pointAt(surface, optionAt(listbox, reverseTarget.position));
  await page.keyboard.down("Shift");
  await page.mouse.click(reversePoint.x, reversePoint.y);
  await page.keyboard.up("Shift");
  await expectFocus(surface, listbox, reverseTarget.position);
  await expectSelection(surface, listbox, selectedThrough(reverseTarget.position));
  await expect(commits).toHaveAttribute("data-selection-commits", "25");
});

test("virtual multiple List uses pre-action focus for an empty range and ignores disabled activation", async ({ page }) => {
  const { surface, listbox, commits } = await openList(page);
  await surface.focus();
  await page.keyboard.press("ArrowDown");
  const focusedOption = listbox.getByRole("option").and(page.locator(":focus"));
  const start = Number(await focusedOption.getAttribute("aria-posinset"));
  expect(start).toBe(2);
  await expectSelection(surface, listbox, () => false);
  await page.keyboard.press("Shift+ArrowDown");
  const end = Number(await focusedOption.getAttribute("aria-posinset"));
  expect(end).toBe(4);
  await expectFocus(surface, listbox, end);
  const isInRange = (position: number) => position >= start && position <= end;
  await expectSelection(surface, listbox, isInRange);

  const disabledOption = optionAt(listbox, 3);
  await expect(disabledOption).toHaveAttribute("aria-disabled", "true");
  await expect(disabledOption).toHaveAttribute("aria-selected", "false");
  const disabledPoint = await pointAt(surface, disabledOption);
  await page.mouse.click(disabledPoint.x, disabledPoint.y);
  await expect(commits).toHaveAttribute("data-selection-commits", "1");
  await disabledOption.dispatchEvent("click");
  await expect(commits).toHaveAttribute("data-selection-commits", "1");
  await expectSelection(surface, listbox, isInRange);

  const beforeScroll = await readOptions(listbox);
  await page.mouse.move(disabledPoint.x, disabledPoint.y);
  await page.mouse.wheel(0, 1200);
  await expect.poll(readMountedPositions).not.toEqual(beforeScroll.map(({ position }) => position));
  await expectSelection(surface, listbox, isInRange);
  await page.mouse.wheel(0, -2400);
  await expect(optionAt(listbox, start)).toHaveAttribute("aria-selected", "true");
  await expectSelection(surface, listbox, isInRange);
  await expect(commits).toHaveAttribute("data-selection-commits", "1");

  await optionAt(listbox, 6).focus();
  await page.getByRole("button", { name: "Replace selection", exact: true }).click();
  await expectSelection(surface, listbox, (position) => position === 2);
  await expect(commits).toHaveAttribute("data-selection-commits", "1");
  await optionAt(listbox, 6).focus();
  await page.keyboard.press("Shift+ArrowDown");
  await expectFocus(surface, listbox, 8);
  await expectSelection(surface, listbox, (position) => position === 2 || position === 6 || position === 8);
  await expect(commits).toHaveAttribute("data-selection-commits", "2");

  async function readMountedPositions() {
    return (await readOptions(listbox)).map(({ position }) => position);
  }
});

test("virtual multiple List retains the toggle anchor after the last selection clears", async ({ page }) => {
  const { surface, listbox, commits } = await openList(page);
  await surface.focus();
  await expectFocus(surface, listbox, 1);

  await page.keyboard.press("Space");
  await expectSelection(surface, listbox, (position) => position === 1);
  await page.keyboard.press("Space");
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "2");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expectFocus(surface, listbox, 4);
  await expectSelection(surface, listbox, () => false);
  await expect(commits).toHaveAttribute("data-selection-commits", "2");

  await page.keyboard.press("Shift+ArrowDown");
  await expectFocus(surface, listbox, 5);
  await expectSelection(surface, listbox, (position) => position <= 5);
  await expect(commits).toHaveAttribute("data-selection-commits", "3");
});
