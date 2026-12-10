import { afterEach, describe, expect, it } from "vitest";
import { createSelectionCommandFactory } from "@/domains/actions/public";
import { createCanvasRuntime, type CanvasRuntime } from "@/domains/canvas/public";
import { createTextRenderingRuntime } from "@/domains/document/public";
import { createTransactionalCanvasCodeTool } from "./canvasCode";
import { canvasCodeConditionalEraseScript, canvasCodeDraftCells, canvasCodeDraftScript, canvasCodeOriginResult, canvasCodeOriginScript, canvasCodeRegionErrors, canvasCodeRegionErrorsScript, canvasCodeRows, canvasCodeRowsScript } from "../../../../../tests/fixtures/canvas-code-draft";
import frameHelpers from "../../../../../.agents/skills/chardesk/assets/procedural-frame.js?raw";
import miniatureRaster from "../../../../../.agents/skills/chardesk/assets/miniature-raster.js?raw";
import cafeScene from "../../../../../.agents/skills/chardesk/assets/miniature-cafe.js?raw";
import { createCanvasFillTool, createCanvasManageTool, createCanvasReadTool, createCanvasSearchTool, createCanvasHistoryTool, createCanvasWriteTool } from "./canvasTools";

describe("Code Mode material projection", () => {
  const canvases: CanvasRuntime[] = [];
  afterEach(() => canvases.splice(0).forEach(canvas => canvas.dispose()));

  const host = (welcome = false) => {
    const canvas = createCanvasRuntime({
      persistence: false,
      selectionCommands: createSelectionCommandFactory({ renderClipboardText: async () => ({ kind: "spans", renderer: "raw", pipeline: [], rows: [], width: 0, height: 0, diagnostics: [] }) }),
      parseSessionSource: async () => ({ mode: "freeform", grid: [] }),
      initialSessions: [welcome
        ? { id: "welcome", name: "Welcome", mode: "freeform", storagePolicy: "ephemeral", grid: [] }
        : { id: "canvas-a", name: "A", mode: "freeform", grid: [] }],
    });
    canvases.push(canvas);
    const runtime = createTextRenderingRuntime({ storage: false });
    const rendering = { render: runtime.renderCompact, getProfile: runtime.getProfile, getContext: () => ({ themeMode: "light" as const }) };
    const code = createTransactionalCanvasCodeTool(canvas, rendering, createCanvasManageTool(canvas));
    return { canvas, code, rendering };
  };

  it("reuses local coordinates across positions and undoes each translated edit", async () => {
    const { canvas, code } = host();
    for (const [x, y] of [[-12, -3], [21, 8]]) {
      const result = await code.execute({ mode: 'apply', script: canvasCodeOriginScript(x, y) });
      expect(result).toMatchObject({ changed: true, result: canvasCodeOriginResult(x, y) });
      const { operationId } = result as { operationId: string };
      expect(await createCanvasHistoryTool(canvas).execute({ action: "undo", operationId })).toMatchObject({ undone: true });
      expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
    }
  });

  it("promotes only on apply and returns the copy's Canvas ID, version and undo receipt", async () => {
    const { canvas, code, rendering } = host(true);
    const script = `return await canvas.write({ at: [0, 0], content: "FIRST" });`;
    expect(await code.execute({ canvasId: "welcome", script })).toMatchObject({ mode: "preview", changed: true });
    expect(await code.execute({ mode: "apply", script: canvasCodeConditionalEraseScript }))
      .toMatchObject({ changed: false });
    expect(canvas.getState().activeCanvasId).toBe("welcome");
    const result = await code.execute({ canvasId: "welcome", mode: "apply", script });
    const canvasId = canvas.getState().activeCanvasId;
    expect(canvasId).not.toBe("welcome");
    expect(result).toMatchObject({
      canvasId, changed: true, operationId: expect.any(String), version: canvas.documents.getContentVersion(canvasId),
    });
    const { operationId } = result as { operationId: string };
    expect(await createCanvasReadTool(canvas, rendering).execute({ canvasId, viewport: [0, 0, 5, 1] }))
      .toMatchObject({ canvasId, content: 'FIRST' });
    expect(await createCanvasHistoryTool(canvas).execute({ action: "undo", canvasId, operationId })).toMatchObject({ undone: true });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();
  });

  it('keeps the searched Slide page after a page switch and rejects a stale preview', async () => {
    const { canvas, code } = host();
    await canvas.ready;
    canvas.commands.sessions.create('slide');
    const pageId = canvas.getState().slideDeck!.activeSlideId;
    const canvasId = canvas.getState().activeCanvasId;
    await createCanvasWriteTool(canvas).execute({ at: [0, 0], content: 'PORT' });
    canvas.commands.slides.addWithOptions('Other page');
    const other = canvas.getState().slideDeck!.activeSlideId;
    expect(other).not.toBe(pageId);
    canvas.commands.slides.activate(pageId);
    const match = await createCanvasSearchTool(canvas).execute({ query: 'PORT' }) as {
      canvasId: string; pageId: string; version: string; matches: { bounds: number[] }[];
    };
    expect(match).toMatchObject({ canvasId, pageId });
    canvas.commands.slides.activate(other);
    const [x, y, width, height] = match.matches[0]!.bounds;
    const filled = await createCanvasFillTool(canvas).execute({
      canvasId: match.canvasId, pageId: match.pageId, baseVersion: match.version,
      at: [x, y], size: [width, height], style: { color: '#2563eb' },
    });
    expect(filled).toMatchObject({ canvasId, pageId, version: expect.any(String) });
    expect((await canvas.materializeSession(canvasId, other))?.surface.getContentBounds()).toBeNull();
    const script = `await canvas.write({at:[0,0],content:'NEW'});`;
    const preview = await code.execute({ canvasId, pageId, script }) as { version: string };
    await createCanvasWriteTool(canvas).execute({ canvasId, pageId, at: [0, 0], content: 'HUMAN' });
    expect(await code.execute({ canvasId, pageId, script, mode: 'apply', baseVersion: preview.version }))
      .toMatchObject({ ok: false, code: 'version_conflict', baseVersion: preview.version });
    expect((await canvas.materializeSession(canvasId, pageId))?.surface.getCell({ x: 0, y: 0 })?.char).toBe('H');
  });

  it.each([true, false])('checks a standalone write again after rendering (explicit version: %s)', async (explicit) => {
    const { canvas, rendering } = host();
    const { version } = await createCanvasReadTool(canvas, rendering).execute({}) as { version: string };
    let started!: () => void;
    let release!: () => void;
    const renderingStarted = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const tool = createCanvasWriteTool(canvas, {
      ...rendering, render: async (...args) => { started(); await gate; return rendering.render(...args); },
    });
    const pending = tool.execute({ at: [0, 0], content: '**Late**', format: 'markdown', ...(explicit ? { baseVersion: version } : {}) });
    await renderingStarted;
    try {
      await createCanvasWriteTool(canvas).execute({ at: [0, 0], content: 'Human' });
    } finally {
      release();
    }
    expect(await pending).toMatchObject({ ok: false, code: 'version_conflict', baseVersion: version });
    expect(canvas.getState().contentSurface.reader.getCell({ x: 0, y: 0 })?.char).toBe('H');
  });

  it("searches, styles and reads back the same draft before committing once", async () => {
    const { canvas, code } = host();
    await createCanvasWriteTool(canvas).execute({ at: [0, 0], content: "警告\n警告" });
    const reader = canvas.getState().contentSurface.reader;
    const before = reader.materialize();
    expect(await code.execute({ script: canvasCodeDraftScript })).toMatchObject({
      changed: true, bounds: [0, 0, 4, 2], result: canvasCodeDraftCells,
    });
    expect(reader.materialize()).toEqual(before);
    const denied = await code.execute({ mode: 'apply', script: canvasCodeDraftScript }, {
      authorize(name) { if (name === 'canvas_fill') throw new Error('Canvas write permission denied.'); },
    });
    expect(denied).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
    expect(reader.materialize()).toEqual(before);
    const result = await code.execute({ mode: 'apply', script: canvasCodeDraftScript });
    expect(result).toMatchObject({ changed: true, operationId: expect.any(String), result: canvasCodeDraftCells });
    for (const cell of canvasCodeDraftCells) expect(reader.getCell(cell)).toMatchObject({ color: cell.color });
    expect(await createCanvasHistoryTool(canvas).execute({ action: "undo", operationId: (result as { operationId: string }).operationId }))
      .toMatchObject({ undone: true });
    expect(reader.materialize()).toEqual(before);
    const caught = await code.execute({ script: `
      try { await canvas.search({ query: '[', regex: true }); }
      catch (error) { return error.code; }
    ` });
    expect(caught).toMatchObject({ result: 'invalid_input' });
  });

  it("stages search, write and erase on one Slide page", async () => {
    const { canvas, code } = host();
    await canvas.ready;
    canvas.commands.sessions.create('slide');
    const pageId = canvas.getState().slideDeck!.activeSlideId;
    const write = createCanvasWriteTool(canvas);
    await write.execute({ pageId, at: [0, 0], content: 'OLD' });
    canvas.commands.slides.addWithOptions('Other page');
    const activePageId = canvas.getState().slideDeck!.activeSlideId;
    const script = `
      const overview = await canvas.read({ scope: 'canvas' });
      const { matches } = await canvas.search({ query: 'OLD', bounds: overview.regions[0] });
      await canvas.erase({ bounds: matches[0].bounds });
      await canvas.write({ at: [0, 0], content: '新' });
      return (await canvas.read({ viewport: [0, 0, 3, 1] })).cells().map(cell => cell.char);
    `;
    expect(await code.execute({ pageId, script })).toMatchObject({ changed: true, result: ['新'] });
    const canvasId = canvas.getState().activeCanvasId;
    expect((await canvas.materializeSession(canvasId, pageId))?.surface.getCell({ x: 0, y: 0 })?.char).toBe('O');
    expect(await code.execute({ pageId, script, mode: 'apply' })).toMatchObject({ changed: true, result: ['新'] });
    expect((await canvas.materializeSession(canvasId, pageId))?.surface.getCell({ x: 0, y: 0 })?.char).toBe('新');
    expect(canvas.getState().slideDeck!.activeSlideId).toBe(activePageId);
  });

  it("copies exact rows and uses write receipts to conditionally erase a draft region", async () => {
    const { canvas, code } = host();
    await createCanvasWriteTool(canvas).execute({
      at: [-4, -2], content: canvasCodeRows.join("\n"), format: "text", writeMode: "replace",
    });
    expect(await code.execute({ mode: "apply", script: canvasCodeRowsScript })).toMatchObject({
      changed: true, result: { source: canvasCodeRows, copy: canvasCodeRows, bounds: [10, 6, 8, 3] },
    });
    expect(await code.execute({ mode: "apply", script: canvasCodeConditionalEraseScript })).toMatchObject({
      changed: false, result: { before: ["scratch"], after: ["       "] },
    });
    expect(await code.execute({ script: canvasCodeRegionErrorsScript })).toMatchObject({
      result: canvasCodeRegionErrors,
    });
  });

  it("keeps independent, coordinate-accurate accessors on the captured read after draft edits", async () => {
    const { canvas, code } = host();
    await createCanvasWriteTool(canvas).execute({ at: [-3, 0], content: "界 🦀" });
    expect(await code.execute({ script: `
      const view = await canvas.read({ bounds: [-2, 0, 4, 1], format: "image" });
      await canvas.write({ at: [-3, 0], content: "XXXXX" });
      const [left, empty, owner, right] = view.columns().map(column => column[0]);
      return { rows: view.rows(), cells: view.cells().map(cell => cell.char), left, empty, owner, right };
    ` })).toMatchObject({ result: {
      rows: ["  🦀"], cells: ["界", "🦀"],
      left: { x: -2, y: 0, kind: "continuation", anchor: [-3, 0] },
      empty: { x: -1, y: 0, kind: "empty" },
      owner: { x: 0, y: 0, kind: "cell", char: "🦀", width: 2 },
      right: { x: 1, y: 0, kind: "continuation", anchor: [0, 0] },
    } });
  });

  it("rejects a draft commit if the human edits during a render", async () => {
    const { canvas, rendering } = host();
    let started!: () => void;
    let release!: () => void;
    const renderingStarted = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tool = createTransactionalCanvasCodeTool(canvas, {
      ...rendering,
      render: async (...args) => { started(); await gate; return rendering.render(...args); },
    }, createCanvasManageTool(canvas));
    const pending = tool.execute({ mode: 'apply', script: `
      await canvas.write({ at: [0, 0], content: 'STAGED' });
      await canvas.write({ at: [0, 1], content: '**LATE**', format: 'markdown' });
    ` });
    await renderingStarted;
    try {
      const before = canvas.getState().contentSurface.reader.getContentBounds();
      expect(before).toBeNull();
      await createCanvasWriteTool(canvas).execute({ at: [0, 0], content: 'Human' });
    } finally {
      release();
    }
    expect(await pending).toMatchObject({ ok: false, code: 'version_conflict' });
    const reader = canvas.getState().contentSurface.reader;
    expect(reader.getCell({ x: 0, y: 0 })?.char).toBe('H');
    expect(reader.getCell({ x: 0, y: 1 })).toBeUndefined();
  });

  it("groups composed primitives under one operation and rolls back rejected scripts", async () => {
    const {canvas,code}=host();
    await canvas.ready;
    await createCanvasWriteTool(canvas).execute({at:[0,0],content:"OLD"});
    const script = `
      await canvas.write({at:[0,0],content:"X X",format:"text",writeMode:"patch"});
      await canvas.write({at:[0,1],content:"NOTE"});
    `;
    const applied=await code.execute({mode:"apply",script});
    expect(applied).toMatchObject({writes:2,operationId:expect.any(String)});
    const reader=canvas.getState().contentSurface.reader;
    expect([0,1,2].map(x=>reader.getCell({x,y:0})?.char).join("")).toBe("XLX");
    expect(reader.getCell({x:0,y:1})?.char).toBe("N");
    expect(await createCanvasHistoryTool(canvas).execute({action: "undo", operationId:(applied as {operationId:string}).operationId})).toMatchObject({undone:true});
    expect([0,1,2].map(x=>reader.getCell({x,y:0})?.char).join("")).toBe("OLD");
    expect(reader.getCell({x:0,y:1})).toBeUndefined();
    expect(await code.execute({mode:"apply",script:script+'throw new Error("stop");'})).toMatchObject({ok:false,message:"stop"});
    expect([0,1,2].map(x=>reader.getCell({x,y:0})?.char).join("")).toBe("OLD");
    expect(reader.getCell({x:0,y:1})).toBeUndefined();
    canvas.commands.history.undo();
    expect(reader.getContentBounds()).toBeNull();
  });

  it("previews and applies a large transparent frame in one render call and one undo", async () => {
    const {canvas,code}=host();
    await canvas.ready;
    const script = [frameHelpers, miniatureRaster, cafeScene, `
      const raster=createMiniatureRaster({width:220,height:180,scale:10,origin:[110,112]});
      const frame=drawMiniatureCafe(raster);
      const material=encodeHalfBlocks(frame);
      const result=await canvas.write({at:[0,0],content:material.source,format:material.format,writeMode:'patch'});
      return {writtenCells:result.writtenCells,skippedWhitespaceCells:result.skippedWhitespaceCells};
    `].join("\n");
    const preview = await code.execute({ script, timeoutMs: 10000 });
    expect(preview).toMatchObject({ result: { writtenCells: 6686, skippedWhitespaceCells: 13114 } });
    expect(canvas.getState().contentSurface.reader.getContentBounds()).toBeNull();

    const applied = await code.execute({ script, mode: "apply", timeoutMs: 10000 });
    expect(applied).toMatchObject({ result: { writtenCells: 6686, skippedWhitespaceCells: 13114 }, writes: 1, operationId: expect.any(String) });
    const reader = canvas.getState().contentSurface.reader;
    expect(reader.materialize().size).toBe(6686);
    expect(reader.getCell({ x: 0, y: 0 })).toBeUndefined();
    expect(reader.getCell({ x: 91, y: 10 })).toMatchObject({ char: "▀", color: "#c88a70", bgColor: "#bf7961" });
    expect(reader.getCell({ x: 104, y: 9 })).toMatchObject({ char: "▄", color: "#eccfac" });
    expect(reader.getCell({ x: 104, y: 9 })?.bgColor).toBeUndefined();
    expect(reader.getCell({ x: 75, y: 23 })).toMatchObject({ char: "▀", color: "#a86b57" });
    expect(reader.getCell({ x: 75, y: 23 })?.bgColor).toBeUndefined();

    const operationId = (applied as { operationId: string }).operationId;
    expect(await createCanvasHistoryTool(canvas).execute({ action: "undo", operationId })).toMatchObject({ undone: true });
    expect(reader.getContentBounds()).toBeNull();
    expect(canvas.getState().canUndo).toBe(false);
  }, 20000);
});
