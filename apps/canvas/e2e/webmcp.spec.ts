import { expect, test, type Page } from "@playwright/test";
import { canvasCodeRows, canvasCodeRowsScript } from "../../../tests/fixtures/canvas-code-draft";

const execute = (page: Page, name: string, input: Record<string, unknown>) =>
  page.evaluate(async ({ name, input }) => {
    const context = (document as Document & { modelContext?: {
      getTools(): Promise<Array<{ name: string }>>;
      executeTool(tool: { name: string }, input: string): Promise<unknown>;
    } }).modelContext!;
    const tool = (await context.getTools()).find((item) => item.name === name);
    if (!tool) throw new Error("Tool unavailable: " + name);
    const output = await context.executeTool(tool, JSON.stringify(input));
    return typeof output === "string" ? JSON.parse(output) : output;
  }, { name, input });

const names = (page: Page) => page.evaluate(async () => {
  const context = (document as Document & { modelContext?: {
    getTools(): Promise<Array<{ name: string }>>;
  } }).modelContext;
  return context ? (await context.getTools()).map((tool) => tool.name).sort() : [];
});
const ready = async (page: Page) => {
  await expect(page.locator("html")).toHaveAttribute("data-webmcp-status", "ready");
};
const editableNames = ["canvas_code", "canvas_erase", "canvas_fill", "canvas_manage", "canvas_read", "canvas_search", "canvas_undo", "canvas_write", "chardesk_read_materials"];
const readOnlyNames = editableNames.filter((name) => !["canvas_code", "canvas_erase", "canvas_fill", "canvas_undo", "canvas_write"].includes(name));

test.describe("WebMCP native Canvas", () => {
  test("discovers only Canvas and Materials capabilities", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    await expect.poll(() => names(page)).toEqual(editableNames);
    const reference = await execute(page, "chardesk_read_materials", {});
    expect(reference).toMatchObject({ format: "text/markdown", content: expect.any(String) });
    expect(reference.content.length).toBeGreaterThan(100);
  });

  test("reads and pans without changing the human camera", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    await execute(page, "canvas_write", { at: [-20, -10], content: "**Sample**", format: "markdown" });
    const zoom = await page.getByTestId("zoom-reset").textContent();
    const text = await execute(page, "canvas_read", { viewport: [-20, -10, 80, 24], include: ["appearance"] });
    expect(text).toMatchObject({ level: "exact" });
    expect(text.content).toContain("Sample");
    expect(text.spans[0].attributes.appearance.foreground).toBeTruthy();
    const image = await execute(page, "canvas_read", { viewport: [-20, -10, 8, 2], format: "image", detail: "low" });
    expect(image).toMatchObject({ format: "image", contentBlocks: [{ type: "image", mimeType: "image/png", width: 72, height: 40, scale: 1 }] });
    expect(image.contentBlocks[0].data).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const moved = await execute(page, "canvas_read", { viewport: [10, -10, 80, 24] });
    expect(moved.viewport[0]).toBe(text.viewport[0] + 30);
    expect(await execute(page, "canvas_read", { viewport: [-20, -10, 160, 48] }))
      .toMatchObject({ level: "overview", sampleSize: 2 });
    await execute(page, "canvas_write", { at: [680, 240], content: "角落🦀" });
    const overview = await execute(page, "canvas_read", { scope: "canvas" });
    expect(overview).toMatchObject({ level: "overview", scope: "canvas", regions: expect.arrayContaining([[586, 201, 100, 40]]) });
    const corner = await execute(page, "canvas_read", { viewport: overview.regions.at(-1), level: "exact", format: "text" });
    expect(corner.content).toContain("角落🦀");
    await expect(page.getByTestId("zoom-reset")).toHaveText(zoom!);
  });

  test("writes rendered Unicode and searches the resulting Cells", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    const written = await execute(page, "canvas_write", { at: [-20, -10], content: "Hello, 世界\nABCD" });
    expect(written).toMatchObject({ bounds: [-20, -10, 11, 2] });
    expect((await execute(page, "canvas_read", { viewport: written.bounds })).content).toContain("Hello, 世界");
    await execute(page, "canvas_write", { at: [-20, -9], content: "X " });
    expect((await execute(page, "canvas_read", { viewport: [-20, -9, 4, 1] })).content).toContain("XBCD");
    const markdown = await execute(page, "canvas_write", { at: [100, 50], content: "**Rendered** [link](https://example.com)", format: "markdown", writeMode: "replace" });
    const rendered = await execute(page, "canvas_read", { viewport: markdown.bounds });
    expect(rendered.content).toContain("**Rendered** [link](<https://example.com>)");
    expect((await execute(page, "canvas_search", { query: "Rendered" })).matches).toHaveLength(1);
  });

  test("copies exact rows through Canvas Code and reads the applied result", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    await execute(page, "canvas_write", {
      at: [-4, -2], content: canvasCodeRows.join("\n"), format: "raw", writeMode: "replace",
    });
    expect(await execute(page, "canvas_code", { mode: "apply", script: canvasCodeRowsScript }))
      .toMatchObject({ changed: true, result: { source: canvasCodeRows, copy: canvasCodeRows, bounds: [10, 6, 8, 3] } });
    expect(await execute(page, "canvas_read", { viewport: [10, 6, 8, 3], format: "text" }))
      .toMatchObject({ content: canvasCodeRows.join("\n") });
  });

  test("registers independently in top-level pages", async ({ context, page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    const second = await context.newPage();
    await second.goto("/?webmcp=polyfill");
    await ready(second);
    await expect.poll(() => names(second)).toEqual(editableNames);
    await page.close();
    await expect.poll(() => names(second)).toEqual(editableNames);
  });

  test("local document previews expose no write or legacy file tools", async ({ page }) => {
    await page.goto("/s/0123456789abcdefABCDEF/?webmcp=polyfill");
    await ready(page);
    await expect.poll(() => names(page)).toEqual(readOnlyNames);
  });

  test("retired routes without identity return to Workspace and create nothing", async ({ page }) => {
    await page.goto("/blackboard?webmcp=polyfill");
    await expect(page).toHaveURL(/workspace$/);
    await expect(page.getByRole("table", { name: "My workspace" })).toBeVisible();
    await expect(page.locator('[data-work-kind="retired"]')).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-webmcp-status", "disposed");
  });
});
