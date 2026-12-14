import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeCharDeskDocumentEnvelope } from '@chardesk/document';
import { executeLocal } from '../../../packages/local-runtime/src/command.ts';
import { LocalSessions } from '../../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../../packages/local-runtime/src/workspace.ts';
import { resolveAppPaths } from '../../../packages/local-runtime/src/appPaths.ts';
import { startLocalEndpoint } from '../../../packages/local-runtime/src/ipc.ts';
import type { readCanvasSurface } from '../../../packages/canvas-capabilities/src/read.ts';

test('local Code Mode preserves scriptRef, render patch mode and one undo checkpoint after merging Web capabilities', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-code-merge-'));
  const previous = process.env.CHARDESK_HOME;
  process.env.CHARDESK_HOME = join(directory, 'home');
  const path = join(directory, 'work.chardesk'),
    scriptRef = join(directory, 'frame.js');
  let endpoint: Awaited<ReturnType<typeof startLocalEndpoint>> | undefined;
  let sessions: LocalSessions | undefined;
  let workspace: TerminalWorkspace | undefined;
  try {
    await writeFile(
      path,
      serializeCharDeskDocumentEnvelope({ mode: 'freeform', title: 'Code', body: 'OLD' })
    );
    sessions = await LocalSessions.open(resolveAppPaths());
    workspace = TerminalWorkspace.empty();
    await sessions.attach(workspace);
    await sessions.openPath(path);
    endpoint = await startLocalEndpoint(resolveAppPaths(), workspace, sessions);
    const call = (name: string, input: Record<string, unknown>) =>
      executeLocal(name, input, { file: path });
    const script =
      "await canvas.write({at:[0,0],content:'X X',format:'text',writeMode:'patch'});\nawait canvas.write({at:[0,1],content:'NOTE'});\nreturn 42;";
    await writeFile(scriptRef, script);
    const preview = await call('canvas_code', { scriptRef });
    expect(preview).toMatchObject({ mode: 'preview', writes: 2, result: 42 });
    expect(preview).not.toHaveProperty('scriptHash');
    expect(workspace.model.plane.get({ x: 0, y: 0 })?.char).toBe('O');
    const applied = (await call('canvas_code', { mode: 'apply', scriptRef, diagnostics: true })) as {
      operationId: string;
    };
    expect(applied).toMatchObject({
      mode: 'apply',
      writes: 2,
      result: 42,
      scriptHash: new Bun.CryptoHasher('sha256').update(script).digest('hex'),
    });
    const row = () => [0, 1, 2].map((x) => workspace!.model.plane.get({ x, y: 0 })?.char).join('');
    expect(row()).toBe('XLX');
    expect(workspace.model.plane.get({ x: 0, y: 1 })?.char).toBe('N');
    expect(await call('canvas_history', { action: 'undo', operationId: applied.operationId })).toMatchObject({
      ok: true,
    });
    expect(row()).toBe('OLD');
    expect(workspace.model.plane.get({ x: 0, y: 1 })).toBeUndefined();
    await writeFile(
      scriptRef,
      "await canvas.write({at:[0,0],content:'BAD'});\nthrow new Error('rollback');"
    );
    expect(await call('canvas_code', { mode: 'apply', scriptRef })).toMatchObject({
      ok: false,
      message: 'rollback',
      phase: 'evaluate',
      error: { name: 'Error', frames: [{ line: 2 }] },
    });
    expect(row()).toBe('OLD');
    expect(await call('canvas_code', { scriptRef, script: 'return 1' })).toMatchObject({
      ok: false,
      code: 'invalid_input',
      fields: ['/script', '/scriptRef'],
      message: expect.stringContaining('not both'),
    });
    await call('canvas_write', { at: [0, 0], content: 'Y Y', format: 'text', writeMode: 'replace' });
    expect(row()).toBe('Y Y');
    expect(await call('canvas_read', { format: 'text', viewport: [0, 0, 3, 1] }))
      .toMatchObject({ content: 'Y Y', level: 'exact' });
  } finally {
    await endpoint?.();
    await sessions?.dispose();
    workspace?.dispose();
    if (previous === undefined) delete process.env.CHARDESK_HOME;
    else process.env.CHARDESK_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('offline and live image reads share PNG blocks and target the current content without changing editor state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-image-read-'));
  const previous = process.env.CHARDESK_HOME;
  process.env.CHARDESK_HOME = join(directory, 'home');
  const path = join(directory, 'work.chardesk');
  let endpoint: Awaited<ReturnType<typeof startLocalEndpoint>> | undefined;
  let sessions: LocalSessions | undefined;
  let workspace: TerminalWorkspace | undefined;
  const read = async (input: Record<string, unknown>) => {
    const result = await executeLocal('canvas_read', input, { file: path }) as Awaited<
      ReturnType<typeof readCanvasSurface>
    >;
    if ('ok' in result) throw new Error(result.message);
    return result;
  };
  type ReadResult = Awaited<ReturnType<typeof read>>;
  const pixels = async (result: ReadResult) => {
    const block = result.contentBlocks.find((block) => block.type === 'image')!;
    expect(block.type).toBe('image');
    if (block.type !== 'image') throw new Error('Expected image');
    const bytes = Buffer.from(block.data, 'base64');
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const decoded = await loadImage(bytes);
    expect([decoded.width, decoded.height]).toEqual([block.width, block.height]);
    const canvas = createCanvas(decoded.width, decoded.height);
    const context = canvas.getContext('2d');
    context.drawImage(decoded, 0, 0);
    return context;
  };
  try {
    await writeFile(
      path,
      serializeCharDeskDocumentEnvelope({
        mode: 'freeform',
        title: 'Read',
        body: '[48;2;18;52;86m🦀界[m',
      })
    );
    const offline = await read({ format: 'image', viewport: [1, 0, 3, 1], detail: 'low' });
    expect(offline.contentBlocks.map(({ type }) => type)).toEqual(['image']);
    expect(offline).toMatchObject({
      viewport: [1, 0, 3, 1],
      image: { width: 27, height: 20 },
      format: 'image',
    });
    expect([...(await pixels(offline)).getImageData(0, 0, 1, 1).data]).toEqual([18, 52, 86, 255]);
    sessions = await LocalSessions.open(resolveAppPaths());
    workspace = TerminalWorkspace.empty();
    await sessions.attach(workspace);
    await sessions.openPath(path);
    const disk = await readFile(path, 'utf8');
    workspace.model.apply({
      rows: [{ y: -2, erase: [], spans: [{ x: -4, text: 'Memory', color: '#000000' }] }],
    });
    let background = '#112233';
    endpoint = await startLocalEndpoint(resolveAppPaths(), workspace, sessions, () => ({
      theme: 'dark',
      palette: { color: '#eeeeee', background },
    }));
    const viewport = { ...workspace.model.viewport },
      selection = structuredClone(workspace.model.selection),
      version = workspace.model.version;
    expect(await read({ format: 'text' })).toMatchObject({
      level: 'exact', viewport: [viewport.x, viewport.y, 100, 40],
    });
    const live = await read({
      format: 'image',
      include: ['appearance'],
      viewport: [-4, -2, 8, 2],
      detail: 'low',
    });
    expect((await read({ viewport: [-4, -2, 8, 2] })).content).toContain('Memory');
    expect(live).toMatchObject({
      format: 'image', viewport: [-4, -2, 8, 2],
      spans: expect.arrayContaining([expect.objectContaining({ attributes: { appearance: expect.any(Object) } })]),
    });
    expect([...(await pixels(live)).getImageData(71, 39, 1, 1).data]).toEqual([17, 34, 51, 255]);
    background = '#223344';
    const refreshed = await read({
      format: 'image',
      viewport: [-4, -2, 8, 2],
      detail: 'low',
    });
    expect(refreshed.content).toBe('');
    expect(refreshed.contentBlocks.map(({ type }) => type)).toEqual(['image']);
    expect([...(await pixels(refreshed)).getImageData(71, 39, 1, 1).data]).toEqual([
      34, 51, 68, 255,
    ]);
    expect(workspace.model.viewport).toEqual(viewport);
    expect(workspace.model.selection).toEqual(selection);
    expect(workspace.model.version).toBe(version);
    expect(await readFile(path, 'utf8')).toBe(disk);
  } finally {
    await endpoint?.();
    await sessions?.dispose();
    workspace?.dispose();
    if (previous === undefined) delete process.env.CHARDESK_HOME;
    else process.env.CHARDESK_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('local capabilities save files and route live edits into the owning history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-capabilities-'));
  const previous = process.env.CHARDESK_HOME;
  process.env.CHARDESK_HOME = join(directory, 'home');
  const path = join(directory, 'work.chardesk');
  let dispose: (() => Promise<void>) | undefined;
  let sessions: LocalSessions | undefined;
  let workspace: TerminalWorkspace | undefined;
  try {
    await writeFile(
      path,
      serializeCharDeskDocumentEnvelope({ mode: 'freeform', title: 'Test', body: 'A🦀界' })
    );
    const written = (await executeLocal(
      'canvas_write',
      { at: [0, 2], content: 'Hello' },
      { file: path }
    )) as { persistence: string };
    expect(written.persistence).toBe('saved');
    const read = (await executeLocal(
      'canvas_read',
      { viewport: [0, 0, 20, 4] },
      { file: path }
    )) as { content: string };
    expect(read.content).toContain('A🦀界');
    expect(read.content).toContain('Hello');
    sessions = await LocalSessions.open(resolveAppPaths());
    workspace = TerminalWorkspace.empty();
    await sessions.attach(workspace);
    await sessions.openPath(path);
    dispose = await startLocalEndpoint(resolveAppPaths(), workspace, sessions);
    const viewport = { ...workspace.model.viewport };
    const live = (await executeLocal(
      'canvas_write',
      { at: [0, 4], content: 'Live' },
      { file: path }
    )) as { operationId: string; persistence: string };
    expect(live.persistence).toBe('saved');
    expect(live.operationId).toBeDefined();
    expect(workspace.model.plane.get({ x: 0, y: 4 })?.char).toBe('L');
    expect(workspace.model.viewport).toEqual(viewport);
    const preview = (await executeLocal(
      'canvas_code',
      { script: "await canvas.write({at:[0,6],content:'Preview'}); return 1;" },
      { file: path }
    )) as { mode: string };
    expect(preview).toMatchObject({ mode: 'preview' });
    expect(workspace.model.plane.get({ x: 0, y: 6 })).toBeUndefined();
    const applied = (await executeLocal(
      'canvas_code',
      {
        mode: 'apply',
        script:
          "await canvas.write({at:[0,6],content:'First'}); await canvas.write({at:[0,7],content:'Second'}); return 42;",
      },
      { file: path }
    )) as { operationId: string; result: number; persistence: string };
    expect(applied.result).toBe(42);
    expect(applied.persistence).toBe('saved');
    const codeUndo = (await executeLocal(
      'canvas_history',
      { action: 'undo', operationId: applied.operationId },
      { file: path }
    )) as { ok: boolean };
    expect(codeUndo.ok).toBe(true);
    expect(workspace.model.plane.get({ x: 0, y: 6 })).toBeUndefined();
    expect(workspace.model.plane.get({ x: 0, y: 7 })).toBeUndefined();
    const undo = (await executeLocal(
      'canvas_history',
      { action: 'undo', operationId: live.operationId },
      { file: path }
    )) as { ok: boolean };
    expect(undo.ok).toBe(true);
    expect(workspace.model.plane.get({ x: 0, y: 4 })).toBeUndefined();
    await dispose();
    dispose = undefined;
  } finally {
    await dispose?.();
    await sessions?.dispose();
    workspace?.dispose();
    if (previous === undefined) delete process.env.CHARDESK_HOME;
    else process.env.CHARDESK_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('independent local clients share a live version, reject stale writes and retain the human view', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-shared-writes-'));
  const previous = process.env.CHARDESK_HOME;
  process.env.CHARDESK_HOME = join(directory, 'home');
  const path = join(directory, 'shared.chardesk');
  let endpoint: Awaited<ReturnType<typeof startLocalEndpoint>> | undefined;
  let sessions: LocalSessions | undefined;
  let workspace: TerminalWorkspace | undefined;
  try {
    await writeFile(
      path,
      serializeCharDeskDocumentEnvelope({ mode: 'freeform', title: 'Shared', body: 'ORIGINAL' })
    );
    sessions = await LocalSessions.open(resolveAppPaths());
    workspace = TerminalWorkspace.empty();
    await sessions.attach(workspace);
    await sessions.openPath(path);
    endpoint = await startLocalEndpoint(resolveAppPaths(), workspace, sessions);
    workspace.model.commands.pointAt({ x: 3, y: 0 });
    const view = workspace.model.viewAt(workspace.requireActive().address!);
    const read = (await executeLocal(
      'canvas_read',
      { viewport: [0, 0, 10, 1] },
      { file: path }
    )) as { version: string };
    const results = (await Promise.all(
      ['ONE', 'TWO'].map((content) =>
        executeLocal(
          'canvas_write',
          {
            at: [0, 2],
            content,
            baseVersion: read.version,
          },
          { file: path }
        )
      )
    )) as Array<{ code?: string; operationId?: string; version?: string; persistence?: string }>;
    const winner = results.find((result) => result.persistence === 'saved');
    if (!winner?.version || !winner.operationId) throw new Error('Saved write lacks version or operation ID');
    expect(results.filter((result) => result.persistence === 'saved')).toHaveLength(1);
    expect(results.filter((result) => result.code === 'version_conflict')).toHaveLength(1);
    expect(sessions.content.resolveToolReference(sessions.forFile(workspace.requireActive())!.id, 'v', winner.version)).toBe(
      workspace.model.documents.getContentVersion(workspace.requireActive().address!.documentId)
    );
    expect(workspace.model.viewAt(workspace.requireActive().address!)).toEqual(view);
    expect(
      await executeLocal(
        'canvas_history',
        { action: 'undo', operationId: winner.operationId, baseVersion: read.version },
        { file: path }
      )
    ).toMatchObject({ ok: false, code: 'version_conflict' });
    const undoInput = { action: 'undo', operationId: winner.operationId, baseVersion: winner.version, requestId: 'undo-once' };
    const undone = await executeLocal('canvas_history', undoInput, { file: path });
    expect(undone).toMatchObject({ ok: true, persistence: 'saved' });
    expect(await executeLocal('canvas_history', undoInput, { file: path })).toEqual(undone);
    expect(await executeLocal('canvas_history', { action: 'undo', operationId: winner.operationId }, { file: path }))
      .toMatchObject({ ok: false, code: 'operation_not_undoable' });
    expect(workspace.model.plane.getCell({ x: 0, y: 2 })).toBeUndefined();
    expect(await readFile(path, 'utf8')).toContain('ORIGINAL');
    workspace.model.commands.insert('H');
    expect(
      await executeLocal(
        'canvas_write',
        { at: [0, 3], content: 'STALE', baseVersion: winner.version },
        { file: path }
      )
    ).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(workspace.model.plane.getCell({ x: 0, y: 3 })).toBeUndefined();
    const version = workspace.model.documents.getContentVersion(
      workspace.requireActive().address!.documentId
    );
    let commits = 0;
    const detach = workspace.model.documents.subscribeContent(() => {
      commits++;
    });
    const request = {
      at: [0, 4],
      content: 'ONE EXECUTION',
      baseVersion: version,
      requestId: 'parallel-request',
    };
    const repeated = await Promise.all([
      executeLocal('canvas_write', request, { file: path }),
      executeLocal('canvas_write', request, { file: path }),
    ]);
    expect(repeated[0]).toEqual(repeated[1]);
    expect(repeated[0]).toMatchObject({
      changed: true,
      persistence: 'saved',
      operationId: expect.any(String),
    });
    expect(commits).toBe(1);
    detach();
  } finally {
    await endpoint?.();
    await sessions?.dispose();
    workspace?.dispose();
    if (previous === undefined) delete process.env.CHARDESK_HOME;
    else process.env.CHARDESK_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
