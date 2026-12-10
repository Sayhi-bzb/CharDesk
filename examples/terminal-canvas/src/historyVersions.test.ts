import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { resolveAppPaths } from '../../../packages/local-runtime/src/appPaths.ts';
import { LocalSessions } from '../../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../../packages/local-runtime/src/workspace.ts';
import { callRunningSession, startLocalEndpoint } from '../../../packages/local-runtime/src/ipc.ts';
import { CanvasSurface } from './surface.ts';
import { attachControls } from './controller.ts';

async function historyFixture() {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-history-'));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: root } });
  let workspace: TerminalWorkspace;
  let sessions: LocalSessions;
  let endpoint: Awaited<ReturnType<typeof startLocalEndpoint>>;
  let file: string | undefined;
  async function open() {
    sessions = await LocalSessions.open(paths);
    workspace = TerminalWorkspace.empty();
    await sessions.attach(workspace);
    if (file) await sessions.openPath(file);
    else file = (await sessions.create('History')).path;
    endpoint = await startLocalEndpoint(paths, workspace, sessions);
  }
  async function close() {
    await endpoint?.();
    await workspace?.saveAll();
    await sessions?.dispose();
    workspace?.dispose();
  }
  await open();
  return {
    get workspace() {
      return workspace;
    },
    get sessions() {
      return sessions;
    },
    async restart() {
      await close();
      await open();
    },
    async dispose() {
      await close();
      await rm(root, { recursive: true, force: true });
    },
    async call(name: string, input: Record<string, unknown>, id = 'reviewer') {
      const reply = await callRunningSession(paths, { file: file! }, `canvas_${name}`, input, {
        id,
        name: id.toUpperCase(),
      });
      expect(reply.found).toBe(true);
      return (reply as { result: Record<string, unknown> }).result;
    },
  };
}

test('history survives a restart, shows the full old canvas, and reverts one agent without reverting other editors', async () => {
  const f = await historyFixture();
  async function terminal() {
    const clock = new ManualClock();
    const setup = await createTestRenderer({ width: 82, height: 25, clock });
    const surface = new CanvasSurface(setup.renderer, f.workspace.model, 'History', 'darwin');
    setup.renderer.root.add(surface);
    const detach = attachControls(surface, () => {}, undefined, f.workspace, f.sessions);
    await setup.renderOnce();
    return {
      setup,
      clock,
      surface,
      async dispose() {
        detach();
        await setup.dispose();
      },
    };
  }
  let tui = await terminal();
  try {
    await f.call('write', { at: [35, 8], content: 'BASELINE' });
    const a = await f.call(
      'write',
      {
        at: [4, 3],
        content: '🦀A',
        style: { color: '#aabbcc', bgColor: '#112233', href: 'https://example.com' },
      },
      'agent-a'
    );
    const b = await f.call('write', { at: [24, 3], content: 'B LATER' }, 'agent-b');
    expect(a).toMatchObject({ persistence: 'saved' });
    expect(b).toMatchObject({ persistence: 'saved' });
    tui.surface.setTool('edit');
    f.workspace.model.focusPoint({ x: 14, y: 3 });
    const { x, y } = f.workspace.model.viewport;
    await tui.setup.mockMouse.click(14 - x, 4 - y);
    expect(f.workspace.model.cursor).toEqual({ x: 14, y: 3 });
    tui.setup.mockInput.pressKey('x');
    await tui.setup.renderOnce();
    expect(f.workspace.model.plane.get({ x: 14, y: 3 })?.char).toBe('x');
    await f.workspace.saveAll();
    const version = a.version as string;
    await tui.dispose();
    await f.restart();
    tui = await terminal();

    const history = await f.call('history', { action: 'list', agentId: 'agent-a' });
    expect(history.entries).toMatchObject([
      { version, agent: { id: 'agent-a' }, bounds: [4, 3, 3, 1] },
    ]);
    const activeId = f.sessions.forFile(f.workspace.active!)!.reference;
    const listing = await f.call('manage', { action: 'list' });
    expect(listing).toMatchObject({
      currentCanvasId: activeId,
      currentCanvas: { canvasId: activeId, active: true, editable: true },
      canvases: expect.arrayContaining([expect.objectContaining({ canvasId: activeId, active: true })]),
    });
    expect(await f.call('history', { action: 'show', version, limit: 1 })).toMatchObject({
      cellsStatus: 'requires_bounds', bounds: [4, 3, 3, 1],
    });
    expect(await f.call('history', { action: 'show', version, bounds: [40, 30, 2, 1] })).toMatchObject({
      cellsStatus: 'available', cells: [], next: null,
    });
    const historyBounds = [4, 3, 3, 1];
    const first = await f.call('history', { action: 'show', version, bounds: historyBounds, limit: 1 });
    expect(first).toMatchObject({ cellsStatus: 'available', next: 1 });
    expect(await f.call('history', { action: 'show', version, bounds: historyBounds, limit: 1, offset: first.next }))
      .toMatchObject({ cellsStatus: 'available', cells: [expect.arrayContaining(['6,3'])], next: null });
    const change = await f.call('history', { action: 'show', version, bounds: [4, 3, 2, 1] });
    expect(change).toMatchObject({ version, cellsStatus: 'available', cells: [expect.arrayContaining(['4,3'])], next: null });
    const old = await f.call('read', {
      version,
      viewport: [4, 3, 40, 6],
      include: ['storedStyle'],
      format: 'text',
    });
    expect(old).toMatchObject({ version });
    expect(old.content).toContain('🦀A');
    expect(old.content).toContain('BASELINE');
    expect(old.content).not.toContain('B LATER');
    const file = f.workspace.active!;
    const id = f.sessions.forFile(file)!.id;
    expect(version).toMatch(/^v-[0-9a-hjkmnp-tv-z]{8}$/);
    const canonical = f.sessions.content.resolveToolReference(id, 'v', version);
    const archived = f.sessions.content.history.snapshot(id, canonical)!;
    expect(archived.pages[0]!.grid).toContainEqual([
      '4,3',
      expect.objectContaining({
        char: '🦀',
        color: '#aabbcc',
        bgColor: '#112233',
        href: 'https://example.com',
      }),
    ]);
    const liveView = { ...f.workspace.model.viewport };
    const button = tui.surface.headerControls.find((control) => control.id === 'history')!;
    await tui.setup.mockMouse.click(button.x + 1, button.y);
    await tui.setup.renderOnce();
    expect(tui.surface.panel?.title).toBe('History');
    tui.setup.mockInput.pressArrow('down');
    tui.setup.mockInput.pressArrow('down');
    tui.setup.mockInput.pressEnter();
    await tui.setup.renderOnce();
    expect(tui.surface.panel?.title).toBe('Change details');
    tui.setup.mockInput.pressEnter();
    await tui.setup.renderOnce();
    expect(tui.surface.viewingHistory).toBe(true);
    expect(tui.setup.captureCharFrame()).toContain('🦀A');
    expect(tui.setup.captureCharFrame()).not.toContain('B LATER');
    tui.setup.mockInput.pressArrow('right');
    await tui.setup.renderOnce();
    expect(f.workspace.model.viewport).toEqual(liveView);
    tui.setup.mockInput.pressEscape();
    tui.clock.advance(40);
    await tui.setup.renderOnce();
    expect(tui.surface.viewingHistory).toBe(false);

    const preview = await f.call('history', { action: 'revert', version });
    expect(preview).toMatchObject({ canRevert: true, conflictCount: 0 });
    expect(await f.call('history', { action: 'revert', version, mode: 'apply', requestId: 'revert-a' }))
      .toMatchObject({ ok: false, code: 'invalid_input', message: expect.stringContaining('baseVersion') });
    const request = {
      action: 'revert',
      version,
      mode: 'apply',
      baseVersion: preview.baseVersion,
      requestId: 'revert-a',
    };
    const reverted = await f.call('history', request);
    expect(reverted).toMatchObject({ changed: true, persistence: 'saved' });
    expect(await f.call('history', { ...request, version: canonical })).toMatchObject({ version: reverted.version });
    expect(f.workspace.model.plane.get({ x: 4, y: 3 })).toBeUndefined();
    expect(f.workspace.model.plane.get({ x: 14, y: 3 })?.char).toBe('x');
    expect(f.workspace.model.plane.get({ x: 24, y: 3 })?.char).toBe('B');
    const after = await f.call('history', { action: 'list', limit: 2 });
    expect(after.entries).toMatchObject([
      { version: reverted.version, reverts: version },
      { action: 'edit' },
    ]);
    await tui.dispose();
    await f.restart();
    tui = await terminal();
    expect(f.workspace.model.plane.get({ x: 4, y: 3 })?.char.trim() ?? '').toBe('');
    expect(f.workspace.model.plane.get({ x: 14, y: 3 })?.char).toBe('x');
    expect(f.workspace.model.plane.get({ x: 24, y: 3 })?.char).toBe('B');
  } finally {
    await tui.dispose();
    await f.dispose();
  }
});

test('history rejects a stale preview and treats either cell of a wide glyph as an overlapping edit', async () => {
  const f = await historyFixture();
  try {
    const original = await f.call('write', { at: [4, 3], content: '🦀' }, 'agent-a');
    const input = { action: 'revert', version: original.version };
    const preview = await f.call('history', input);
    expect(preview).toMatchObject({ canRevert: true });
    const later = await f.call('write', { at: [5, 3], content: 'B' }, 'agent-b');
    expect(
      await f.call('history', { ...input, mode: 'apply', baseVersion: preview.baseVersion })
    ).toMatchObject({ ok: false, code: 'version_conflict' });
    const conflict = await f.call('history', input);
    expect(conflict).toMatchObject({
      canRevert: false,
      conflicts: expect.arrayContaining([[5, 3]]),
    });
    expect(
      await f.call('history', { ...input, mode: 'apply', baseVersion: later.version })
    ).toMatchObject({ ok: false, code: 'history_conflict' });
    expect(f.workspace.model.plane.get({ x: 5, y: 3 })?.char).toBe('B');
  } finally {
    await f.dispose();
  }
});

test('reverting one Markdown write preserves disjoint Markdown blocks and their stored source', async () => {
  const f = await historyFixture();
  try {
    const a = await f.call(
      'write',
      {
        at: [2, 2],
        content: '## Alpha source',
        format: 'markdown',
      },
      'agent-a'
    );
    const b = await f.call(
      'write',
      {
        at: [2, 12],
        content: '## Beta source',
        format: 'markdown',
      },
      'agent-b'
    );
    expect(a).toMatchObject({ persistence: 'saved' });
    expect(b).toMatchObject({ persistence: 'saved' });
    expect(f.workspace.model.documents.getDocumentDraft()!.pages[0]!.markdownBlocks).toHaveLength(2);
    const version = a.version;
    const preview = await f.call('history', { action: 'revert', version });
    expect(preview).toMatchObject({ canRevert: true });
    expect(
      await f.call('history', {
        action: 'revert',
        mode: 'apply',
        version,
        baseVersion: preview.baseVersion,
      })
    ).toMatchObject({ persistence: 'saved', changed: true });
    const documents = f.workspace.model.documents;
    expect(
      documents.getMarkdownBlocksAt(documents.getActiveAddress()).map((block) => block.source)
    ).toEqual(['## Beta source']);
    await f.restart();
    const live = await f.call('read', { viewport: [2, 12, 30, 1] });
    expect(live.content).toContain('## Beta source');
    const old = await f.call('read', { version, viewport: [2, 2, 30, 1] });
    expect(old.content).toContain('## Alpha source');
  } finally {
    await f.dispose();
  }
});
