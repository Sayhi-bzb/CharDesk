import { afterEach, describe, expect, it } from "vitest";
import { CHARDESK_DARK_CONTENT_THEME } from "@chardesk/rendering/theme";
import { createSelectionCommandFactory } from "@/domains/actions/public";
import { createCanvasRuntime, type CanvasRuntime } from "@/domains/canvas/public";
import { createCanvasReadTool, createCanvasWriteTool, createCanvasSearchTool, createCanvasPreviewWriteTool, createCanvasEraseTool, createCanvasFillTool, createCanvasHistoryTool, createCanvasManageTool } from "./canvasTools";
import { createTextRenderingRuntime, DEFAULT_TEXT_RENDER_PROFILE } from "@/domains/document/public";
const runtime = createTextRenderingRuntime();
runtime.setProfile({ ...DEFAULT_TEXT_RENDER_PROFILE, mode: "raw" });
const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "light" as const }) };

describe("Canvas writing tool", () => {
  const runtimes: CanvasRuntime[] = [];
  afterEach(() => runtimes.splice(0).forEach((runtime) => runtime.dispose()));
  const host = (welcome = false) => {
    const canvas = createCanvasRuntime({
      persistence: false,
      selectionCommands: createSelectionCommandFactory({ renderClipboardText: async () => ({ kind: "spans", renderer: "raw", pipeline: [], rows: [], width: 0, height: 0, diagnostics: [] }) }),
      parseSessionSource: async () => ({ mode: "freeform", grid: [] }),
      initialSessions: [welcome
        ? { id: "welcome", name: "Welcome", mode: "freeform", storagePolicy: "ephemeral", grid: [["0,0", { char: "A", color: "#000000" }]] }
        : { id: "canvas-a", name: "A", mode: "freeform", grid: [] }],
    });
    runtimes.push(canvas);
    return canvas;
  };

  it.each([
    ["write", createCanvasWriteTool, { at: [0, 0], content: "B" }],
    ["fill", createCanvasFillTool, { at: [0, 0], size: [1, 1], style: { color: "#ff0000" } }],
    ["erase", createCanvasEraseTool, { at: [0, 0], size: [1, 1] }],
  ] as const)("%s returns an undoable receipt for the saved Welcome copy", async (_, createTool, input) => {
    const canvas = host(true);
    const result = await createTool(canvas).execute(input);
    const canvasId = canvas.getState().activeCanvasId;
    expect(canvasId).not.toBe("welcome");
    expect(result).toMatchObject({ canvasId, changed: true, operationId: expect.any(String) });
    const { operationId } = result as { operationId: string };
    expect(await createCanvasHistoryTool(canvas).execute({ action: "undo", canvasId, operationId })).toMatchObject({ undone: true });
    expect(canvas.getState().contentSurface.reader.get({ x: 0, y: 0 })).toMatchObject({ char: "A", color: "#000000" });
  });

  it("renders a real preview without mutating the Canvas", async () => {
    const canvas = host();
    const runtime = createTextRenderingRuntime();
    runtime.setProfile({ ...DEFAULT_TEXT_RENDER_PROFILE, mode: "markdown" });
    const preview = createCanvasPreviewWriteTool(canvas, {
      render: runtime.renderCompact,
      getProfile: runtime.getProfile,
      getContext: () => ({ themeMode: "light" as const }),
    });
    const result = await preview.execute({ at: [-4, 3], content: "**Hello**", format: "markdown" });
    expect(result).toMatchObject({ preview: true, bounds: [-4, 3, 5, 1], writtenCells: 5 });
    expect(result).toMatchObject({ rendered: { kind: "spans", rows: expect.any(Array) } });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });

  it.each([
    ["[链接](https://example.test/path)", "链接"],
    ["[链接](https://example.test/path) ([https://example.test/path](https://example.test/path))", "链接 (https://example.test/path)"],
  ])("round-trips Markdown links without growing visible URL suffixes", async (content, expectedText) => {
    const canvas = host();
    const write = createCanvasWriteTool(canvas, rendering);
    const read = createCanvasReadTool(canvas, rendering);
    let material = content;
    let firstRead: string | undefined;
    for (let y = 0; y < 3; y++) {
      const { bounds } = await write.execute({
        at: [0, y], content: material, format: "markdown", writeMode: "replace",
      }) as { bounds: [number, number, number, number] };
      expect(await read.execute({ viewport: bounds, format: "text" })).toMatchObject({ content: expectedText });
      const result = await read.execute({ viewport: bounds, include: ["semantics"] }) as { content: string };
      expect(result).toMatchObject({
        spans: expect.arrayContaining([
          expect.objectContaining({ x: 0, y, width: 4, attributes: {
            semantics: expect.objectContaining({ href: "https://example.test/path" }),
          } }),
        ]),
      });
      firstRead ??= result.content;
      expect(result.content).toBe(firstRead);
      material = result.content;
    }
  });

  it.each(["patch", "replace", undefined] as const)("uses identical preview/apply whitespace semantics for %s", async (writeMode) => {
    const canvas = host();
    const args = { at: [10, 3], content: "\u001b[0m \u001b[38;2;120;180;180m▀\u001b[0m \u001b[38;2;90;120;150;48;2;20;40;60m▀\u001b[0m \u001b[48;2;30;50;70m \u001b[0m", format: "ansi", ...(writeMode ? { writeMode } : {}) };
    const preview = await createCanvasPreviewWriteTool(canvas, rendering).execute(args);
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
    const written = writeMode === "replace" ? 6 : 3;
    expect(preview).toMatchObject({ writtenCells: written, skippedWhitespaceCells: 6-written });
    const applied = await createCanvasWriteTool(canvas, rendering).execute(args);
    expect(applied).toMatchObject({ writtenCells: written, skippedWhitespaceCells: 6-written });
    const reader = canvas.getState().contentSurface.reader;
    expect(reader.getCell({ x: 10, y: 3 }) === undefined).toBe(writeMode !== "replace");
    expect(reader.getCell({ x: 11, y: 3 })).toMatchObject({ char: "▀", color: "#78b4b4" });
    expect(reader.getCell({ x: 13, y: 3 })).toMatchObject({ char: "▀", color: "#5a7896", bgColor: "#14283c" });
    expect(reader.getCell({ x: 15, y: 3 })).toMatchObject({ char: " ", bgColor: "#1e3246" });
  });

  it("preserves existing content under patch whitespace and rejects invalid modes before mutation", async () => {
    const canvas = host();
    await createCanvasWriteTool(canvas).execute({ at: [0,0], content: "ABC" });
    const render = createCanvasWriteTool(canvas, rendering);
    expect(await render.execute({ at:[0,0], content:" X ", format:"text", writeMode:"patch" })).toMatchObject({ writtenCells:1, skippedWhitespaceCells:2 });
    const reader = canvas.getState().contentSurface.reader;
    expect([0,1,2].map(x=>reader.getCell({x,y:0})?.char).join("")).toBe("AXC");
    for (const tool of [render, createCanvasPreviewWriteTool(canvas,rendering)]) {
      expect(await tool.execute({ at:[0,0], content:"Z", writeMode:"invalid" })).toMatchObject({ ok:false, code:"invalid_input" });
    }
    expect(reader.getCell({x:0,y:0})?.char).toBe("A");
  });

  it.each([createCanvasWriteTool, createCanvasPreviewWriteTool])(
    "rejects retired formats and defaults to literal text", async (createTool) => {
      const canvas = host();
      const runtime = createTextRenderingRuntime({ storage: false });
      runtime.setProfile({ ...DEFAULT_TEXT_RENDER_PROFILE, mode: "raw" });
      const tool = createTool(canvas, {
        render: runtime.renderCompact,
        getProfile: runtime.getProfile,
        getContext: () => ({ themeMode: "light" as const }),
      });
      const content = "**Body**";
      for (const format of ["auto", "raw"]) {
        expect(await tool.execute({ at: [0, 0], content, format }))
          .toMatchObject({ ok: false, code: "invalid_input" });
      }
      expect(await tool.execute({ at: [10, 0], content }))
        .toMatchObject({ bounds: [10, 0, 8, 1] });
    },
  );

  it.each([createCanvasWriteTool, createCanvasPreviewWriteTool])(
    "preserves diagram indentation in literal and fenced text", async (createTool) => {
      const canvas = host();
      const tool = createTool(canvas, rendering);
      const content = "    ┌─┐\n    │A│\n    └─┘";
      expect(await tool.execute({ at: [0, 0], content, format: "text" }))
        .toMatchObject({ bounds: [4, 0, 3, 3] });
      expect(await tool.execute({ at: [10, 0], content, format: "text", writeMode: "replace" }))
        .toMatchObject({ bounds: [10, 0, 7, 3] });
      expect(await tool.execute({ at: [20, 0], content: ["```text", content, "```"].join("\n"), format: "markdown", writeMode: "replace" }))
        .toMatchObject({ bounds: [20, 0, 7, 3] });
    },
  );

  it("previews a literal Projection stroke without parsing Markdown", async () => {
    const canvas = host();
    const preview = createCanvasPreviewWriteTool(canvas);
    const result = await preview.execute({ at: [0, 0], content: "**Hello**", style: { color: "red" } });
    expect(result).toMatchObject({ preview: true, bounds: [0, 0, 9, 1], writtenCells: 9 });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });

  it("uses the same placement rules for preview and apply and preserves literal patch defaults", async () => {
    const canvas = host();
    const write = createCanvasWriteTool(canvas, rendering);
    const preview = createCanvasPreviewWriteTool(canvas, rendering);
    const read = canvas.getState().contentSurface.reader;
    await write.execute({ at: [0, 0], content: "ABCDE" });
    await write.execute({ at: [0, 0], content: "X   Y" });
    expect([0, 1, 2, 3, 4].map(x => read.getCell({ x, y: 0 })?.char).join("")).toBe("XBCDY");
    const replace = { at: [0, 0], content: "X   Y", format: "text", writeMode: "replace" };
    expect(await preview.execute(replace)).toMatchObject({ writtenCells: 5, skippedWhitespaceCells: 0 });
    expect(await write.execute(replace)).toMatchObject({ impact: { clearedCells: 3 } });

    const markdown = {
      at: [0, 2], content: "正文 **警告** [文档](https://example.com)",
      format: "markdown", writeMode: "replace", style: { color: "#921234", attrs: { italic: true } },
    };
    const projected = await preview.execute(markdown);
    const applied = await write.execute(markdown);
    expect(applied).toMatchObject({ bounds: (projected as { bounds: unknown }).bounds });
    expect(read.getCell({ x: 0, y: 2 })).toMatchObject({ char: "正", color: "#921234", attrs: { italic: true } });
    expect(read.getCell({ x: 5, y: 2 })).toMatchObject({ char: "警", attrs: { bold: true, italic: true } });
    expect(read.getCell({ x: 10, y: 2 })).toMatchObject({ char: "文", href: "https://example.com" });
  });

  it("renders Markdown, searches exact glyph positions, and reads styles without changing editor state", async () => {
    const canvas = host();
    const runtime = createTextRenderingRuntime();
    const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "light" as const }) };
    const write = createCanvasWriteTool(canvas, rendering);
    const search = createCanvasSearchTool(canvas);
    await write.execute({ at: [-100, -50], content: "**Needle** 你é", format: "markdown" });
    const state = canvas.getState();
    const camera = canvas.viewport.getSnapshot();
    const found = await search.execute({ query: "Needle", viewport: [-100, -50, 800, 240] });
    expect(found).toMatchObject({ matches: [{ origin: [-100, -50], bounds: [-100, -50, 6, 1], content: "Needle" }], next: null });
    const read = await createCanvasReadTool(canvas, rendering).execute({ viewport: [-100, -50, 6, 1] });
    expect(read).toMatchObject({ content: "**Needle**" });
    expect(await search.execute({ query: "**Needle**" })).toMatchObject({ matches: [] });
    expect(await search.execute({ query: "你é" })).toMatchObject({ matches: [{ origin: [-93, -50], bounds: [-93, -50, 3, 1], content: "你é" }] });
    expect(canvas.getState().interaction).toEqual(state.interaction);
    expect(canvas.getState().canUndo).toBe(state.canUndo);
    expect(canvas.viewport.getSnapshot()).toEqual(camera);
    canvas.commands.history.undo();
    expect(await search.execute({ query: "Needle" })).toMatchObject({ matches: [] });
  });

  it("writes graphemes at signed coordinates without changing interaction and undoes each call separately", async () => {
    const canvas = host();
    const tool = createCanvasWriteTool(canvas);
    const interaction = canvas.getState().interaction;
    const camera = canvas.viewport.getSnapshot();
    expect(tool.readOnly).toBe(false);
    expect(await tool.execute({ at: [-5, -2], content: "你é\nABCD" })).toMatchObject({ bounds: [-5, -2, 4, 2] });
    expect(await tool.execute({ at: [-5, -1], content: "X " })).toMatchObject({ bounds: [-5, -1, 1, 1] });
    const view = await createCanvasReadTool(canvas, rendering).execute({ viewport: [-5, -2, 4, 2] });
    expect(view).toMatchObject({ content: expect.stringContaining("你é") });
    expect(view).toMatchObject({ content: expect.stringContaining("XBCD") });
    expect(canvas.getState().interaction).toEqual(interaction);
    expect(canvas.viewport.getSnapshot()).toEqual(camera);
    canvas.commands.history.undo();
    expect(canvas.getState().contentSurface.reader.getCell({ x: -5, y: -1 })?.char).toBe("A");
    canvas.commands.history.undo();
    expect(canvas.getState().contentSurface.reader.getCell({ x: -5, y: -2 })).toBeUndefined();
    canvas.commands.history.redo();
    expect(canvas.getState().contentSurface.reader.getCell({ x: -5, y: -2 })?.char).toBe("你");
  });

  it("reports overwritten Cells and exposes a latest-only direct undo", async () => {
    const canvas = host();
    const write = createCanvasWriteTool(canvas);
    const undo = createCanvasHistoryTool(canvas);
    await write.execute({ at: [2, 1], content: "ABCDE" });
    const result = await write.execute({ at: [3, 1], content: "XY" });
    expect(result).toMatchObject({
      impact: { overwrittenCells: 2, overwrittenBounds: [3, 1, 2, 1], clearedCells: 0 },
      operationId: expect.stringMatching(/^op-/),
    });
    const operationId = (result as { operationId: string }).operationId;
    expect(await undo.execute({ action: "undo", operationId })).toMatchObject({ operationId, undone: true });
    expect(canvas.getState().contentSurface.reader.getCell({ x: 3, y: 1 })?.char).toBe("B");
    expect(await undo.execute({ action: "undo", operationId })).toMatchObject({ code: "operation_not_undoable" });
  });

  it("validates the whole write before modifying content and treats empty text as a no-op", async () => {
    const canvas = host();
    const tool = createCanvasWriteTool(canvas);
    for (const input of [{ at: [0], content: "A" },
      { at: [Number.MAX_SAFE_INTEGER, 0], content: "AB" }, { at: [0, 0], content: "A", viewport: [0, 0, 1, 1] }]) {
      expect(await tool.execute(input)).toMatchObject({ code: "invalid_input" });
    }
    expect(await tool.execute({ at: [0, 0], content: "\n" })).toMatchObject({ bounds: null });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });

  it("rejects source projections and Slide overflow instead of silently clipping", async () => {
    const canvas = host();
    canvas.commands.sessions.openSource({ kind: "blackboard", provider: "browser-workspace", id: "source-a" });
    expect(await createCanvasWriteTool(canvas, rendering).execute({ at: [0, 0], content: "A" })).toMatchObject({ code: "source_backed_canvas" });
    canvas.commands.sessions.create("slide");
    expect(await createCanvasWriteTool(canvas, rendering).execute({ at: [-1, 0], content: "A" })).toMatchObject({ code: "out_of_bounds" });
    expect(await createCanvasWriteTool(canvas, rendering).execute({ at: [0, 0], content: "A" })).toMatchObject({ bounds: [0, 0, 1, 1] });
  });

  it("targets a named Slide page without changing the active page", async () => {
    const canvas = host();
    canvas.commands.sessions.create("slide");
    const firstPageId = canvas.getState().slideDeck?.activeSlideId;
    canvas.commands.slides.addWithOptions("Notes");
    const activePageId = canvas.getState().slideDeck?.activeSlideId;
    expect(firstPageId).toBeTruthy();
    expect(activePageId).not.toBe(firstPageId);
    const write = createCanvasWriteTool(canvas);
    expect(await write.execute({ pageId: firstPageId, at: [2, 3], content: "first" })).toMatchObject({ pageId: firstPageId, bounds: [2, 3, 5, 1] });
    const read = createCanvasReadTool(canvas, rendering);
    expect(await read.execute({ pageId: firstPageId, viewport: [0, 0, 10, 6] })).toMatchObject({ pageId: firstPageId, content: expect.stringContaining("first") });
    const search = createCanvasSearchTool(canvas);
    expect(await search.execute({ pageId: firstPageId, query: "first", context: { paddingX: 1, paddingY: 0 } })).toMatchObject({
      pageId: firstPageId,
      matches: [{ bounds: [2, 3, 5, 1], context: { viewport: [1, 3, 7, 1], content: " first" } }],
      contextTruncated: false,
    });
    expect(await search.execute({ query: "first", context: { paddingX: 1, paddingY: 0 } })).toMatchObject({ matches: [] });
    expect(canvas.getState().slideDeck?.activeSlideId).toBe(activePageId);
  });

  it("rejects a formatted write if the active Slide changes during rendering", async () => {
    const canvas = host();
    canvas.commands.sessions.create("slide");
    const oldPage = canvas.getState().slideDeck?.activeSlideId;
    const write = createCanvasWriteTool(canvas, {
      ...rendering,
      render: async (...args) => {
        canvas.commands.slides.addWithOptions("Other page");
        return await rendering.render(...args);
      },
    });
    expect(await write.execute({ at: [0, 0], content: "**Late**", format: "markdown" }))
      .toMatchObject({ ok: false, code: "target_changed", pageId: oldPage });
    expect(canvas.getState().slideDeck?.activeSlideId).not.toBe(oldPage);
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });

  it("manages Slide pages and duplicates a Scene without activation", async () => {
    const canvas = host();
    const manage = createCanvasManageTool(canvas);
    canvas.commands.sessions.create("slide");
    const firstPageId = canvas.getState().slideDeck?.activeSlideId;
    const listed = await manage.execute({ action: "list_pages" });
    expect(listed).toMatchObject({ pages: [{ pageId: firstPageId, name: "Slide 1", active: true }] });
    const created = await manage.execute({ action: "create_page", name: "Notes" });
    expect(created).toMatchObject({ name: "Notes", active: false });
    expect(canvas.getState().slideDeck?.activeSlideId).toBe(firstPageId);
    const duplicate = await manage.execute({ action: "duplicate", name: "Copy" });
    expect(duplicate).toMatchObject({ name: "Copy", mode: "slide", active: false });
    expect(canvas.getState().canvasSessions).toHaveLength(3);
  });

  it("keeps the duplicated page receipt when the active Canvas changes during saving", async () => {
    const canvas = host();
    await canvas.ready;
    const { id: canvasId } = canvas.commands.sessions.create("slide");
    const source = canvas.getState().slideDeck!.activeSlideId;
    const manage = createCanvasManageTool({
      ...canvas,
      persistence: true,
      flushDocumentPersistence: async (id) => {
        canvas.commands.sessions.create("freeform");
        return canvas.documents.getContentVersion(id);
      },
    });
    const receipt = await manage.execute({ action: "duplicate_page", pageId: source }) as { pageId: string };
    expect(receipt).toMatchObject({ canvasId, index: 1, active: true, persistence: "saved" });
    expect(receipt.pageId).not.toBe(source);
    expect(canvas.getState().activeCanvasId).not.toBe(canvasId);
    const listed = await manage.execute({ action: "list_pages", canvasId });
    expect(listed).toMatchObject({ pages: [{ pageId: source }, { pageId: receipt.pageId }] });
  });

  it("preserves empty rows and reports only the envelope of written positions", async () => {
    const canvas = host();
    const tool = createCanvasWriteTool(canvas);
    await tool.execute({ at: [0, 0], content: "ABCD\nEFGH\nIJKL" });
    expect(await tool.execute({ at: [0, 0], content: "\r\n你\r\n\r\nZ" })).toMatchObject({ bounds: [0, 1, 2, 3] });
    const reader = canvas.getState().contentSurface.reader;
    expect(reader.getCell({ x: 0, y: 0 })?.char).toBe("A");
    expect(reader.getCell({ x: 2, y: 1 })?.char).toBe("G");
    expect(reader.getCell({ x: 0, y: 2 })?.char).toBe("I");
    await tool.execute({ at: [1, 1], content: "X" });
    expect(reader.getCell({ x: 0, y: 1 })).toBeUndefined();
    expect(reader.getCell({ x: 1, y: 1 })?.char).toBe("X");
  });

  it("treats whitespace as transparent and uses erase explicitly", async () => {
    const canvas = host();
    const tool = createCanvasWriteTool(canvas);
    const reader = canvas.getState().contentSurface.reader;
    await tool.execute({ at: [0, 0], content: "ABCDE" });
    const patch = await tool.execute({ at: [0, 0], content: "X   Z" });
    expect(patch).toMatchObject({ bounds: [0, 0, 5, 1], writtenCells: 2, skippedWhitespaceCells: 3 });
    expect(reader.getCell({ x: 0, y: 0 })?.char).toBe("X");
    expect(reader.getCell({ x: 1, y: 0 })?.char).toBe("B");
    expect(reader.getCell({ x: 2, y: 0 })?.char).toBe("C");
    expect(reader.getCell({ x: 3, y: 0 })?.char).toBe("D");
    expect(reader.getCell({ x: 4, y: 0 })?.char).toBe("Z");
    const whitespaceOnly = await tool.execute({ at: [0, 0], content: "   " });
    expect(whitespaceOnly).toMatchObject({ bounds: null, writtenCells: 0, skippedWhitespaceCells: 3 });
    expect(await createCanvasEraseTool(canvas).execute({ at: [1, 0], size: [3, 1] })).toMatchObject({ bounds: [1, 0, 3, 1] });
    expect(reader.getCell({ x: 1, y: 0 })).toBeUndefined();
    expect(reader.getCell({ x: 2, y: 0 })).toBeUndefined();
    expect(reader.getCell({ x: 3, y: 0 })).toBeUndefined();
  });

  it("styles existing characters without rewriting their content", async () => {
    const canvas = host();
    const write = createCanvasWriteTool(canvas);
    await write.execute({ at: [0, 0], content: "Hello" });
    const before = canvas.getState().contentSurface.reader.getCell({ x: 0, y: 0 });
    expect(await createCanvasFillTool(canvas).execute({ at: [0, 0], size: [5, 1], style: { color: "red", attrs: { bold: true } } })).toMatchObject({ styledCells: 5 });
    expect(canvas.getState().contentSurface.reader.getCell({ x: 0, y: 0 })).toMatchObject({ char: before?.char, color: "red", attrs: { bold: true } });
  });

  it("uses the same Markdown renderer and live profile as Canvas text rendering", async () => {
    const canvas = host();
    const runtime = createTextRenderingRuntime();
    runtime.setProfile({ ...runtime.getProfile(), mode: "markdown" });
    const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "dark" as const }) };
    const tool = createCanvasWriteTool(canvas, rendering);
    const interaction = canvas.getState().interaction;
    const content = "**Hello** and `code` [link](https://example.com)";
    const rendered = await rendering.render(content, canvas.getState().brushColor, { ...rendering.getContext(), purpose: "paste" });
    if (rendered.kind !== "spans") throw new Error("Expected rendered spans");
    expect(await tool.execute({ at: [-10, 5], content, format: "markdown", writeMode: "replace" })).toMatchObject({ bounds: expect.any(Array) });
    const reader = canvas.getState().contentSurface.reader;
    for (const row of rendered.rows) for (const span of row.spans) {
      const cell = reader.getCell({ x: -10 + span.x, y: 5 + row.y });
      expect(cell?.color).toBe(
        span.color?.toLowerCase() === CHARDESK_DARK_CONTENT_THEME.foreground.toLowerCase()
          ? "#000000"
          : span.color
      );
      expect(cell?.attrs).toEqual(span.attrs);
      expect(cell?.href).toBe(span.href);
      expect(cell?.bgColor).toBe(span.bgColor);
    }
    expect(canvas.getState().interaction).toEqual(interaction);
    const view = await createCanvasReadTool(canvas, rendering).execute({ viewport: [-10, 5, 60, 10] });
    expect(view).toMatchObject({ content: expect.stringContaining("**Hello**") });
    runtime.setProfile({ ...runtime.getProfile(), mode: "raw" });
    expect(await tool.execute({ at: [0, 30], content: "**Hello**", format: "text" })).toMatchObject({ bounds: [0, 30, 9, 1] });
    expect(reader.getCell({ x: 0, y: 30 })?.char).toBe("*");
    canvas.commands.history.undo();
    expect(reader.getCell({ x: 0, y: 30 })).toBeUndefined();
    canvas.commands.history.undo();
    expect(reader.getContentBounds()).toBeNull();
  });

  it("reads written Markdown with stable semantics and live theme appearance", async () => {
    const canvas = host();
    const runtime = createTextRenderingRuntime();
    let color = "#883355";
    const rendering = {
      render: runtime.renderCompact,
      getProfile: runtime.getProfile,
      getContext: () => ({ themeMode: "light" as const }),
      getArtifactPalette: () => ({ color: "#141414", background: "#ffffff", resolveColor: () => color }),
    };
    const write = createCanvasWriteTool(canvas, rendering);
    await write.execute({
      at: [0, 0], format: "markdown",
      content: ["**Alert** and `value`", "", "```python", "print(42)", "```"].join("\n"),
    });
    const read = createCanvasReadTool(canvas, rendering);
    const input = { viewport: [0, 0, 32, 6], include: ["appearance", "storedStyle"] };
    const before = await read.execute(input);
    const version = canvas.documents.getContentVersion(canvas.getState().activeCanvasId);
    expect(before).toMatchObject({ version, content: expect.stringContaining("**Alert** and `value`") });
    expect(before).toMatchObject({ content: expect.stringContaining("```python\nprint(42)\n```") });
    color = "#225588";
    const after = await read.execute(input);
    expect(before).toMatchObject({ spans: expect.arrayContaining([expect.objectContaining({ attributes: expect.objectContaining({
      appearance: expect.objectContaining({ foreground: "#883355" }),
    }) })]) });
    expect(after).toMatchObject({
      version, content: (before as { content: string }).content,
      spans: expect.arrayContaining([expect.objectContaining({ attributes: expect.objectContaining({
        appearance: expect.objectContaining({ foreground: "#225588" }),
      }) })]),
    });
    const stored = (result: unknown) => (result as {
      spans: { attributes: { storedStyle: unknown } }[];
    }).spans.map(span => span.attributes.storedStyle);
    expect(stored(after)).toEqual(stored(before));
  });

  it("renders ANSI styles, expands tabs, and preserves or replaces target backgrounds", async () => {
    const canvas = host();
    const runtime = createTextRenderingRuntime();
    runtime.setProfile({ ...runtime.getProfile(), mode: "ansi" });
    const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "light" as const }) };
    const tool = createCanvasWriteTool(canvas, rendering);
    expect(await tool.execute({ at: [0, 0], content: "\x1b[41mAB\x1b[0m", format: "ansi" })).toMatchObject({ bounds: [0, 0, 2, 1] });
    const reader = canvas.getState().contentSurface.reader;
    const background = reader.getCell({ x: 0, y: 0 })?.bgColor;
    expect(background).toBeTruthy();
    await tool.execute({ at: [0, 0], content: "\x1b[41m \x1b[0m", format: "ansi" });
    expect(reader.getCell({ x: 0, y: 0 })?.char).toBe(" ");
    expect(reader.getCell({ x: 0, y: 0 })?.bgColor).toBe(background);
    await tool.execute({ at: [0, 0], content: "\x1b[1;32mC\x1b[0m", format: "ansi" });
    expect(reader.getCell({ x: 0, y: 0 })).toMatchObject({ char: "C", bgColor: background, attrs: { bold: true } });
    await tool.execute({ at: [0, 0], content: "\x1b[44mD\x1b[0m", format: "ansi" });
    expect(reader.getCell({ x: 0, y: 0 })?.bgColor).not.toBe(background);
    runtime.setProfile({ ...runtime.getProfile(), mode: "raw" });
    expect(await tool.execute({ at: [0, 2], content: "\tB", format: "ansi", writeMode: "replace" })).toMatchObject({ bounds: [0, 2, 5, 1] });
    expect(reader.getCell({ x: 4, y: 2 })?.char).toBe("B");
  });

  it("rejects rendered overflow atomically and never writes to a changed target", async () => {
    const canvas = host();
    canvas.commands.sessions.create("slide");
    const runtime = createTextRenderingRuntime();
    runtime.setProfile({ ...runtime.getProfile(), mode: "markdown", markdownWrapEnabled: false });
    const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "light" as const }) };
    expect(await createCanvasWriteTool(canvas, rendering).execute({ at: [0, 0], content: `**${"x".repeat(101)}**`, format: "markdown" })).toMatchObject({ code: "out_of_bounds" });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
    const delayed = { ...rendering, render: async (...args: Parameters<typeof runtime.renderCompact>) => {
      const result = await runtime.renderCompact(...args);
      canvas.commands.sessions.create("freeform");
      return result;
    } };
    expect(await createCanvasWriteTool(canvas, delayed).execute({ at: [0, 0], content: "**Hello**", format: "markdown" })).toMatchObject({ code: "target_changed" });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
    const failed = { ...rendering, render: async () => { throw new Error("Renderer failed"); } };
    expect(await createCanvasWriteTool(canvas, failed).execute({ at: [0, 0], content: "Hello", format: "markdown" })).toMatchObject({ code: "write_failed" });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });
});
