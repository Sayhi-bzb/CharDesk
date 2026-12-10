import { buildClipboardPayload } from '@chardesk/editor-core/clipboard/payload';
import { createRequire } from 'node:module';
import { parseCanvasDocument, serializeCanvasDocument } from '@chardesk/editor-core/documentText';
import { createTextProfileMarkdownOptions, DEFAULT_TEXT_RENDER_PROFILE } from '@chardesk/chargraph/profile';
import { afterEach, expect, it, vi } from 'vitest';
import { FreeformEditorSession } from '@chardesk/editor-core/runtime';
import { localCapabilities } from './capabilities';
import * as compiler from '@chardesk/chargraph';
import type { TerminalWorkspace } from './workspace';
import type { LocalSessions } from './sessions';
import { canvasCodeConditionalEraseScript, canvasCodeDraftCells, canvasCodeDraftScript, canvasCodeOriginResult, canvasCodeOriginScript, canvasCodeRegionErrors, canvasCodeRegionErrorsScript, canvasCodeRows, canvasCodeRowsScript } from '../../../tests/fixtures/canvas-code-draft';
import { localToolContracts } from '../../canvas-capabilities/src/contracts.mjs';

const models: FreeformEditorSession[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  models.splice(0).forEach((model) => model.dispose());
});
const host = (persistentHistory = true) => {
  const model = new FreeformEditorSession();
  models.push(model);
  const file = { address: model.documents.getActiveAddress() };
  const workspace = {
    model,
    active: file,
    files: [file],
    saveFile: vi.fn(async () => {}),
    saveAll: vi.fn(async () => {}),
  };
  const tools = localCapabilities(
    workspace as unknown as TerminalWorkspace,
    { forFile: () => ({ id: 'test' }) } as unknown as LocalSessions,
    persistentHistory
  );
  return { model, workspace, execute: tools.execute };
};

it('previews and commits the same translated coordinates as the browser', async () => {
  const { execute, model } = host();
  const script = canvasCodeOriginScript(-12, -3);
  const result = canvasCodeOriginResult(-12, -3);
  expect(await execute('canvas_code', { script })).toMatchObject({ changed: true, result });
  expect(model.plane.materialize().size).toBe(0);
  const applied = await execute('canvas_code', { mode: 'apply', script });
  expect(applied).toMatchObject({ changed: true, result, persistence: 'saved' });
  const { operationId } = applied as { operationId: string };
  expect(await execute('canvas_history', { action: 'undo', operationId })).toMatchObject({ ok: true });
  expect(model.plane.materialize().size).toBe(0);
});

it.each([true, false])('validates Code and undo receipts for a live session=%s', async (live) => {
  const require = createRequire(new URL('../../canvas-capabilities/package.json', import.meta.url));
  const Ajv = require('ajv/dist/2020.js').default;
  const ajv = new Ajv({ strict: false });
  const validate = (name: string, result: unknown) => {
    const check = ajv.compile(localToolContracts.find(tool => tool.name === name)!.outputSchema!);
    expect(check(JSON.parse(JSON.stringify(result))), JSON.stringify(check.errors)).toBe(true);
  };
  const { execute, model } = host(live);
  const script = 'await canvas.write({at:[0,0],content:"A"});';
  validate('canvas_code', await execute('canvas_code', { script }));
  const applied = await execute('canvas_code', { mode: 'apply', script }) as { operationId?: string };
  validate('canvas_code', applied);
  expect(applied).toMatchObject({ changed: true, bounds: [0, 0, 1, 1], persistence: 'saved' });
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('A');
  const undone = await execute('canvas_history', { action: 'undo', operationId: applied.operationId ?? 'unavailable' });
  validate('canvas_history', undone);
  if (live) {
    expect(applied.operationId).toEqual(expect.any(String));
    expect(undone).toMatchObject({ undone: true });
    expect(model.plane.getCell({ x: 0, y: 0 })).toBeUndefined();
  } else {
    expect(applied.operationId).toBeUndefined();
    expect(undone).toMatchObject({ ok: false, code: 'unsupported_capability' });
  }
});

it('reads a sparse corner from a whole Canvas overview in local Code Mode', async () => {
  const { execute } = host();
  await execute('canvas_write', { at: [-20, -10], content: 'Main board' });
  await execute('canvas_write', { at: [680, 240], content: '角落🦀' });
  const overview = {
    viewport: [-20, -10, 706, 251], level: 'overview', scope: 'canvas', sampleSize: 8,
    regions: [[-20, -10, 100, 40], [586, 201, 100, 40]],
  };
  expect(await execute('canvas_read', { scope: 'canvas' })).toMatchObject(overview);
  const bounds = [680, 240, 6, 1];
  expect(await execute('canvas_search', { bounds: overview.regions[1], query: '角落🦀' }))
    .toMatchObject({ canvasId: 'test', version: expect.any(String), matches: [{ bounds }] });
  expect(await execute('canvas_read', { bounds, format: 'text' })).toMatchObject({ content: '角落🦀' });
  expect(await execute('canvas_fill', { bounds, style: { color: '#ff0000' } }))
    .toMatchObject({ canvasId: 'test', bounds, styledCells: bounds[2], impact: { styledCells: bounds[2] } });
  expect(await execute('canvas_read', { bounds, viewport: bounds })).toMatchObject({ ok: false, code: 'invalid_input' });
  expect(await execute('canvas_read', { bounds: [Number.MAX_SAFE_INTEGER, 0, 1, 1] }))
    .toMatchObject({ ok: false, code: 'invalid_input' });
  expect(await execute('canvas_erase', { at: [Number.MAX_SAFE_INTEGER, 0], size: [1, 1] }))
    .toMatchObject({ ok: false, code: 'invalid_input' });
  expect(await execute('canvas_code', { script: `
    const local = canvas.withOrigin([25, -7]);
    const view = await local.read({ scope: 'canvas' });
    const corner = await canvas.read({ bounds: view.regions[1], level: 'exact', format: 'text' });
    return { view, corner: corner.content.trim() };
  ` })).toMatchObject({ result: { view: overview, corner: '角落🦀' } });
  expect(await execute('canvas_erase', { bounds })).toMatchObject({ bounds, erasedCells: 3 });
});

it('searches, styles and reads back the same draft before committing once', async () => {
  const { execute, model } = host();
  await execute('canvas_write', { at: [0, 0], content: '警告\n警告' });
  const before = model.plane.materialize();
  const preview = await execute('canvas_code', { script: canvasCodeDraftScript });
  expect(preview).toMatchObject({ changed: true, bounds: [0, 0, 4, 2], result: canvasCodeDraftCells });
  expect(preview).not.toHaveProperty('persistence');
  expect(model.plane.materialize()).toEqual(before);
  const applied = await execute('canvas_code', { mode: 'apply', script: canvasCodeDraftScript });
  expect(applied).toMatchObject({ changed: true, persistence: 'saved', result: canvasCodeDraftCells });
  expect(await execute('canvas_history', { action: 'undo', operationId: (applied as { operationId: string }).operationId }))
    .toMatchObject({ ok: true });
  expect(model.plane.materialize()).toEqual(before);
  expect(await execute('canvas_code', { script: `
    try { await canvas.search({ query: '[', regex: true }); }
    catch (error) { return error.code; }
  ` })).toMatchObject({ result: 'invalid_input' });
});

it('uses the same widened Markdown window and retry ranges in local read and Code Mode', async () => {
  const { execute } = host();
  const line = 'a'.repeat(118) + '🦀';
  const lines = Array.from({ length: 60 }, () => line);
  const content = ['```text', ...lines, '```'].join('\n');
  expect(await execute('canvas_write', { at: [0, 0], content, format: 'markdown' }))
    .toMatchObject({ bounds: [0, 0, 120, 60] });
  const view = await execute('canvas_read', { format: 'text' });
  expect(view).toMatchObject({
    level: 'exact', viewport: [0, 0, 120, 40], nextViewport: [0, 40, 120, 20],
    content: lines.slice(0, 40).join('\n'),
  });
  expect(await execute('canvas_code', { script: `
    const first = await canvas.read();
    const next = await canvas.read({ bounds: first.nextViewport, format: "text" });
    try { await canvas.read({ level: "exact", bounds: [0, 0, 301, 40] }); }
    catch (error) {
      return {
        viewport: first.viewport, next: next.viewport, rows: next.rows().length,
        slot: first.columns()[119][0], error: error.code, retry: error.nextViewport
      };
    }
  ` })).toMatchObject({
    result: {
      viewport: [0, 0, 120, 40], next: [0, 40, 120, 20], rows: 20,
      slot: { x: 119, y: 0, kind: 'continuation', anchor: [118, 0] },
      error: 'read_limit', retry: [0, 0, 100, 40],
    },
  });
});

it('copies exact rows and uses write receipts to conditionally erase a draft region', async () => {
  const { execute } = host();
  await execute('canvas_write', {
    at: [-4, -2], content: canvasCodeRows.join('\n'), format: 'text', writeMode: 'replace',
  });
  expect(await execute('canvas_code', { mode: 'apply', script: canvasCodeRowsScript })).toMatchObject({
    changed: true, result: { source: canvasCodeRows, copy: canvasCodeRows, bounds: [10, 6, 8, 3] },
  });
  expect(await execute('canvas_read', { viewport: [10, 6, 8, 3], format: 'text' })).toMatchObject({
    viewport: [10, 6, 8, 3], content: canvasCodeRows.join('\n'),
  });
  expect(await execute('canvas_code', { mode: 'apply', script: canvasCodeConditionalEraseScript })).toMatchObject({
    changed: false, result: { before: ['scratch'], after: ['       '] },
  });
  expect(await execute('canvas_code', { script: canvasCodeRegionErrorsScript })).toMatchObject({
    result: canvasCodeRegionErrors,
  });
});

it('reads exact context for a multiline match from the same local content version', async () => {
  const { execute } = host();
  const content = '你🦀警告\n    后续';
  await execute('canvas_write', { at: [-10, -5], content });
  const input = { query: '警告\n后续', viewport: [-10, -5, 8, 2] };
  const plain = await execute('canvas_search', input);
  const contextual = await execute('canvas_search', { ...input, context: { paddingX: 4, paddingY: 1 } });
  expect(plain).not.toHaveProperty('contextTruncated');
  expect(contextual).toMatchObject({
    version: (plain as { version: string }).version,
    matches: [{
      origin: [-6, -5], bounds: [-6, -5, 4, 2], content: '警告\n后续',
      context: { viewport: input.viewport, content },
    }],
    next: null,
    contextTruncated: true,
  });
  expect(await execute('canvas_search', { ...input, context: { paddingX: 101, paddingY: 1 } }))
    .toMatchObject({ code: 'invalid_input' });
  expect(await execute('canvas_search', { ...input, context: { paddingX: 1, paddingY: 0 } })).toMatchObject({
    matches: [{ context: { viewport: [-7, -5, 5, 2], content: ' 警告\n 后续' } }],
  });
});

it('limits match contexts without changing search results or continuation', async () => {
  const { execute } = host();
  await execute('canvas_write', { at: [0, 0], content: Array(40).fill('针'.repeat(50)).join('\n') });
  const input = { query: '针', viewport: [0, 0, 100, 40] };
  const plain = await execute('canvas_search', input);
  const contextual = await execute('canvas_search', { ...input, context: { paddingX: 100, paddingY: 40 } }) as {
    matches: { context?: { viewport: number[]; content: string } }[];
    next: number[];
    contextTruncated: boolean;
  };
  expect(contextual.matches.map((match) => {
    const result = { ...match };
    delete result.context;
    return result;
  })).toEqual((plain as { matches: unknown }).matches);
  expect(contextual.next).toEqual((plain as { next: unknown }).next);
  expect(contextual.matches.filter((match) => match.context)).toHaveLength(2);
  expect(contextual.matches[0]?.context?.viewport).toEqual(input.viewport);
  expect(contextual.contextTruncated).toBe(true);
  const small = await execute('canvas_search', { ...input, context: { paddingX: 0, paddingY: 0 } }) as typeof contextual;
  expect(small.matches.filter((match) => match.context)).toHaveLength(3);
  const resumed = await execute('canvas_search', { ...input, after: contextual.next });
  expect(contextual.next).not.toBeNull();
  expect(await execute('canvas_code', { script: `
    const frame = canvas.withOrigin([-10, 5]);
    const input = { query: '针', bounds: [10, -5, 100, 40] };
    const first = await frame.search(input);
    const next = await frame.search({ ...input, after: first.next });
    return { cursor: first.next, firstMatch: next.matches[0] };
  ` })).toMatchObject({
    result: { cursor: contextual.next, firstMatch: (resumed as typeof contextual).matches[0] },
  });
});

it('writes ANSI Cells and applies Markdown styles through Code Mode', async () => {
  const unified = host();
  const content = '[38;2;255;0;0m界[0m X';
  const current = await unified.execute('canvas_write', { at: [-2, 3], format: 'ansi', writeMode: 'patch', content });
  expect(current).toMatchObject({ changed: true, writtenCells: 3, skippedWhitespaceCells: 1, persistence: 'saved' });
  expect(unified.model.plane.getCell({ x: -2, y: 3 })).toMatchObject({ char: '界', color: '#ff0000' });
  const markdown = await unified.execute('canvas_code', {
    mode: 'apply',
    script: 'return await canvas.write({at:[0,0],content:"**警告** A",format:"markdown",writeMode:"replace",style:{color:"#921234"}});',
  });
  expect(markdown).toMatchObject({ changed: true, result: { bounds: [0, 0, 6, 1] } });
  expect(unified.model.plane.get({ x: 0, y: 0 })).toMatchObject({ char: '警', attrs: { bold: true } });
  expect(unified.model.plane.get({ x: 5, y: 0 })).toMatchObject({ char: 'A', color: '#921234' });
});

it.each(['atomic', 'code'])(
  'the local %s host forwards the shared undoable receipt',
  async (mode) => {
    const { model, execute, workspace } = host();
    await execute('canvas_write', {
      at: [-1, 2],
      content: '  ',
      style: { bgColor: '#123456', attrs: { underline: true } },
    });
    const before = model.plane.materialize();
    const result = await (mode === 'atomic'
      ? execute('canvas_erase', { at: [-1, 2], size: [2, 1] })
      : execute('canvas_code', {
          mode: 'apply',
          script: 'return await canvas.erase({at:[-1,2],size:[2,1]});',
        }));
    expect(result).toMatchObject({
      changed: true,
      operationId: expect.any(String),
      persistence: 'saved',
    });
    expect(mode === 'atomic' ? result : (result as { result: unknown }).result).toMatchObject({
      erasedCells: 2,
      impact: { clearedCells: 2 },
    });
    expect(model.plane.materialize().size).toBe(0);
    expect(
      await execute('canvas_history', {
        action: 'undo',
        operationId: (result as { operationId: string }).operationId,
      })
    ).toMatchObject({ ok: true });
    expect(model.plane.materialize()).toEqual(before);
    expect(workspace.saveFile).toHaveBeenCalled();
  }
);

it('local no-ops and one-shot writes do not advertise unusable undo tokens', async () => {
  const { execute } = host();
  await execute('canvas_write', { at: [0, 0], content: 'A' });
  for (const result of [
    await execute('canvas_write', { at: [0, 0], content: 'A' }),
    await execute('canvas_erase', { at: [4, 4], size: [1, 1] }),
    await execute('canvas_code', {
      mode: 'apply',
      script: 'await canvas.erase({at:[4,4],size:[1,1]});',
    }),
  ]) {
    expect(result).toMatchObject({ changed: false });
    expect((result as { operationId?: string }).operationId).toBeUndefined();
  }
  const oneShot = host(false);
  const result = await oneShot.execute('canvas_write', {
    at: [0, 0],
    content: 'A',
  });
  expect(result).toMatchObject({ changed: true, persistence: 'saved' });
  expect((result as { operationId?: string }).operationId).toBeUndefined();
});

it('reads and searches expose the same content version independently of view and history state', async () => {
  const { execute, model } = host();
  await execute('canvas_write', { at: [0, 0], content: 'A界🦀' });
  const version = model.documents.getContentVersion();
  expect(await execute('canvas_read', { viewport: [0, 0, 8, 1] })).toMatchObject({ version });
  expect(await execute('canvas_search', { query: '界' })).toMatchObject({ version });
  model.pan(10, 10);
  model.documents.clearHistory();
  expect(await execute('canvas_read', { viewport: [0, 0, 8, 1] })).toMatchObject({ version });
  model.commands.pointAt({ x: 0, y: 0 });
  model.commands.insert('B');
  const next = await execute('canvas_read', { viewport: [0, 0, 8, 1] });
  expect(next).toMatchObject({ version: model.documents.getContentVersion() });
  expect((next as { version: string }).version).not.toBe(version);
});

it('a read remains bound to its captured content and version when presentation triggers another edit', async () => {
  const { workspace, model, execute } = host();
  await execute('canvas_write', { at: [0, 0], content: 'OLD' });
  const version = model.documents.getContentVersion();
  const tools = localCapabilities(
    workspace as unknown as TerminalWorkspace,
    { forFile: () => ({ id: 'test' }) } as unknown as LocalSessions,
    true,
    undefined,
    (snapshot) => {
      model.commands.pointAt({ x: 0, y: 0 });
      model.commands.insert('NEW');
      return snapshot;
    }
  );
  const result = await tools.execute('canvas_read', { viewport: [0, 0, 3, 1] });
  expect(result).toMatchObject({ version, content: expect.stringContaining('OLD') });
  expect((result as { content: string }).content).not.toContain('NEW');
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('N');
  expect(model.documents.getContentVersion()).not.toBe(version);
});

it('two clients cannot commit against the same base version, and stale undo cannot change content', async () => {
  const { execute, model, workspace } = host();
  const baseVersion = model.documents.getContentVersion();
  const [first, second] = await Promise.all([
    execute('canvas_write', { at: [0, 0], content: 'FIRST', baseVersion }),
    execute('canvas_write', { at: [0, 0], content: 'SECOND', baseVersion }),
  ]);
  expect(first).toMatchObject({
    changed: true,
    version: model.documents.getContentVersion(),
    persistence: 'saved',
  });
  expect(second).toMatchObject({
    ok: false,
    code: 'version_conflict',
    baseVersion,
    currentVersion: model.documents.getContentVersion(),
  });
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('F');
  expect(workspace.saveFile).toHaveBeenCalledTimes(1);
  const operationId = (first as { operationId: string }).operationId;
  expect(await execute('canvas_history', { action: 'undo', operationId, baseVersion })).toMatchObject({
    ok: false,
    code: 'version_conflict',
  });
  expect(
    await execute('canvas_history', { action: 'undo', operationId, baseVersion: model.documents.getContentVersion() })
  ).toMatchObject({ ok: true, persistence: 'saved' });
  expect(model.plane.materialize().size).toBe(0);
});

it.each([true, false])(
  'render preparation rechecks the accepted version after human edits (explicit precondition: %s)',
  async (explicit) => {
    const { execute, model, workspace } = host();
    let finish!: (result: Awaited<ReturnType<typeof compiler.compileCharDeskText>>) => void;
    const prepared = compiler.compileCharDeskText('AGENT', { format: 'plain' });
    vi.spyOn(compiler, 'compileCharDeskText').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const baseVersion = model.documents.getContentVersion();
    const pending = execute('canvas_write', {
      at: [0, 0],
      content: 'AGENT',
      format: 'markdown',
      ...(explicit ? { baseVersion } : {}),
    });
    model.commands.insert('HUMAN');
    const humanVersion = model.documents.getContentVersion();
    finish(await prepared);
    expect(await pending).toMatchObject({
      ok: false,
      code: 'version_conflict',
      baseVersion,
      currentVersion: humanVersion,
    });
    expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('H');
    expect(workspace.saveFile).not.toHaveBeenCalled();
    model.commands.undo();
    expect(model.plane.materialize().size).toBe(0);
  }
);

it('agent writes preserve the human view and cancel stale gestures without settling a new range', async () => {
  const { execute, model } = host();
  model.commands.insert('ABCDE');
  model.commands.pointAt({ x: 1, y: 0 });
  const before = model.viewAt(model.documents.getActiveAddress());
  model.pointer({ phase: 'down', cell: { x: 7, y: 0 }, screen: { x: 7, y: 0 } });
  model.pointer({ phase: 'move', cell: { x: 10, y: 0 }, screen: { x: 10, y: 0 } });
  expect(model.gestureState.type).not.toBe('idle');
  expect(await execute('canvas_write', { at: [0, 3], content: 'AGENT' })).toMatchObject({
    changed: true,
  });
  expect(model.gestureState.type).toBe('idle');
  expect(model.viewAt(model.documents.getActiveAddress())).toEqual(before);
  model.pointer({ phase: 'up', cell: { x: 10, y: 0 }, screen: { x: 10, y: 0 } });
  expect(model.viewAt(model.documents.getActiveAddress())).toEqual(before);
});

it('a one-shot Code save failure reports the applied mutation without an undo token', async () => {
  const { execute, workspace, model } = host(false);
  workspace.saveFile.mockRejectedValueOnce(new Error('disk failure'));
  const result = await execute('canvas_code', {
    mode: 'apply',
    script: 'await canvas.write({at:[0,0],content:"A"});',
  });
  expect(result).toMatchObject({ changed: true, persistence: 'failed' });
  expect((result as { operationId?: string }).operationId).toBeUndefined();
  expect(model.plane.get({ x: 0, y: 0 })?.char).toBe('A');
});

it.each([false, true])(
  'Code preparation isolates earlier writes while human edits survive a %s script failure',
  async (fail) => {
    const { execute, model, workspace } = host();
    const rendered = await compiler.compileCharDeskText('AGENT', { format: 'plain' });
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(compiler, 'compileCharDeskText').mockImplementationOnce(async () => {
      entered();
      await gate;
      return rendered;
    });
    const baseVersion = model.documents.getContentVersion();
    const pending = execute('canvas_code', {
      mode: 'apply',
      baseVersion,
      script: `await canvas.write({at:[0,0],content:'FIRST'}); await canvas.write({at:[0,1],content:'AGENT',format:'markdown'}); ${fail ? "throw new Error('script failed');" : 'return 42;'}`,
    });
    await ready;
    expect(model.plane.materialize().size).toBe(0);
    model.commands.insert('HUMAN');
    const humanVersion = model.documents.getContentVersion();
    release();
    expect(await pending).toMatchObject(
      fail
        ? { ok: false, message: 'script failed' }
        : { ok: false, code: 'version_conflict', baseVersion, currentVersion: humanVersion }
    );
    expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('H');
    expect(model.plane.getCell({ x: 0, y: 1 })).toBeUndefined();
    expect(workspace.saveFile).not.toHaveBeenCalled();
    model.commands.undo();
    expect(model.plane.materialize().size).toBe(0);
  }
);

it('Code publishes one final content transaction and one undoable edit, including read-after-write in the draft', async () => {
  const { execute, model } = host();
  const frames: string[] = [];
  const detach = model.documents.subscribeContent(() =>
    frames.push([...model.plane.materialize().values()].map((cell) => cell.char).join(''))
  );
  const result = await execute('canvas_code', {
    mode: 'apply',
    script:
      "await canvas.write({at:[0,0],content:'OLD'}); await canvas.write({at:[0,0],content:'NEW界🦀'}); return await canvas.read({viewport:[0,0,8,1]});",
  });
  expect(result).toMatchObject({
    changed: true,
    version: model.documents.getContentVersion(),
    operationId: expect.any(String),
    persistence: 'saved',
    result: { content: expect.stringContaining('NEW界🦀') },
  });
  expect(frames).toEqual(['NEW界🦀']);
  detach();
  model.commands.undo();
  expect(model.plane.materialize().size).toBe(0);
});

it('Code undo is staged until success and updates the original history instead of adding an inverse edit', async () => {
  const { execute, model } = host();
  const written = await execute('canvas_write', { at: [0, 0], content: 'A' });
  const operationId = (written as { operationId: string }).operationId;
  const script = `await canvas.undo({operationId:${JSON.stringify(operationId)}});`;
  expect(
    await execute('canvas_code', { mode: 'apply', script: script + "throw new Error('stop');" })
  ).toMatchObject({ ok: false, message: 'stop' });
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('A');
  expect(await execute('canvas_code', { mode: 'apply', script })).toMatchObject({
    changed: true,
    persistence: 'saved',
  });
  expect(model.plane.materialize().size).toBe(0);
  expect(model.canUndo).toBe(false);
  model.commands.redo();
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('A');
});

it('a rejected primitive or lifecycle operation cannot leave earlier Code writes in the live document', async () => {
  const { execute, model } = host();
  for (const action of [
    'await canvas.fill({at:[0,0],size:[1,1],style:{invalid:true}});',
    "await canvas.manage({action:'create',name:'unexpected'});",
  ]) {
    expect(
      await execute('canvas_code', {
        mode: 'apply',
        script: "await canvas.write({at:[0,0],content:'BAD'});" + action,
      })
    ).toMatchObject({ ok: false });
    expect(model.plane.materialize().size).toBe(0);
    expect(model.canUndo).toBe(false);
  }
});

it('aborting render preparation cannot commit after its transport has gone away', async () => {
  const { execute, model, workspace } = host();
  const rendered = await compiler.compileCharDeskText('ABORTED', { format: 'plain' });
  let release!: () => void;
  vi.spyOn(compiler, 'compileCharDeskText').mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return rendered;
  });
  const controller = new AbortController();
  const before = model.documents.getContentVersion();
  const pending = execute(
    'canvas_write',
    { at: [0, 0], content: 'ABORTED', format: 'markdown' },
    { signal: controller.signal }
  );
  controller.abort();
  release();
  expect(await pending).toMatchObject({ ok: false, code: 'request_cancelled', canvasId: 'test' });
  expect(model.documents.getContentVersion()).toBe(before);
  expect(model.plane.materialize().size).toBe(0);
  expect(workspace.saveFile).not.toHaveBeenCalled();
});

it('preparing Code on one Canvas does not block another Canvas or change the human active view', async () => {
  const { model, workspace } = host();
  const first = workspace.active;
  model.documents.registerDocument('other', { grid: [] });
  const second = { address: model.documents.getDocumentAddress('other')! };
  workspace.files.push(second);
  const tools = localCapabilities(
    workspace as unknown as TerminalWorkspace,
    {
      forFile: (file: typeof first) => ({ id: file === first ? 'first' : 'second' }),
    } as unknown as LocalSessions,
    true
  );
  const rendered = await compiler.compileCharDeskText('A', { format: 'plain' });
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(compiler, 'compileCharDeskText').mockImplementationOnce(async () => {
    entered();
    await gate;
    return rendered;
  });
  const active = model.documents.getActiveAddress();
  const view = model.viewAt(active);
  const pending = tools.execute('canvas_code', {
    canvasId: 'first',
    mode: 'apply',
    script: "await canvas.write({at:[0,0],content:'A',format:'markdown'});",
  });
  await ready;
  expect(
    await tools.execute('canvas_write', { canvasId: 'second', at: [0, 0], content: 'B' })
  ).toMatchObject({ changed: true, persistence: 'saved' });
  expect(model.documents.getContentReader('other')!.getCell({ x: 0, y: 0 })?.char).toBe('B');
  expect(model.documents.getActiveAddress()).toEqual(active);
  expect(model.viewAt(active)).toEqual(view);
  release();
  expect(await pending).toMatchObject({ changed: true, persistence: 'saved' });
  expect(model.plane.getCell({ x: 0, y: 0 })?.char).toBe('A');
  expect(model.documents.getContentReader('other')!.getCell({ x: 0, y: 0 })?.char).toBe('B');
  expect(workspace.saveFile).toHaveBeenNthCalledWith(1, second);
  expect(workspace.saveFile).toHaveBeenNthCalledWith(2, first);
});

it('a retired file handle cannot commit into a reopened target after render preparation', async () => {
  const { execute, model, workspace } = host();
  const rendered = await compiler.compileCharDeskText('LATE', { format: 'plain' });
  let release!: () => void;
  vi.spyOn(compiler, 'compileCharDeskText').mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return rendered;
  });
  const version = model.documents.getContentVersion();
  const pending = execute('canvas_write', { at: [0, 0], content: 'LATE', format: 'markdown' });
  workspace.files.splice(0, 1, { address: model.documents.getActiveAddress() });
  release();
  expect(await pending).toMatchObject({ ok: false, code: 'canvas_not_found' });
  expect(model.documents.getContentVersion()).toBe(version);
  expect(model.plane.materialize().size).toBe(0);
  expect(workspace.saveFile).not.toHaveBeenCalled();
});

it('preserves verified Markdown blocks across direct and transactional writes and retires only edited blocks', async () => {
  const { execute, model } = host();
  const table = '| Name | Price |\n| --- | ---: |\n| **Apple** | 3 |';
  const code = ['```python', 'if ready:', '    run()', '', 'finish()', '```'].join('\n');
  const source = `## Heading\n\n${table}\n\n${code}`;
  const read = () => execute('canvas_read', { viewport: [-4, -2, 24, 14] });
  const write = await execute('canvas_write', { at: [-4, -2], content: source, format: 'markdown' });
  expect(await read()).toMatchObject({ content: source });
  const address = model.documents.getActiveAddress();
  expect(model.documents.getMarkdownBlocksAt(address)).toHaveLength(3);
  expect(write).toMatchObject({ persistence: 'saved' });

  const edited = await execute('canvas_write', { at: [-3, 2], content: '     ', writeMode: 'replace' });
  expect(model.documents.getMarkdownBlocksAt(address).map(block => block.source)).toEqual(['## Heading', code]);
  const content = (await read() as { content: string }).content;
  expect(content).toContain('## Heading');
  expect(content).toContain(code);
  expect(content).not.toContain('Apple');
  expect(await execute('canvas_history', { action: 'undo', operationId: (edited as { operationId: string }).operationId })).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ content: source });

  const script = `await canvas.write({ at: [0,20], content: ${JSON.stringify(code)}, format: "markdown" });
    return (await canvas.read({ bounds: [0,20,12,4] })).content;`;
  expect(await execute('canvas_code', { script, mode: 'apply' })).toMatchObject({ result: code, changed: true });
  expect(await execute('canvas_read', { viewport: [0,20,12,4] })).toMatchObject({ content: code });
});

it('copies complete mapped columns after reopening and preserves partial selections as visible text', async () => {
  const { model, execute } = host();
  const source = [
    '| 水果 | 数量 |', '| :--- | ---: |', '| **Green apple with cinnamon topping** | 3 |',
    '| | 2 |', '| [Pear](https://example.com) | 1 |',
  ].join('\n');
  const compiled = await compiler.compileCharDeskText(source, {
    format: 'markdown',
    markdown: {
      ...createTextProfileMarkdownOptions(DEFAULT_TEXT_RENDER_PROFILE, {
        forced: true, codexLayout: true, trackCanvasStyles: true,
      }),
      proseWrapWidth: 22,
    },
  });
  const { prepareCanvasRowsWrite } = await import('@chardesk/editor-core/writeText');
  model.apply(prepareCanvasRowsWrite({ x: -5, y: -2 }, compiled.rows.map(row => ({
    ...row,
    spans: row.spans.map(span => ({ ...span, color: span.color ?? '#000000' })),
  }))).patch);
  const address = model.documents.getActiveAddress();
  const block = model.documents.getMarkdownBlocksAt(address)[0]!;
  expect(block.table?.fragments.filter(([row, column]) => row === 1 && column === 0)).toHaveLength(4);
  const saved = serializeCanvasDocument(model.documents.getDocumentDraft()!);
  const reopened = new FreeformEditorSession('', { document: parseCanvasDocument(saved).document });
  models.push(reopened);
  const blocks = reopened.documents.getMarkdownBlocksAt(reopened.documents.getActiveAddress());
  expect(blocks[0]?.table).toEqual(block.table);

  const viewport = [-5, -2, 14, block.bounds.height] as const;
  const expected = '| 水果 |\n| :--- |\n| **Green apple with cinnamon topping** |\n|  |\n| [Pear](https://example.com) |';
  expect(await execute('canvas_read', { viewport })).toMatchObject({ content: expected });
  const copy = (area: readonly [number, number, number, number]) => {
    const [x, y, width, height] = area;
    return buildClipboardPayload(reopened.plane, [{ start: { x, y }, end: { x: x + width - 1, y: y + height - 1 } }],
      null, '#000000', 'markdown', blocks)?.plain;
  };
  expect(copy(viewport)).toBe(expected);
  expect(copy([11, -2, 5, block.bounds.height])).toBe('| 数量 |\n| ---: |\n| 3 |\n| 2 |\n| 1 |');
  expect(copy([-5, -2, 8, block.bounds.height])).toMatch(/^```text\n/);
  expect(copy([-5, 0, 14, block.bounds.height - 2])).not.toContain('| 水果 |');
  expect(copy([-4, 0, 5, 1])).toBe('**Green**');

  reopened.selection = { anchor: { x: -5, y: -2 }, focus: { x: -5 + block.bounds.width - 1, y: -2 + block.bounds.height - 1 } };
  expect(reopened.moveSelection(8, 20)).toBe(true);
  expect(buildClipboardPayload(reopened.plane, [{ start: { x: 3, y: 18 }, end: { x: 16, y: 18 + block.bounds.height - 1 } }],
    null, '#000000', 'markdown', reopened.documents.getMarkdownBlocksAt(reopened.documents.getActiveAddress()))?.plain).toBe(expected);
});
