import { expect, test, type Page } from "@playwright/test";

const cursorPreference = (page: Page) => page.evaluate(async () => {
  const entry = performance.getEntriesByType("resource").find(resource =>
    new URL(resource.name).pathname === "/src/app/compositionRoot.ts"
  );
  if (!entry) return null;
  const { getApplicationEditorHost } = await import(entry.name);
  return getApplicationEditorHost().canvasCursor.getSnapshot();
});

async function openCursorSettings(page: Page) {
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Canvas cursor" })).toBeVisible();
}

async function selectCursorShape(page: Page, label: string) {
  await page.getByRole("combobox", { name: "Canvas cursor" }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

test("Canvas consumes the persisted terminal cursor preference", async ({ page }) => {
  await page.addInitScript(() => {
    const rects: Array<{ width: number; height: number; layer: string }> = [];
    Object.defineProperty(window, "__cursorRects", { value: rects });
    const original = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      if (rects.length > 20_000) rects.splice(0, 10_000);
      rects.push({
        width,
        height,
        layer: this.canvas.dataset.canvasLayer ?? "export",
      });
      original.call(this, x, y, width, height);
    };
  });
  await page.goto("/");
  await expect(page.getByTestId("canvas-editor-surface")).toBeVisible();
  await openCursorSettings(page);

  await page.evaluate("window.__cursorRects.length = 0");
  await selectCursorShape(page, "Bar");
  await expect.poll(() => cursorPreference(page)).toEqual({ shape: "bar", blink: true });
  await expect.poll(() => page.evaluate<boolean>(
    "window.__cursorRects.some(rect => rect.layer === 'interaction' && rect.width <= 2 && rect.height >= 10)"
  )).toBe(true);

  await page.evaluate("window.__cursorRects.length = 0");
  await selectCursorShape(page, "Underline");
  await expect.poll(() => page.evaluate<boolean>(
    "window.__cursorRects.some(rect => rect.layer === 'interaction' && rect.width >= 8 && rect.height <= 2)"
  )).toBe(true);

  await page.getByRole("checkbox", { name: "Blink cursor" }).click();
  await expect.poll(() => cursorPreference(page)).toEqual({ shape: "underline", blink: false });
  await page.keyboard.press("Escape");
  await page.reload();
  await expect.poll(() => cursorPreference(page)).toEqual({ shape: "underline", blink: false });

  await openCursorSettings(page);
  await expect(page.getByRole("combobox", { name: "Canvas cursor" })).toHaveText("Underline");
  await expect(page.getByRole("checkbox", { name: "Blink cursor" })).not.toBeChecked();
});

test("all cursor shapes paint visible pixels on a matching wide Cell background", async ({ page }) => {
  await page.goto("/");
  const changed = await page.evaluate(async () => {
    const { drawCanvasCellIndicator } = await import("../src/widgets/canvas-editor/rendering/canvasCellIndicator");
    const { createGridMapSource } = await import("../src/shared/utils/grid-source");
    const { DEFAULT_CANVAS_FONT_PROFILE } = await import("../src/shared/fonts/canvas-profile");
    const source = createGridMapSource(new Map([
      ["0,0", { char: "界", color: "#8489a1", bgColor: "#cdd6f4", attrs: { inverse: true } }],
    ]));
    const canvas = document.createElement("canvas");
    canvas.width = 36;
    canvas.height = 30;
    const ctx = canvas.getContext("2d")!;
    const sizes = [];
    for (const shape of ["block", "bar", "underline"] as const) {
      ctx.fillStyle = "#8489a1";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const before = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      drawCanvasCellIndicator(ctx, { kind: "terminal-cursor", point: { x: 1, y: 0 }, shape, blink: false }, {
        source, offset: { x: 0, y: 0 }, zoom: 1,
        artifactPalette: { color: "#cdd6f4", background: "#1e1e2e", grid: "#394054" },
        palette: {
          selectionSurface: "#56596d", selectionBorder: "#8489a1",
          textCursorSurface: "rgb(132 137 161)", textCursorForeground: "#1e1e2e",
        },
        fontProfile: DEFAULT_CANVAS_FONT_PROFILE,
      });
      const after = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      sizes.push(after.reduce((changed, value, index) => changed + Number(value !== before[index]), 0));
    }
    return sizes;
  });
  expect(changed).toHaveLength(3);
  expect(changed.every(size => size > 0)).toBe(true);
});
