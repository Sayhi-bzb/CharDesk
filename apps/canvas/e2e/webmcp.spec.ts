import { expect, test, type Page } from "@playwright/test";
import { canvasCodeRows, canvasCodeRowsScript } from "../../../tests/fixtures/canvas-code-draft";
import { fixture as bridgeFixture } from "../../../packages/mcp/test/fixture.mjs";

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
const editableNames = ["canvas_code", "canvas_erase", "canvas_fill", "canvas_history", "canvas_manage", "canvas_read", "canvas_search", "canvas_write", "chardesk_read_materials"];
const readOnlyNames = editableNames.filter((name) => !["canvas_code", "canvas_erase", "canvas_fill", "canvas_history", "canvas_write"].includes(name));

test.describe("WebMCP native Canvas", () => {
  test("discovers only Canvas and Materials capabilities", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    await expect.poll(() => names(page)).toEqual(editableNames);
    const reference = await execute(page, "chardesk_read_materials", {});
    expect(reference).toMatchObject({ format: "text/markdown", content: expect.any(String) });
    expect(reference.content.length).toBeGreaterThan(100);
  });

  test("requires the parameters for each Slide page action and reads back a rename", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    const { canvasId } = await execute(page, "canvas_manage", { action: "create", mode: "slide", name: "Contract test" });
    const { pages } = await execute(page, "canvas_manage", { action: "list_pages", canvasId });
    const { pageId } = pages[0];
    const bounds = [0, 0, 4, 1];
    expect(pageId).toMatch(/^pg-[0-9a-hjkmnp-tv-z]{8}$/);
    expect(await execute(page, "canvas_manage", { action: "rename_page", canvasId, pageId }))
      .toMatchObject({ ok: false, code: "invalid_input", fields: ["/name"] });
    expect(await execute(page, "canvas_manage", { action: "rename_page", canvasId, pageId, name: "Renamed" }))
      .toMatchObject({ pageId, name: "Renamed" });
    expect(await execute(page, "canvas_manage", { action: "list_pages", canvasId }))
      .toMatchObject({ pages: [{ pageId, name: "Renamed" }] });
    await page.reload();
    await ready(page);
    expect(await execute(page, "canvas_manage", { action: "list_pages", canvasId }))
      .toMatchObject({ pages: [{ pageId, name: "Renamed" }] });
    const legacy = await page.evaluate(async ({ canvasId, pageId }) => {
      const module = "/src/app/site-tools/toolReferenceStore.ts";
      const { resolveBrowserToolReferences } = await import(module);
      return resolveBrowserToolReferences(canvasId, { pageId });
    }, { canvasId, pageId });
    expect(legacy.pageId).not.toBe(pageId);
    expect(await execute(page, "canvas_read", { canvasId, pageId: legacy.pageId, bounds }))
      .toMatchObject({ pageId });
    expect(await execute(page, "canvas_manage", { action: "delete_page", canvasId, pageId }))
      .toMatchObject({ ok: false, code: "last_slide", pageId });
    const copy = await execute(page, "canvas_manage", { action: "duplicate_page", pageId });
    expect(copy).toMatchObject({ canvasId, index: 1, active: true });
    expect(copy.pageId).not.toBe(pageId);
    await execute(page, "canvas_write", { canvasId, pageId: copy.pageId, at: [0, 0], content: "Copy" });
    expect(await execute(page, "canvas_read", { canvasId, pageId: copy.pageId, bounds, format: "text" }))
      .toMatchObject({ pageId: copy.pageId, content: "Copy" });
    expect(await execute(page, "canvas_read", { canvasId, pageId, bounds, format: "text" }))
      .toMatchObject({ pageId, content: "    " });
    expect(await execute(page, "canvas_manage", { action: "reorder_page", canvasId, pageId: copy.pageId, index: 0 }))
      .toMatchObject({ pageId: copy.pageId, index: 0 });
    expect(await execute(page, "canvas_manage", { action: "delete_page", canvasId, pageId: copy.pageId }))
      .toMatchObject({ canvasId, pageId: copy.pageId, deleted: true });
    expect(await execute(page, "canvas_read", { canvasId, pageId: copy.pageId, bounds }))
      .toMatchObject({ ok: false });
    await execute(page, "canvas_manage", { action: "create", name: "Other" });
    expect(await execute(page, "canvas_manage", { action: "rename_page", canvasId, pageId, name: "Ignored" }))
      .toMatchObject({ ok: false, code: "canvas_not_active", canvasId });
    expect(await execute(page, "canvas_manage", { action: "list_pages", canvasId }))
      .toMatchObject({ pages: [{ pageId, name: "Renamed" }] });
  });

  test("validates actual browser receipts against the stdio tools list", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    let cleanup: (() => Promise<void>) | undefined;
    try {
      const bridge = await bridgeFixture({ after: (close: () => Promise<void>) => { cleanup = close; } },
        { origin: new URL(page.url()).origin });
      const { pairing } = await bridge.running();
      await page.evaluate(async (url) => {
        const entry = "/src/shared/services/local-agent.ts";
        const { connectLocalAgent } = await import(entry);
        connectLocalAgent(url);
      }, pairing.bridgeUrl);
      await expect.poll(async () => (await bridge.health()).pageReady).toBe(true);
      const client = await bridge.client();
      const { tools } = await client.listTools();
      for (const name of ["canvas_manage", "canvas_code", "canvas_history"])
        expect(tools.find((tool: { name: string }) => tool.name === name)?.outputSchema).toBeDefined();
      expect(tools.find((tool: { name: string }) => tool.name === "canvas_history")?.inputSchema.properties.action.enum)
        .toEqual(["undo"]);
      expect((await client.callTool({ name: "canvas_history", arguments: { action: "list" } })).isError).toBe(true);
      expect((await client.callTool({ name: "canvas_undo", arguments: { operationId: "op-obsolete" } })).isError).toBe(true);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(false);
        return result.structuredContent;
      };
      const { canvasId } = await call("canvas_manage", { action: "create", mode: "slide" });
      const { pages: [{ pageId }] } = await call("canvas_manage", { action: "list_pages", canvasId });
      expect(pageId).toMatch(/^pg-[0-9a-hjkmnp-tv-z]{8}$/);
      const copy = await call("canvas_manage", { action: "duplicate_page", canvasId, pageId });
      expect(copy.pageId).not.toBe(pageId);
      const result = await call("canvas_code", {
        canvasId, pageId: copy.pageId, mode: "apply", script: 'await canvas.write({at:[0,0],content:"A"});',
      });
      expect(result).toMatchObject({
        canvasId, pageId: copy.pageId, changed: true, bounds: [0, 0, 1, 1],
        version: expect.stringMatching(/^v-[0-9a-hjkmnp-tv-z]{8}$/),
        operationId: expect.stringMatching(/^op-[0-9a-hjkmnp-tv-z]{8}$/),
      });
      expect(result).not.toHaveProperty("scriptHash");
      expect(await call("canvas_history", { action: "undo", canvasId, pageId: copy.pageId, operationId: result.operationId }))
        .toMatchObject({ canvasId, pageId: copy.pageId, undone: true });
      expect(await call("canvas_search", { canvasId, pageId: copy.pageId, query: "A" }))
        .toMatchObject({ matches: [] });
      const write = await call("canvas_write", { canvasId, pageId: copy.pageId, at: [0, 0], content: "B" });
      const undo = await call("canvas_code", {
        canvasId, pageId: copy.pageId, mode: "apply", diagnostics: true,
        script: `return await canvas.undo({operationId:${JSON.stringify(write.operationId)}});`,
      });
      expect(undo).toMatchObject({
        result: { undone: true, operationId: write.operationId },
        scriptHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect((await client.callTool({ name: "canvas_history", arguments: {
        action: "undo", canvasId, pageId: copy.pageId, operationId: write.operationId,
      } })).structuredContent).toMatchObject({ ok: false, code: "operation_not_undoable" });
    } finally {
      await cleanup?.();
    }
  });

  test("reuses the target and version of a search across a Canvas switch", async ({ page }) => {
    await page.goto("/?webmcp=polyfill");
    await ready(page);
    const first = await execute(page, "canvas_manage", { action: "create", name: "First" });
    const { version } = await execute(page, "canvas_write", { at: [0, 0], content: "Port" });
    expect(version).toMatch(/^v-[0-9a-hjkmnp-tv-z]{8}$/);
    const { canvasId, matches } = await execute(page, "canvas_search", { query: "Port" });
    expect(canvasId).toBe(first.canvasId);
    expect(await execute(page, "canvas_search", { query: "Port" })).toMatchObject({ canvasId, version });
    const { bounds } = matches[0];
    const second = await execute(page, "canvas_manage", { action: "create", name: "Second" });
    await execute(page, "canvas_write", { at: [0, 0], content: "Other" });
    expect(await execute(page, "canvas_write", {
      canvasId: second.canvasId, at: [0, 0], content: "Wrong scope", baseVersion: version,
    })).toMatchObject({ ok: false, code: "reference_not_found" });
    const fill = await execute(page, "canvas_fill", { canvasId, bounds, baseVersion: version, style: { color: "#2563eb" } });
    expect(fill).toMatchObject({ canvasId, version: expect.any(String), persistence: "saved" });
    expect(fill).not.toHaveProperty("persistedVersion");
    expect(fill.version).not.toBe(version);
    expect(await execute(page, "canvas_read", { canvasId, bounds, include: ["storedStyle"] })).toMatchObject({
      canvasId, version: fill.version, spans: [{ attributes: { storedStyle: { color: "#2563eb" } } }],
    });
    expect(await execute(page, "canvas_read", { bounds, format: "text" })).toMatchObject({ canvasId: second.canvasId, content: "Othe" });
    const conflict = { ok: false, code: "version_conflict", baseVersion: version, currentVersion: fill.version };
    expect(await execute(page, "canvas_erase", { canvasId, bounds, baseVersion: version })).toMatchObject(conflict);
    expect(await execute(page, "canvas_write", { canvasId, at: [0, 0], content: "Lost", baseVersion: version })).toMatchObject(conflict);
    expect(await execute(page, "canvas_fill", { canvasId, bounds, style: {}, baseVersion: version })).toMatchObject(conflict);
    expect(await execute(page, "canvas_history", { action: "undo", canvasId: fill.canvasId, operationId: fill.operationId })).toMatchObject({ canvasId, undone: true });
    const afterUndo = await execute(page, "canvas_read", { canvasId, bounds });
    await page.reload();
    await ready(page);
    expect(await execute(page, "canvas_read", { canvasId, bounds })).toMatchObject({ version: afterUndo.version });
    expect(await execute(page, "canvas_fill", {
      canvasId, bounds, baseVersion: afterUndo.version, style: { color: "#2563eb" },
    })).toMatchObject({ persistence: "saved" });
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
    const found = await execute(page, "canvas_search", { bounds: overview.regions.at(-1), query: "角落🦀" });
    const { bounds } = found.matches[0];
    const corner = await execute(page, "canvas_read", { bounds, level: "exact", format: "text" });
    expect(corner.content).toContain("角落🦀");
    expect(await execute(page, "canvas_fill", { bounds, style: { attrs: { bold: true } } }))
      .toMatchObject({ bounds, styledCells: bounds[2] });
    expect(await execute(page, "canvas_erase", { bounds, at: [680, 240], size: [6, 1] }))
      .toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("bounds") });
    expect(await execute(page, "canvas_erase", { bounds })).toMatchObject({ bounds, erasedCells: 3 });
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
      at: [-4, -2], content: canvasCodeRows.join("\n"), format: "text", writeMode: "replace",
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
