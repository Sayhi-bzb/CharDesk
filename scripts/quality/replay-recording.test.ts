import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { RGBA, rgbToHex } from '@opentui/core';
import { gridEntriesToCellPlaneOperation } from '@chardesk/cell-plane';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { CanvasHistoryProjection, replaySnapshot } from '../../packages/local-runtime/src/canvasHistory.ts';
import { callRunningSession, startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { parseCanvasDocument } from '../../packages/editor-core/src/documentText.ts';
import { parseTrace, readReplayInitial } from './replay-trace.ts';
import {
  createReplayEffects, DEFAULT_TIMELINE_ZOOM, playheadColor, TIMELINE_MIN_TICK_MS, timelineZoomSpan,
} from './replay-effects.ts';
import { ReplayTrackScroll } from './replay-scroll.ts';
import { captureReplay, createRecordingDiscovery, createRecordingSearch, discoverRecordings, observeReplay, readRecording, removeReplayRecording, serializeRecording, setReplayArchived, versionAt, type ReplayActivity } from './replay-recording.ts';

test('legacy imports preserve action bounds and leave existing archives intact on conflict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-import-'));
  const source = join(root, 'legacy', 'run-a');
  const other = join(root, 'other', 'run-a');
  const library = join(root, 'recordings');
  const path = join(library, 'run-a', 'recording.json');
  const invoke = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, 'scripts/quality/replay-import.ts', '--out', library, ...args], {
      stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  };
  try {
    for (const directory of [source, other]) {
      await mkdir(join(directory, 'evidence'), { recursive: true });
      await writeFile(join(directory, 'evidence', 'tool-calls.jsonl'), JSON.stringify({
        tool: 'canvas_read', id: 'first', startedAt: 5, finishedAt: 9,
        code: directory === source ? 0 : 1, output: { bounds: [2, 3, 4, 5] },
      }));
    }
    expect(await invoke('--from', source, '--dry-run')).toMatchObject({ exit: 0, stdout: expect.stringContaining('Would import') });
    expect(await Bun.file(path).exists()).toBe(false);
    expect(await invoke('--from', source)).toMatchObject({ exit: 0 });
    const content = await readFile(path, 'utf8');
    expect(await readRecording(join(library, 'run-a'))).toMatchObject({
      evidence: 'history unavailable', versions: [],
      calls: [{ id: 'first', status: 'completed', bounds: { x: 2, y: 3, width: 4, height: 5 } }],
    });
    expect(await discoverRecordings([library])).toEqual([{ directory: join(library, 'run-a'), title: 'run-a' }]);
    expect(await discoverRecordings([library], { requireCanvas: true })).toEqual([]);
    expect(await invoke('--from', source)).toMatchObject({ exit: 0, stdout: expect.stringContaining('Skipped') });
    expect(await invoke('--from', other)).toMatchObject({ exit: 1, stderr: expect.stringContaining('Conflicts') });
    expect(await readFile(path, 'utf8')).toEqual(content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('legacy starting snapshots preserve wide cells, regional coordinates and captured styles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-initial-'));
  const evidence = join(root, 'evidence');
  const path = join(evidence, 'before.json');
  try {
    await mkdir(evidence);
    const read = {
      format: 'text', level: 'exact', viewport: [-2, -3, 4, 1] as [number, number, number, number], content: '界 A',
      spans: [{ x: -2, y: -3, width: 2, attributes: { storedStyle: { color: '#ff0000', attrs: { bold: true } } } }],
    };
    await writeFile(path, JSON.stringify(read));
    const initial = await readReplayInitial(root);
    expect(initial?.viewport).toEqual(read.viewport);
    const { document } = parseCanvasDocument(initial!.source);
    const grid = new Map(document.pages[0]!.grid);
    expect(grid.get('-2,-3')).toMatchObject({ char: '界', color: '#ff0000', attrs: { bold: true } });
    expect(grid.get('1,-3')?.char).toBe('A');
    expect(grid.get('0,-3')?.char ?? ' ').toBe(' ');
    expect(grid.get('0,-3')?.attrs?.bold).toBeUndefined();
    await writeFile(path, JSON.stringify({ ...read, nextViewport: [-2, -2, 4, 1] }));
    expect(await readReplayInitial(root)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('sequential source traces can be logged out of order while overlaps stay unsupported', () => {
  const call = { tool: 'canvas_read', identity: 'first', input: {}, output: {}, code: 0 };
  const first = JSON.stringify({ ...call, startedAt: 1, finishedAt: 2 });
  const second = JSON.stringify({ ...call, startedAt: 3, finishedAt: 4 });
  expect(parseTrace([second, first].join('\n')).map(({ startedAt }) => startedAt)).toEqual([1, 3]);
  const overlapping = JSON.stringify({ ...call, startedAt: 1, finishedAt: 3 });
  expect(() => parseTrace([first, overlapping].join('\n'))).toThrow('Overlapping tool calls');
});

test('activity archives round-trip foreground modes and recover legacy byte objects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-activity-'));
  const operation = gridEntriesToCellPlaneOperation('styled', [['0,0', {
    char: 'x', color: '#ff0000', foregroundMode: 'fixed',
  }]])!;
  if (!('payload' in operation)) throw new Error('Expected an encoded cell operation');
  const archive = serializeRecording({
    schemaVersion: 1, title: 'Styled', evidence: 'recorded', calls: [], versions: [],
    activities: [{ timestamp: 1, event: {
      kind: 'write', canvasId: 'canvas', documentId: 'document', pageId: 'page', version: 'version',
      agent: { id: 'a' }, bounds: operation.bounds, before: operation, after: operation, writtenCells: 1,
    } }],
  });
  try {
    const path = join(root, 'recording.json');
    const legacy = JSON.parse(archive);
    legacy.activities[0].event.before.foregroundModes = { ...operation.foregroundModes };
    for (const source of [archive, JSON.stringify(legacy)]) {
      await writeFile(path, source);
      const [{ event }] = (await readRecording(root)).activities!;
      if (!('before' in event)) throw new Error('Expected a replay mutation');
      expect(event.before).toEqual(operation);
      expect(event.after).toEqual(operation);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('read-only frames publish matching Cells and Markdown across a copy and a same-time seek', async () => {
  const original = TerminalWorkspace.empty();
  const replay = TerminalWorkspace.empty();
  const model = replay.model;
  const writes: string[] = [];
  const firstCopy = Promise.withResolvers<{ status: 'written' }>();
  const detach = model.configureClipboard({
    read: async () => ({ error: 'clipboard-failed' }),
    write: async (payload) => {
      writes.push(payload.plain);
      return writes.length === 1 ? firstCopy.promise : { status: 'written' };
    },
  });
  const bounds = { x: 2, y: 3, width: 4, height: 1 };
  original.model.apply({
    rows: [{ y: 3, erase: [], spans: [{ x: 2, text: '界🦀', color: '#ff0000', attrs: { bold: true } }] }],
    markdownBlocks: [{ source: '## 界🦀', bounds, lines: ['界🦀'] }],
  });
  const initial = original.model.documents.getDocumentDraft()!;
  const blocks = initial.pages[0]!.markdownBlocks!;
  const cells = initial.pages[0]!.grid!;
  const timestamp = 100;
  const versions = [
    { version: 'first', parentVersion: null, checkpoint: initial, timestamp, change: { cells: [] } },
    {
      version: 'second', parentVersion: 'first', checkpoint: null, timestamp,
      change: {
        cells: cells.map(([key, cell], index): [string, typeof cell, typeof cell | null] => [
          key, cell, index === 0 ? { ...cell, char: 'X' } : null,
        ]),
        metadata: { before: { markdownBlocks: blocks }, after: { markdownBlocks: [] } },
      },
    },
  ];
  const projection = new CanvasHistoryProjection(versions);
  const replacement = new CanvasHistoryProjection(versions);
  const select = () => { model.selection = { anchor: { x: 2, y: 3 }, focus: { x: 5, y: 3 } }; };
  const copy = (options: Parameters<typeof model.commands.copy>[0]) => {
    const result = model.commands.copy(options);
    if (result.status !== 'pending') throw new Error('Expected a pending copy');
    return result.completion;
  };
  try {
    const base = model.documents.getDocumentDraft();
    model.setInspectionFrame(projection.seek(0));
    const identity = model.contentReadIdentity;
    select();
    const pending = copy({ markdown: true });
    expect(writes[0]).toBe('## 界🦀');
    expect(versionAt(versions, timestamp)).toBe(1);
    model.setInspectionFrame(projection.seek(1));
    expect(model.contentReadIdentity).not.toBe(identity);
    expect(model.selection).toBeNull();
    select();
    await copy({ markdown: true });
    expect(writes[1]?.trim()).toBe('**X**');
    firstCopy.resolve({ status: 'written' });
    expect((await pending).succeeded).toBe(true);
    model.setInspectionFrame(projection.seek(0));
    select();
    await copy({ ansi: true });
    expect(writes[2]).toContain('界🦀');
    expect(writes[2]).toBe('[1;91m界🦀[m');
    const first = replacement.seek(0);
    model.setInspectionFrame(first);
    const replacementIdentity = model.contentReadIdentity;
    const other = new CanvasHistoryProjection(versions);
    try {
      const sameRevision = other.seek(0);
      expect(sameRevision.reader.getRevision()).toBe(first.reader.getRevision());
      model.setInspectionFrame(sameRevision);
      expect(model.contentReadIdentity).not.toBe(replacementIdentity);
    } finally {
      model.setInspectionFrame();
      other.dispose();
    }
    expect(model.documents.getDocumentDraft()).toEqual(base);
    expect(model.canUndo).toBe(false);
    expect(model.dirty).toBe(false);
  } finally {
    firstCopy.resolve({ status: 'written' });
    detach();
    projection.dispose();
    replacement.dispose();
    replay.dispose();
    original.dispose();
  }
});

test('timeline zoom starts between the full recording and one activity highlight', () => {
  expect(TIMELINE_MIN_TICK_MS).toBe(100);
  expect(timelineZoomSpan(6100, 0)).toBe(6100);
  expect(timelineZoomSpan(6100, DEFAULT_TIMELINE_ZOOM)).toBe(2706);
  expect(timelineZoomSpan(6100, 1)).toBe(1200);
  expect(timelineZoomSpan(400, DEFAULT_TIMELINE_ZOOM)).toBe(400);
});

test('track scrolling drops cross-axis motion until a new gesture starts', () => {
  const clock = new ManualClock();
  const movements: number[] = [];
  const gesture = new ReplayTrackScroll(clock, (delta) => movements.push(delta));
  expect(gesture.handle('horizontal', 1)).toBe(false);
  clock.advance(20);
  expect(gesture.handle('vertical')).toBe(true);
  expect(gesture.handle('horizontal', 1)).toBe(false);
  clock.advance(100);
  expect(movements).toEqual([]);
  expect(gesture.handle('vertical')).toBe(true);
  clock.advance(141);
  expect(gesture.handle('horizontal', 2)).toBe(false);
  clock.advance(44);
  expect(movements).toEqual([]);
  clock.advance(1);
  expect(movements).toEqual([2]);
  expect(gesture.handle('vertical')).toBe(false);
  expect(gesture.handle('horizontal', -1)).toBe(false);
  expect(movements).toEqual([2, -1]);
  clock.advance(141);
  expect(gesture.handle('horizontal', 1)).toBe(false);
  gesture.reset();
  clock.advance(50);
  expect(movements).toEqual([2, -1]);
});

test('recording search ranks exact and prefix matches above spread-out terms', () => {
  const titles = ['archive.replay_starry', 'evals-starry-replay', 'starry-replay-v2', 'Starry Replay'];
  const filter = createRecordingSearch(titles.map((title) => ({ title, directory: title })));
  expect(filter('ＳＴＡＲＲＹ Replay').map(({ title }) => title)).toEqual(titles.slice().reverse());
  expect(filter('').map(({ title }) => title)).toEqual(titles);
  expect(filter('missing replay')).toEqual([]);
});

test('Canvas recordings and equally ranked search results show the newest start first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-recording-order-'));
  try {
    for (const [title, timestamp, startedAt] of [
      ['alpha replay', 5000, 1000],
      ['zulu replay', 3000, 2000],
      ['middle replay', 1500, undefined],
      ['undated replay', undefined, undefined],
    ] as const) {
      const directory = join(root, title);
      await mkdir(directory);
      await writeFile(join(directory, 'recording.json'), JSON.stringify({
        schemaVersion: 1, title, evidence: 'recorded',
        versions: [{ timestamp, checkpoint: {} }],
        calls: startedAt === undefined ? [] : [{ startedAt }],
      }));
    }
    const results = await discoverRecordings([root], { requireCanvas: true });
    const expected = ['zulu replay', 'middle replay', 'alpha replay', 'undated replay'];
    expect(results.map(({ title }) => title)).toEqual(expected);
    expect(createRecordingSearch(results)('replay').map(({ title }) => title)).toEqual(expected);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('repeated discovery picks up completed archives and forgets removed ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-recording-discovery-'));
  try {
    const discover = createRecordingDiscovery([join(root, 'library')], false);
    expect(await discover()).toEqual([]);
    const directory = join(root, 'library', 'new-record');
    await mkdir(directory, { recursive: true });
    const archive = join(directory, 'recording.json');
    await writeFile(archive, '{');
    expect(await discover()).toEqual([]);
    await writeFile(archive, JSON.stringify({
      schemaVersion: 1, title: 'New record', evidence: 'recorded',
      versions: [{ timestamp: 3000, checkpoint: {} }], calls: [],
    }));
    const expected = await discover();
    expect(expected).toMatchObject([{ directory, title: 'new-record' }]);
    expect(await discover()).toEqual(expected);
    await rm(archive);
    expect(await discover()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('archiving is reversible and deleting removes only the selected archive revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-recording-management-'));
  try {
    const directory = join(root, 'run');
    await mkdir(directory);
    const archive = join(directory, 'recording.json');
    const evidence = join(directory, 'evidence.txt');
    const recording = { schemaVersion: 1, title: 'Run', evidence: 'recorded',
      versions: [{ timestamp: 3000, checkpoint: {} }], calls: [] };
    await writeFile(archive, JSON.stringify(recording));
    await writeFile(evidence, 'Preserve evaluation evidence');
    const discover = createRecordingDiscovery([root], false);
    const [initial] = await discover();
    expect(initial?.archived).toBe(false);
    await setReplayArchived(initial!, true);
    const [archived] = await discover();
    expect(archived?.archived).toBe(true);
    expect(await readFile(archive, 'utf8')).toBe(JSON.stringify(recording));
    await setReplayArchived(archived!, false);
    const [restored] = await discover();
    expect(restored?.archived).toBe(false);
    await writeFile(archive, JSON.stringify({ ...recording, title: 'Replacement' }));
    await expect(removeReplayRecording(restored!)).rejects.toThrow('changed');
    const [replacement] = await discover();
    await removeReplayRecording(replacement!);
    expect(await discover()).toEqual([]);
    expect(await readFile(evidence, 'utf8')).toBe('Preserve evaluation evidence');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('playhead uses the difference between white and the range color', () => {
  expect(rgbToHex(playheadColor(RGBA.fromHex('#102060')))).toBe('#efdf9f');
  expect(rgbToHex(playheadColor(RGBA.fromHex('#777777')))).toBe('#888888');
});

test('replay titles follow the sampled animations, agent visibility and floating panels', async () => {
  const setup = await createTestRenderer({ width: 80, height: 20, clock: new ManualClock() });
  const workspace = TerminalWorkspace.empty();
  try {
    const surface = new CanvasSurface(setup.renderer, workspace.model, 'Replay titles');
    setup.renderer.root.add(surface);
    workspace.model.viewport = { ...workspace.model.viewport, x: 0, y: 0 };
    const effects = createReplayEffects(surface);
    const event = (id: string, timestamp: number, x: number): ReplayActivity => ({
      timestamp, event: {
        kind: 'read', canvasId: 'canvas', documentId: 'doc', pageId: 'page', version: 'version',
        agent: { id }, bounds: { x, y: 5, width: 6, height: 2 },
      },
    });
    const end = effects.setEvents([event('a', 10, 2), event('b', 20, 15), event('a', 30, 35)], ['b', 'a']);
    const hiddenAgents = new Set<string>();
    let detail = false;
    surface.replay = {
      frame: (viewport, source) => effects.frame(viewport, source, hiddenAgents),
      toggleTimeline() {}, timelineOpen: () => true, ownsInput: () => false,
      detailBounds: () => detail
        ? { x: surface.canvasBounds.x + 35, y: surface.canvasBounds.y + 4, width: 17, height: 1 }
        : undefined,
    };
    effects.seek(35);
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const labelRow = surface.canvasBounds.y + 4;
    expect(frame.split('\n')[labelRow]!.indexOf('002')).toBe(surface.canvasBounds.x + 36);
    expect(frame.match(/002/g)).toHaveLength(1);
    expect(frame).not.toContain('[002]');
    expect(frame).toContain('001');
    const { labels } = effects.frame(workspace.model.viewport, workspace.model.plane);
    expect(labels[0]).toMatchObject({ name: '002', color: effects.agentPresentation('a').color });
    expect(effects.agentPresentation('b').number).toBe('001');
    detail = true;
    await setup.renderOnce();
    const obscured = setup.captureCharFrame();
    expect(obscured.split('\n')[labelRow]).not.toContain('002');
    expect(obscured).toContain('002');
    hiddenAgents.add('a');
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain('002');
    expect(setup.captureCharFrame()).toContain('001');
    effects.seek(end);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain('001');
    detail = false;
    hiddenAgents.clear();
    effects.seek(35);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toEqual(frame);
  } finally {
    await setup.dispose();
    workspace.dispose();
  }
});

test('overlapping agent requests retain their actual commit order and allow seeking in both directions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-history-'));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: root } });
  const workspace = TerminalWorkspace.empty();
  const sessions = await LocalSessions.open(paths);
  const saved = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let stop: (() => Promise<void>) | undefined;

  try {
    await sessions.attach(workspace);
    const file = await sessions.create('Concurrent replay');
    const canvasId = sessions.forFile(file)!.id;
    const events: ReplayActivity[] = [];
    observeReplay(sessions, events);
    const saveFile = workspace.saveFile.bind(workspace);
    let firstSave = true;
    workspace.saveFile = async (...args) => {
      const hold = firstSave;
      firstSave = false;
      const result = await saveFile(...args);
      if (hold) {
        saved.resolve();
        await resume.promise;
      }
      return result;
    };
    stop = await startLocalEndpoint(paths, workspace, sessions);

    const slow = callRunningSession(paths, { file: file.path }, 'canvas_write', {
      at: [1, 1], content: 'A', format: 'raw',
    }, { id: 'agent-a', name: 'Agent A' }, {
      argv: ['chardesk', 'canvas', 'write', '--agent', 'agent-a', '--agent-name=Agent A', '--json'],
    });
    await Promise.race([
      saved.promise,
      slow.then((reply) => { throw new Error(`Agent A finished early: ${JSON.stringify(reply)}`); }),
    ]);
    const fast = await callRunningSession(paths, { file: file.path }, 'canvas_write', {
      at: [120, 2], content: 'B', format: 'raw',
    }, { id: 'agent-b', name: 'Agent B' });
    resume.resolve();
    const late = await slow;
    expect(fast).toMatchObject({ found: true, result: { persistence: 'saved' } });
    expect(late).toMatchObject({ found: true, result: { persistence: 'saved' } });
    if (!fast.found || !late.found) throw new Error('The replay endpoint was unavailable.');

    const calls = sessions.agents.list(canvasId);
    const a = calls.find((entry) => entry.agentId === 'agent-a')!;
    const b = calls.find((entry) => entry.agentId === 'agent-b')!;
    expect(a.startedAt).toBeLessThanOrEqual(b.startedAt);
    expect(b.startedAt).toBeLessThan(a.updatedAt);
    expect(b.updatedAt).toBeLessThanOrEqual(a.updatedAt);

    const history = sessions.content.history;
    const entries = history.list(canvasId, { limit: 10 }).entries;
    expect(entries.map((entry) => entry.agent?.id)).toEqual(['agent-b', 'agent-a', undefined]);
    const [last, first, baseline] = entries;
    expect(history.versionForActivity(canvasId, a.id)).toBe(first!.version);
    expect(history.versionForActivity(canvasId, b.id)).toBe(last!.version);
    expect(last!.version).toBe(fast.result.version);
    expect(first!.version).toBe(late.result.version);
    const chars = (version: string) => {
      const grid = new Map(history.snapshot(canvasId, version)!.pages[0]!.grid);
      return [grid.get('1,1')?.char, grid.get('120,2')?.char];
    };
    expect(chars(baseline!.version)).toEqual([undefined, undefined]);
    expect(chars(first!.version)).toEqual(['A', undefined]);
    expect(chars(last!.version)).toEqual(['A', 'B']);
    expect(chars(first!.version)).toEqual(['A', undefined]);
    const archive = captureReplay(sessions, canvasId, 'Concurrent replay', events);
    const archiveDir = join(root, 'replay');
    await mkdir(archiveDir);
    const archiveText = serializeRecording(archive);
    expect(archiveText).not.toMatch(/agentName|Agent [AB]|agent-[ab]/);
    await writeFile(join(archiveDir, 'recording.json'), archiveText);
    const logs = join(root, 'a-log-only', 'evidence');
    await mkdir(logs, { recursive: true });
    await writeFile(join(logs, 'tool-calls.jsonl'), '');
    expect(await discoverRecordings([join(root, 'recordings')])).toEqual([]);
    expect(await discoverRecordings([root], { includeLegacy: true })).toMatchObject([
      { directory: root }, { directory: join(root, 'a-log-only') },
    ]);
    expect(await discoverRecordings([root], { includeLegacy: true, requireCanvas: true })).toMatchObject([
      { directory: root },
    ]);
    const restored = await readRecording(root);
    expect(restored.calls.map(({ agentId }) => agentId)).toEqual(['a', 'b']);
    expect(restored.calls.map(({ activityId, bounds }) => [activityId, bounds?.x])).toEqual([
      [a.id, 1], [b.id, 120],
    ]);
    expect(restored.versions.map(({ version }) => version)).toEqual([
      baseline!.version, first!.version, last!.version,
    ]);
    for (const index of [2, 0, 1, 2, 1]) {
      expect(replaySnapshot(restored.versions, index)).toEqual(
        history.snapshot(canvasId, restored.versions[index]!.version)
      );
    }
    expect(versionAt(restored.versions, restored.versions[2]!.timestamp)).toBe(2);

    const legacyArchive = JSON.parse(archiveText);
    legacyArchive.evidence = 'reconstructed';
    legacyArchive.versions[2].timestamp += 12000;
    await writeFile(join(archiveDir, 'recording.json'), JSON.stringify(legacyArchive));
    const replay = await readRecording(root);
    const action = replay.activities!.find(({ event }) => event.agent.id === 'b')!;
    expect(versionAt(legacyArchive.versions, action.timestamp)).toBeLessThan(2);
    expect(versionAt(replay.versions, action.timestamp)).toBe(2);

    const setup = await createTestRenderer({ width: 65, height: 15, clock: new ManualClock() });
    const preview = TerminalWorkspace.empty();
    const model = preview.model;
    const surface = new CanvasSurface(setup.renderer, model, 'Concurrent replay', 'linux');
    setup.renderer.root.add(surface);
    const effects = createReplayEffects(surface);
    effects.setEvents(replay.activities!, replay.calls.map(({ agentId }) => agentId));
    const write = replay.calls.find((call) => call.activityId === action.activityId)!;
    expect(effects.actionEnd(write)).toBe(action.timestamp + 1500);
    expect(effects.actionEnd(write, action.timestamp + 600)).toBe(action.timestamp + 600);
    expect(effects.actionEnd({ ...write, endedAt: action.timestamp + 2000 })).toBe(action.timestamp + 2000);
    expect(effects.actionEnd({ ...write, activityId: undefined })).toBe(write.endedAt);
    expect(effects.animationWindows(write.activityId)).toEqual([{ activity: action, end: action.timestamp + 1500 }]);
    expect(effects.animationWindows(undefined)).toEqual([]);
    surface.replay = { frame: effects.frame, toggleTimeline: () => {}, timelineOpen: () => false, ownsInput: () => false };
    const copied: string[] = [];
    const detach = attachControls(surface, () => {}, {
      read: async () => ({ plainText: 'paste' }),
      write: async (payload) => {
        copied.push(payload.plain);
        return { status: 'written' };
      },
    });
    const projection = new CanvasHistoryProjection(replay.versions);
    const hold = (index: number, x?: number) => {
      surface.setInspectionFrame(projection.seek(index));
      if (x !== undefined) model.viewport = { ...model.viewport, x, y: 0 };
    };
    try {
      hold(2, 114);
      effects.seek(action.timestamp);
      await setup.renderOnce();
      expect(effects.frame(model.viewport, model.plane).cursors.some((cursor) => cursor.bounds.x === 120)).toBe(true);
      expect(effects.frame(model.viewport, model.plane, new Set(['b'])).cursors.some(
        (cursor) => cursor.bounds.x === 120
      )).toBe(false);
      expect(model.plane.get({ x: 120, y: 2 })?.char).toBe('B');
      expect(surface.headerControls.map(({ label }) => label)).toEqual(
        expect.arrayContaining(['[Select]', '[Hand]'])
      );
      expect(surface.headerControls.map(({ id }) => id)).toContain('timeline');
      expect(surface.toolPanelsVisible).toBe(false);
      expect(model.editor.commands.canExecute('terminal.inspector', undefined)).toBe(false);
      expect(model.editor.commands.canExecute('terminal.shape', undefined)).toBe(false);
      const firstFrame = setup.captureCharFrame();
      expect(firstFrame).toContain('002');
      hold(versionAt(replay.versions, action.timestamp - 1));
      effects.seek(action.timestamp - 1);
      await setup.renderOnce();
      expect(model.plane.get({ x: 120, y: 2 })).toBeUndefined();
      hold(versionAt(replay.versions, action.timestamp));
      effects.seek(action.timestamp);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toEqual(firstFrame);
      effects.seek(action.timestamp + 2000);
      await setup.renderOnce();
      const revealedFrame = setup.captureCharFrame();
      const { x: left, y: top } = surface.canvasBounds;
      const paintedRow = () => setup.captureCharFrame().split('\n')[top + 2]!;
      expect(revealedFrame).not.toContain('002');
      expect(paintedRow()).toContain('B');
      expect(firstFrame).not.toBe(revealedFrame);
      effects.seek(action.timestamp);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toEqual(firstFrame);
      await setup.mockMouse.pressDown(left + 18, top + 3);
      await setup.mockMouse.emitMouseEvent('drag', left + 16, top + 3);
      expect(model.viewport.x).toBe(116);
      hold(1);
      expect(model.plane.get({ x: 120, y: 2 })).toBeUndefined();
      expect(model.gestureState.type).toBe('panning');
      await setup.mockMouse.emitMouseEvent('drag', left + 14, top + 3);
      expect(model.viewport.x).toBe(118);
      hold(2);
      await setup.mockMouse.emitMouseEvent('drag', left + 12, top + 3);
      await setup.mockMouse.release(left + 12, top + 3);
      expect(model.viewport.x).toBe(120);
      expect(model.gestureState.type).toBe('idle');
      effects.seek(action.timestamp + 2000);
      await setup.renderOnce();
      expect(paintedRow()[left]).toBe('B');
      hold(1);
      expect(model.plane.get({ x: 120, y: 2 })).toBeUndefined();
      await setup.renderOnce();
      expect(paintedRow()[left]).not.toBe('B');
      hold(2);
      await setup.renderOnce();
      expect(paintedRow()[left]).toBe('B');
      const select = surface.headerControls.find(({ id }) => id === 'edit')!;
      await setup.mockMouse.click(select.x + 1, select.y);
      await setup.mockMouse.drag(left, top + 2, left + 2, top + 3);
      expect(model.selection).toEqual({ anchor: { x: 120, y: 2 }, focus: { x: 122, y: 3 } });
      setup.mockInput.pressKey('c', { ctrl: true });
      expect(copied[0]).toContain('B');
      await setup.mockMouse.drag(left + 1, top + 2, left + 3, top + 3);
      expect(model.selection).toEqual({ anchor: { x: 121, y: 2 }, focus: { x: 123, y: 3 } });
      await setup.mockMouse.click(left, top + 2);
      setup.mockInput.pressArrow('right', { shift: true });
      expect(model.selection).toEqual({ anchor: { x: 120, y: 2 }, focus: { x: 121, y: 2 } });
      const frame = model.documents.getDocumentDraft();
      setup.mockInput.pressKey('x');
      setup.mockInput.pressKey('x', { ctrl: true });
      setup.mockInput.pressKey('v', { ctrl: true });
      setup.mockInput.pressKey('b', { ctrl: true });
      setup.mockInput.pressArrow('right', { ctrl: true });
      setup.mockInput.pressKey('DELETE');
      setup.mockInput.pressBackspace();
      setup.mockInput.pressEnter();
      await setup.mockInput.pasteBracketedText('bracketed paste');
      expect(model.documents.getDocumentDraft()).toEqual(frame);
      expect(model.dirty).toBe(false);
      expect(model.inserting).toBe(false);
      expect(copied).toHaveLength(1);
      expect(surface.contextMenu?.items.map(({ id }) => id)).toEqual([
        'copy', 'copy-markdown', 'copy-ansi', 'snapshot-png',
      ]);
      expect(history.snapshot(canvasId, last!.version)).toEqual(replaySnapshot(restored.versions, 2));
    } finally {
      detach();
      await setup.dispose();
      projection.dispose();
      preview.dispose();
    }
  } finally {
    resume.resolve();
    await stop?.();
    await sessions.dispose();
    workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
