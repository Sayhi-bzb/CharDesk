import { replayPreviewChunks } from './replay-details-native.ts';
import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { RGBA, rgbToHex, ScrollBoxRenderable, StyledText, TextRenderable } from '@opentui/core';
import { CellPlaneIndex, gridEntriesToCellPlaneOperation } from '@chardesk/cell-plane';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { CanvasHistoryProjection, replaySnapshot } from '../../packages/local-runtime/src/canvasHistory.ts';
import { callRunningSession, startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { TerminalAppearanceRuntime } from '../../packages/terminal/src/appearance.ts';
import { TerminalSettingsStore } from '../../packages/terminal/src/settings.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { writeActivityDuration } from '../../packages/terminal/src/activityTiming.ts';
import { parseCanvasDocument } from '../../packages/editor-core/src/documentText.ts';
import { parseTrace, readReplayInitial } from './replay-trace.ts';
import {
  createReplayEffects, DEFAULT_TIMELINE_ZOOM, playheadColor,
  TIMELINE_MIN_TICK_MS, timelineZoomSpan,
} from './replay-effects.ts';
import { createReplaySampler } from './replay-sampler.ts';
import { ReplayTrackScroll } from './replay-scroll.ts';
import { ReplayScrollText } from './replay-scroll-text.ts';
import { paintReplayActivity, ReplayTimelineIndex, ReplayTimelineState, replayActivityCounts, replayActivityEntries, replayActivityLayout,
  replayTimelineProjection, replayUsesActivityView, sameReplayActivityEntry } from './replay-activity-view.ts';
import { replayDetailBounds, replayDetailRows, replayDetailTarget, replayHistoricalReadText, replayActionDiff, wrapReplayActionDetails } from './replay-details.ts';
import { liveCellStart, paintReplayLane, replayActionAt, replayActionLabel, replayActionName, replayActionPhase, replayActionsAtColumn, replayCallInterval, replayLiveActionColumns, replayTrackLabel,
  replayLiveCellDuration, replayRuler, replayTimelineKinds, replayTimelineLeft, resolveReplayAction, type ReplayTrackAction } from './replay-timeline.ts';
import { manageInterruptedReplay, openLiveRecording, startLiveRecording } from './replay-live.ts';
import { captureReplay, createRecordingDiscovery, createRecordingSearch, decodeReplayActivity, discoverRecordings, encodeReplayActivity, observeReplay, readRecording, removeEmptyReplayDirectory, removeReplayRecording, REPLAY_DEMO_MARKER, REPLAY_EVENTS, REPLAY_LIVE, REPLAY_STALE_MS, serializeRecording, setReplayArchived, versionAt, type ReplayActivity, type ReplayCall } from './replay-recording.ts';
import { lockReplayWriter } from './replay-lock.ts';

test.skipIf(process.platform === 'win32')('stopped recorders keep their writer lock and killed recorders can be kept or deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-interrupt-'));
  const library = join(root, 'recordings');
  const discover = createRecordingDiscovery([library], false);
  try {
    for (const action of ['finish', 'delete'] as const) {
      const directory = join(library, action);
      const log = join(directory, REPLAY_EVENTS);
      const child = Bun.spawn([
        process.execPath, '--tsconfig-override', 'packages/cli/tsconfig.json',
        'scripts/quality/replay-record.ts', '--out', directory, '--seconds', '60',
      ], { env: { ...process.env, TMPDIR: root }, stdout: 'pipe', stderr: 'inherit' });
      const output = child.stdout.getReader();
      const decoder = new TextDecoder();
      const ageLog = () => {
        const at = new Date(Date.now() - REPLAY_STALE_MS - 100);
        return utimes(log, at, at);
      };
      try {
        let line = '';
        while (!line.includes('Canvas file: ') || line.split('\n').length < 3) {
          const chunk = await output.read();
          if (chunk.done) throw new Error(`Recorder exited before opening: ${line}`);
          line += decoder.decode(chunk.value, { stream: true });
        }
        const home = JSON.parse(line.match(/^CHARDESK_HOME=(.+)$/m)![1]!);
        const file = line.match(/^Canvas file: (.+)$/m)![1]!;
        const paths = resolveAppPaths({ environment: { CHARDESK_HOME: home } });
        const result = await callRunningSession(paths, { file }, 'canvas_write',
          { at: [1, 1], content: '你好', format: 'text' }, { id: 'agent', name: 'Agent' });
        expect(result).toMatchObject({ found: true, result: { persistence: 'saved' } });
        let captured = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          const events = (await readFile(log, 'utf8')).split('\n').slice(0, -1);
          if (events.some((entry) => JSON.parse(entry).activities.length)) {
            captured = true;
            break;
          }
          await Bun.sleep(25);
        }
        expect(captured).toBe(true);
        child.kill('SIGSTOP');
        await Bun.sleep(120);
        await ageLog();
        const interrupted = (await discover()).find((entry) => entry.directory === directory)!;
        expect(interrupted.live).toBe('interrupted');
        await expect(manageInterruptedReplay(interrupted, action)).rejects.toThrow('recorder is still running');
        child.kill('SIGCONT');
        for (let attempt = 0; attempt < 60; attempt++) {
          if ((await discover()).find((entry) => entry.directory === directory)?.live === 'live') break;
          await Bun.sleep(25);
        }
        expect((await discover()).find((entry) => entry.directory === directory)?.live).toBe('live');
        child.kill('SIGKILL');
        await child.exited;
        const source = await readFile(log, 'utf8');
        const complete = source.slice(0, source.lastIndexOf('\n') + 1);
        const last = JSON.parse(complete.split('\n').at(-2)!);
        const pending = {
          id: '2', agentId: 'a', tool: 'canvas_read', startedAt: last.at,
          endedAt: last.at, status: 'working',
        };
        await writeFile(log, complete + JSON.stringify({
          seq: last.seq + 1, at: last.at + 10, calls: [pending], versions: [], activities: [],
        }) + '\n{"seq":');
        await ageLog();
        await manageInterruptedReplay(interrupted, action);
        expect(await Bun.file(join(directory, REPLAY_LIVE)).exists()).toBe(false);
        expect(await Bun.file(log).exists()).toBe(false);
        const after = (await discover()).find((entry) => entry.directory === directory);
        if (action === 'delete') {
          expect(after).toBeUndefined();
          await expect(lstat(directory)).rejects.toHaveProperty('code', 'ENOENT');
        } else {
          expect(after).toMatchObject({ directory, archived: false });
          expect(after!.live).toBeUndefined();
          const recovered = await readRecording(directory);
          expect(recovered.calls).toMatchObject([
            { status: 'completed' }, { status: 'interrupted', endedAt: last.at + 10 },
          ]);
          expect(recovered.recordedThrough).toBe(last.at + 10);
          expect(recovered.activities).toHaveLength(1);
          expect(recovered.versions).toHaveLength(2);
          const canvas = replaySnapshot(recovered.versions, 1);
          expect(new Map(canvas!.pages[0]!.grid).get('1,1')?.char).toBe('你');
          await removeReplayRecording(after!);
          expect(await discover()).toEqual([]);
          await expect(lstat(directory)).rejects.toHaveProperty('code', 'ENOENT');
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await child.exited;
        await output.cancel();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 12000);

test('Replay folds inputs per call and formats expanded JSON or raw text', () => {
  const call = { id: 'call', agentId: 'agent', tool: 'canvas_write', startedAt: 0, endedAt: 10 };
  const actions = [
    replayCallInterval({ ...call, details: { input: '{"at":[2,3],"text":"你好"}', output: 'ok' } }),
    replayCallInterval({ ...call, id: 'raw', details: { input: '{incomplete' } }),
  ];
  const details = (expandedInputs?: ReadonlySet<string>) => replayDetailRows(actions, {
    start: 0, time: 0, width: 40, empty: '', expandedInputs,
  });
  const text = (expandedInputs?: ReadonlySet<string>) => details(expandedInputs).map(row => row.text).join('\n');
  expect(details().filter(row => row.inputToggle)).toEqual([
    { text: '[Input ▸]', inputToggle: 'call' }, { text: '[Input ▸]', inputToggle: 'raw' },
  ]);
  expect(text()).toContain('[Input ▸]\n\nOutput\nok');
  expect(text()).not.toContain('你好');
  expect(text(new Set(['call']))).toContain('[Input ▾]\n{\n  "at": [\n    2,\n    3\n  ],\n  "text": "你好"\n}\n\nOutput\nok');
  expect(text(new Set(['call']))).not.toContain('{incomplete');
  expect(text(new Set(['raw']))).toContain('[Input ▾]\n{incomplete');
  expect(wrapReplayActionDetails('  "text": "abcdefghijkl"', 14))
    .toEqual(['  "text":', '  "abcdefghijk', '  l"']);
});

test('Action pairs tool and animation timing and exposes the recorded version as a jump target', () => {
  const bounds = { x: 64, y: 6, width: 12, height: 1 };
  const callData = { id: '8', activityId: 8, agentId: 'a', tool: 'canvas_read', status: 'completed',
    bounds, startedAt: 22519, endedAt: 22536 };
  const call = replayCallInterval(callData);
  const activity: ReplayActivity = { timestamp: 22524, activityId: 8, event: {
    kind: 'read', agent: { id: 'a' }, canvasId: 'c', documentId: 'd', pageId: 'p', version: 'long-canvas-id:34', bounds,
  } };
  const animation = { kind: 'animation', start: 22524, end: 24324,
    animation: { activity, start: 22524, end: 24324, effect: 'character' } } as const;
  const options = { start: 0, time: 23000, width: 48, empty: '', hasVersion: () => true };
  const rows = replayDetailRows([call, animation], options);
  expect(rows.map(({ text }) => text)).toEqual([
    'read · [64,6,12,1] [Canvas version]', 'Tool        22519–22536 ms · canvas_read',
    'Animation   22524–24324 ms',
  ]);
  expect(rows[0]).toMatchObject({ active: true, status: 'completed', tool: 'read' });
  expect(replayDetailTarget(rows[0]!, 18)).toEqual({ action: call, version: undefined });
  expect(replayDetailTarget(rows[0]!, 19)).toMatchObject({ action: animation, version: 'long-canvas-id:34' });
  expect(replayDetailTarget(rows[0]!, 35)).toEqual({ action: call, version: undefined });
  const write = replayCallInterval({ ...callData, tool: 'canvas_write' });
  const writeHeader = replayDetailRows([write], { ...options, width: 21, versionForCall: () => 'write-version' })[0]!;
  expect(writeHeader.text).toBe('write · [64,6,12,1] [Canvas version]');
  expect(replayDetailTarget(writeHeader, 20)).toMatchObject({ action: write, version: 'write-version' });
  expect(replayDetailRows([animation], { ...options, related: [call, animation], time: 24400 })[0])
    .toMatchObject({ active: false, status: 'completed' });
  const failed = replayCallInterval({ ...callData, status: 'failed' });
  expect(replayDetailRows([failed], options)[0])
    .toMatchObject({ text: 'read · [64,6,12,1]', tool: 'read', status: 'failed' });
});

test('Timeline and Action use stable names for linked and legacy animation events', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const region = gridEntriesToCellPlaneOperation('region', [['0,0', { char: 'A', color: '#eeeeee' }]])!;
  const target = { agent: { id: 'agent' }, canvasId: 'c', documentId: 'd', pageId: 'p', version: 'v', bounds };
  const mutation = { ...target, before: region, after: region, writtenCells: 1 };
  const cases: [ReplayActivity['event'], string, string, string?, object?][] = [
    [{ ...target, kind: 'read', historical: true }, 'canvas_read', 'read'],
    [{ ...target, kind: 'search' }, 'canvas_search', 'search'],
    [{ ...mutation, kind: 'render' }, 'canvas_write', 'write'],
    [{ ...mutation, kind: 'fill' }, 'canvas_fill', 'style'],
    [{ ...mutation, kind: 'erase' }, 'canvas_erase', 'erase'],
    [{ ...target, kind: 'code-preview', regions: [bounds] }, 'canvas_code', 'code', 'Preview'],
    [{ ...mutation, kind: 'code' }, 'canvas_code', 'code', 'Apply'],
    [{ ...target, kind: 'history', operation: 'show' }, 'canvas_history', 'history', 'Show version'],
    [{ ...target, kind: 'history', operation: 'preview-revert' }, 'canvas_history', 'history', 'Revert preview'],
    [{ ...mutation, kind: 'restore' }, 'canvas_history', 'restore', 'Undo', { action: 'undo' }],
    [{ ...mutation, kind: 'restore', previewKey: 'p' }, 'canvas_history', 'restore', 'Revert'],
  ];
  const options = { start: 0, time: 10, width: 60, empty: '' };
  for (const [event, tool, name, phase, input] of cases) {
    const activity: ReplayActivity = { timestamp: 10, activityId: 1, event };
    const animation = { kind: 'animation', start: 10, end: 610,
      animation: { activity, start: 10, end: 610, effect: 'highlight' } } as const;
    const call = replayCallInterval({ id: '1', activityId: 1, agentId: 'agent', tool, startedAt: 0, endedAt: 10,
      details: input && { input } }, undefined, event);
    for (const action of [call, animation]) {
      expect(replayActionName(action)).toBe(name);
      expect(replayTrackLabel({ action, left: 0, right: 8 }, false).label).toBe(name);
    }
    const detail = replayDetailRows([call], { ...options, related: [call, animation] });
    expect(detail[0]?.text).toBe(`${name} · [0,0,1,1]`);
    expect(detail.map(({ text }) => text)).toContain(`Tool        0–10 ms · ${tool}`);
    expect(detail.map(({ text }) => text)).toContain(`Animation   10–610 ms${phase ? ` · ${phase}` : ''}`);
  }
  const callOnly = (tool: string, input?: string) => replayCallInterval(
    { id: '1', agentId: 'agent', tool, startedAt: 0, endedAt: 10, details: { input } });
  expect(replayActionName(callOnly('canvas_render'))).toBe('write');
  expect(replayActionName(callOnly('canvas_fill'))).toBe('style');
  expect(replayActionName(callOnly('canvas_undo'))).toBe('restore');
  expect(replayActionName(callOnly('canvas_history', '{"action":"revert","mode":"apply"}'))).toBe('restore');
  expect(replayActionName(callOnly('canvas_history', '{"action":"revert"}'))).toBe('history');
  expect(replayActionPhase(callOnly('canvas_history', '{"action":"revert","mode":"apply"}'))).toBe('Revert');
  expect(replayActionPhase(callOnly('canvas_code', '{}'))).toBe('Preview');
  expect(replayActionPhase(callOnly('canvas_history', '{invalid'))).toBeUndefined();
});

test('write duration advances by 600 ms for each group of glyphs or rows', () => {
  expect([1, 8, 9, 16, 17, 121].map(units => writeActivityDuration('character', units)))
    .toEqual([600, 600, 1200, 1200, 1800, 9000]);
  expect([1, 2, 3, 4, 5, 21].map(units => writeActivityDuration('line', units)))
    .toEqual([600, 600, 1200, 1200, 1800, 6000]);
});

test('Action uses the space above Timeline and Minimap and preserves two body rows', () => {
  const canvas = { x: 0, y: 1, width: 100, height: 26 };
  expect(replayDetailBounds({ canvas, minimap: null })).toEqual({ x: 51, y: 2, width: 48, height: 18 });
  const minimap = { x: 70, y: 14, width: 28, height: 10 };
  expect(replayDetailBounds({ canvas, minimap })).toMatchObject({ y: 2, height: 12 });
  expect(replayDetailBounds({ canvas, minimap: { ...minimap, x: 20 } })).toMatchObject({ height: 18 });
  expect(replayDetailBounds({ canvas: { ...canvas, height: 5 }, minimap: null })).toMatchObject({ y: 1, height: 5 });
  expect(replayDetailBounds({ canvas: { ...canvas, height: 4 }, minimap: null })).toBeUndefined();
});

test('legacy imports preserve action bounds and leave existing archives intact on conflict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-import-'));
  const source = join(root, 'legacy', 'run-a');
  const other = join(root, 'other', 'run-a');
  const library = join(root, 'recordings');
  const path = join(library, 'run-a', 'recording.json');
  const invoke = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, '--tsconfig-override', 'packages/cli/tsconfig.json',
      'scripts/quality/replay-import.ts', '--out', library, ...args], {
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
    const historical = { timestamp, event: {
      kind: 'read', historical: true, canvasId: 'canvas', documentId: initial.id,
      pageId: initial.activePageId, version: 'first', agent: { id: 'reader' }, bounds,
    } } satisfies ReplayActivity;
    const animation = { activity: historical, effect: 'highlight' as const, start: timestamp, end: timestamp + 600 };
    const action = { kind: 'animation' as const, animation, start: animation.start, end: animation.end };
    expect(resolveReplayAction(versions.map((version, sequence) => ({ ...version, sequence, actor: { action: 'edit' } })), action).version)
      .toBeUndefined();
    const historicalRead = {
      read: (activity: ReplayActivity) => replayHistoricalReadText(versions, activity),
      label: 'Historical content', unavailable: 'Historical version unavailable', empty: 'Empty range',
    };
    const detail = replayDetailRows([action], { historicalRead, start: 0, time: timestamp, width: 40, empty: '' });
    expect(detail.map(({ text }) => text)).toContain('界🦀');
    expect(replayHistoricalReadText(versions.slice(1), historical)).toBeUndefined();
    const history = { ...historical, event: {
      ...historical.event, kind: 'history', operation: 'show', version: 'second',
    } } satisfies ReplayActivity;
    expect(replayActionDiff(versions, history)).toMatchObject({
      before: { cells: [{ char: '界', color: '#ff0000' }, { char: '🦀', color: '#ff0000' }] },
      after: { cells: [{ char: 'X' }] },
    });
    expect(replayActionDiff(versions, { ...history, event: { ...history.event, operation: 'preview-revert' } }))
      .toMatchObject({ before: { cells: [{ char: 'X' }] }, after: { cells: [{ char: '界' }, { char: '🦀' }] } });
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
      model.setTool('select');
      const pointer = (phase: 'down' | 'move' | 'up', x: number, y: number) =>
        model.pointer({ phase, cell: { x, y }, screen: { x, y }, allowRangeMove: false });
      pointer('down', 2, 3);
      pointer('move', 4, 4);
      model.setInspectionFrame(other.seek(1), true);
      expect(model.plane.get({ x: 2, y: 3 })?.char).toBe('X');
      expect(model.gestureState.type).toBe('selecting');
      pointer('move', 6, 5);
      pointer('up', 6, 5);
      expect(model.selection).toEqual({ anchor: { x: 2, y: 3 }, focus: { x: 6, y: 5 } });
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

test('timeline zoom starts between the full recording and the minimum review window', () => {
  expect(TIMELINE_MIN_TICK_MS).toBe(100);
  expect(timelineZoomSpan(6100, 0)).toBe(6100);
  expect(timelineZoomSpan(6100, DEFAULT_TIMELINE_ZOOM)).toBe(2706);
  expect(timelineZoomSpan(6100, 1)).toBe(1200);
  expect(timelineZoomSpan(400, DEFAULT_TIMELINE_ZOOM)).toBe(400);
});

test('Live ranges advance at the same one-to-two cells per second at different widths', () => {
  expect(replayLiveCellDuration(0)).toBe(1000);
  expect(replayLiveCellDuration(1)).toBe(500);
  const cellMs = replayLiveCellDuration(DEFAULT_TIMELINE_ZOOM);
  expect(cellMs).toBe(750);
  const origin = 100_000;
  const ranges = (elapsed: number, width = 101) => replayLiveActionColumns([
    { start: origin + 750, end: origin + 2250 },
    { start: origin + 7500, end: origin + elapsed },
  ], { origin, width, cellMs, time: origin + elapsed }).map(({ left, right }) => [left, right]);
  expect(ranges(7500)).toEqual([[91, 93], [100, 100]]);
  expect(ranges(8249)).toEqual(ranges(7500));
  expect(ranges(8250)).toEqual([[90, 92], [99, 100]]);
  expect(ranges(9000)).toEqual([[89, 91], [98, 100]]);
  expect(ranges(80_000)).toEqual([[4, 100]]);
  expect(ranges(7500, 151)).toEqual([[141, 143], [150, 150]]);
  expect(ranges(8250, 151)).toEqual([[140, 142], [149, 150]]);
});

test('Pausing Live keeps the ruler, playhead and action placements on the same time grid', () => {
  const start = 100_000;
  const time = start + 82_501;
  const cellMs = 750;
  const width = 82;
  const span = (width - 2) * cellMs;
  const left = liveCellStart(time, start, cellMs) - span;
  const ranges = [{ start: start + 30_000, end: start + 40_000 }, { start: start + 82_495, end: time }];
  expect(replayTimelineLeft(left, { start, end: time, span, cellMs })).toBe(left);
  const window = { origin: start, width: width - 1, cellMs };
  const following = replayLiveActionColumns(ranges, { ...window, time });
  expect(replayLiveActionColumns(ranges, { ...window, time: left + span, through: time })).toEqual(following);
  const liveRuler = replayRuler(start, left, span, width, time, true, cellMs);
  const pausedRuler = replayRuler(start, left, span, width, time, false, cellMs);
  expect(liveRuler.head).toBe(width - 1);
  expect(pausedRuler.head).toBe(liveRuler.head);
  expect(pausedRuler.marks).toContain('s');
});

test('short Live recordings align 0 ms to the gutter when reopened or paused', () => {
  const start = 100_000;
  const end = start + 22_583;
  const time = start + 10_500;
  const width = 90;
  const cellMs = 750;
  const span = (width - 2) * cellMs;
  const window = { start, end, span, cellMs };
  const following = replayTimelineLeft(start, { ...window, following: true });
  expect(following).toBeLessThan(start);
  expect(replayRuler(start, following, span, width, end, true, cellMs).head).toBe(width - 1);
  for (const request of [start, following, time - span, end]) {
    const left = replayTimelineLeft(request, window);
    expect(left).toBe(start);
    const ruler = replayRuler(start, left, span, width, time, false, cellMs);
    expect(ruler.marks.startsWith('┃0ms')).toBe(true);
    expect(ruler.head).toBe(14);
  }
  expect(replayTimelineLeft(start + 4500, { ...window, span: 7500 })).toBe(start + 4500);
});

test('Activity counts distinct Agents and drills into the same projected actions as Tracks', () => {
  expect(replayUsesActivityView(16)).toBe(false);
  expect(replayUsesActivityView(17)).toBe(true);
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const call = (id: number, agentId: string, startedAt: number, endedAt: number) => replayCallInterval({
    id: String(id), activityId: id, agentId, tool: 'canvas_read', startedAt, endedAt,
  });
  const first = call(1, 'a', 0, 200);
  const second = call(2, 'a', 100, 300);
  const other = call(3, 'b', 200, 300);
  const activity: ReplayActivity = { timestamp: 150, activityId: 1, event: { kind: 'read', bounds,
    canvasId: 'canvas', documentId: 'document', pageId: 'page', agent: { id: 'a' }, version: 'first' } };
  const animation = { kind: 'animation', start: 150, end: 250,
    animation: { activity, start: 150, end: 250, effect: 'highlight' } } as const;
  const index = new ReplayTimelineIndex([other, second, first, animation]);
  expect(index.between(251, 400)).toEqual([second, other]);
  const window = { width: 6, left: 0, span: 500 };
  const settings = new TerminalSettingsStore();
  const defaults = replayTimelineKinds(settings.replayToolCalls, settings.replayTimelineAnimations);
  expect(defaults).toEqual(['animation']);
  expect(replayActivityCounts(replayTimelineProjection(index, window, defaults).byAgent, window.width, new Set()))
    .toEqual([0, 0, 1, 1, 0, 0]);
  const serial = [
    { ...animation, start: 110, end: 120 },
    { ...animation, start: 121, end: 130 },
    { ...animation, start: 131, end: 140, animation: {
      ...animation.animation, activity: { ...activity, event: { ...activity.event, agent: { id: 'b' } } },
    } },
  ];
  expect(replayActivityCounts(replayTimelineProjection(new ReplayTimelineIndex(serial), window, defaults).byAgent,
    window.width, new Set())).toEqual([0, 2, 0, 0, 0, 0]);
  const { byAgent, projected } = replayTimelineProjection(index, window, ['call', 'animation']);
  expect(replayActivityCounts(byAgent, window.width, new Set())).toEqual([1, 1, 2, 2, 0, 0]);
  expect(replayActivityCounts(byAgent, window.width, new Set(['b']))).toEqual([1, 1, 1, 1, 0, 0]);
  const atColumn = replayActionsAtColumn(projected, 2);
  expect(atColumn).toEqual([...replayActionsAtColumn(byAgent.get('a')!, 2), other]);
  expect(replayActivityEntries(atColumn)).toEqual([second, animation, other]);
  expect(sameReplayActivityEntry(first, animation)).toBe(true);
  expect(sameReplayActivityEntry(second, animation)).toBe(false);
  const live = { ...window, left: 0, span: 400, live: { origin: 0, time: 400, cellMs: 100, through: 400 } };
  expect(replayActivityCounts(replayTimelineProjection(index, live, ['call']).byAgent, live.width, new Set()))
    .toEqual([1, 1, 2, 2, 0, 0]);
  expect(replayActivityLayout(100, 6, true)).toEqual({ chartWidth: 66, listWidth: 33 });
  expect(replayActivityLayout(64, 6, true)).toEqual({ chartWidth: 64, listWidth: 0 });
});

test('incremental Timeline lookup matches a full index and settles a long-running call', () => {
  const state = new ReplayTimelineState();
  const working: ReplayCall = {
    id: '1', activityId: 1, agentId: 'a', tool: 'canvas_fill', startedAt: 0, endedAt: 0, status: 'working',
  };
  state.append([working], [], [], []);
  const completed: ReplayCall[] = [];
  for (let index = 0; index < 127; index++) {
    const start = 30 + index * 5;
    const batch: ReplayCall[] = Array.from({ length: index % 4 + 1 }, (_, item) => ({
      id: `${index}:${item}`, agentId: 'b', tool: 'canvas_read',
      startedAt: start - item * 12, endedAt: start + item, status: 'completed',
    }));
    completed.push(...batch);
    state.append(batch, [], [], []);
  }
  expect(state.index.between(660, 670, 680).at(-1)).toMatchObject({ call: working, end: 680 });
  Object.assign(working, { endedAt: 700, status: 'completed' });
  const event: ReplayActivity = { timestamp: 699, activityId: 1, event: {
    kind: 'read', bounds: { x: 3, y: 4, width: 5, height: 6 }, canvasId: 'canvas', documentId: 'doc',
    pageId: 'page', agent: { id: 'a' }, version: 'v',
  } };
  state.append([working], [], [], []);
  state.append([], [event], [{ activity: event, effect: 'highlight', start: 699, end: 1299 }], []);
  expect(state.index.pending.size).toBe(0);
  expect(state.callsByActivity.get(1)).toMatchObject({ call: working, event: event.event, end: 700 });
  expect(state.animationsByActivity.get(1)).toHaveLength(1);
  const full = new ReplayTimelineIndex([...completed.map(call => replayCallInterval(call)),
    replayCallInterval(working, undefined, event.event), ...state.animationsByActivity.get(1)!]);
  for (let start = 5; start < 1000; start += 11) {
    expect(state.index.between(start, start + 76).map(action => action.kind === 'call' ? action.call.id : action.kind).sort())
      .toEqual(full.between(start, start + 76).map(action => action.kind === 'call' ? action.call.id : action.kind).sort());
  }
});

test('queued Canvas saves share a file write and preserve intermediate versions after reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-coalesced-save-'));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: root } });
  const workspace = TerminalWorkspace.empty();
  const reachedDisk = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let sessions = await LocalSessions.open(paths);
  try {
    await sessions.attach(workspace);
    const file = await sessions.create('Coalesced saves');
    const canvasId = sessions.forFile(file)!.id;
    const save = file.save.bind(file);
    let fileWrites = 0;
    file.save = async (...args) => {
      await save(...args);
      if (++fileWrites === 1) {
        reachedDisk.resolve();
        await release.promise;
      }
    };
    const apply = (x: number, text: string) => {
      workspace.model.documents.applyCellPlanePatchAt(file.address!,
        { rows: [{ y: 0, erase: [], spans: [{ x, text, color: '#abcdef' }] }] });
      return workspace.model.documents.getContentVersion(file.address!.documentId);
    };
    const firstVersion = apply(0, 'A');
    const firstSave = workspace.saveFile(file);
    await reachedDisk.promise;
    const secondVersion = apply(1, 'B');
    const secondSave = workspace.saveFile(file);
    const thirdVersion = apply(2, 'C');
    const thirdSave = workspace.saveFile(file);
    expect(new Set([firstVersion, secondVersion, thirdVersion]).size).toBe(3);
    expect(thirdSave).toBe(secondSave);
    expect(sessions.content.history.replayVersions(canvasId).at(-1)?.version).toBe(firstVersion);
    release.resolve();
    await Promise.all([firstSave, secondSave, thirdSave]);
    expect(fileWrites).toBe(2);
    expect(file.persistedVersion).toBe(thirdVersion);
    sessions.dispose();
    sessions = await LocalSessions.open(paths);
    const history = sessions.content.history;
    for (const [version, text] of [[firstVersion, 'A'], [secondVersion, 'AB'], [thirdVersion, 'ABC']] as const) {
      const cells = new Map(history.snapshot(canvasId, version)!.pages[0]!.grid);
      expect([0, 1, 2].map(x => cells.get(`${x},0`)?.char ?? '').join('')).toBe(text);
    }
  } finally {
    release.resolve();
    sessions.dispose();
    workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('Replay scroll text only paints visible rows or columns and picks at the scrolled offset', async () => {
  const setup = await createTestRenderer({ width: 20, height: 8 });
  const { renderer } = setup;
  try {
    for (const axis of ['vertical', 'horizontal'] as const) {
      const vertical = axis === 'vertical';
      const box = new ScrollBoxRenderable(renderer, {
        width: 8, height: vertical ? 3 : 1, scrollX: !vertical, scrollY: vertical,
        horizontalScrollbarOptions: { visible: false },
      });
      renderer.root.add(box);
      const view = new ReplayScrollText(renderer, box, axis);
      let picked: number | undefined;
      const windows: [number, number][] = [];
      view.update(10_000, (start, end) => {
        windows.push([start, end]);
        return { offset: start, content: vertical
          ? Array.from({ length: end - start }, (_, i) => String(start + i)).join('\n')
          : Array.from({ length: end - start }, (_, i) => (start + i) % 10).join('') };
      }, offset => { picked = offset; });
      await setup.renderOnce();
      await setup.renderOnce();
      expect(windows.at(-1)).toEqual([0, vertical ? 3 : 8]);
      if (vertical) await setup.mockMouse.scroll(1, 0, 'down');
      else await setup.mockMouse.scroll(1, 0, 'right');
      await setup.renderOnce();
      expect(windows.at(-1)?.[0]).toBeGreaterThan(0);
      box.scrollTo(vertical ? { x: 0, y: Infinity } : { x: Infinity, y: 0 });
      await setup.renderOnce();
      await setup.renderOnce();
      expect(windows.at(-1)).toEqual([vertical ? 9997 : 9992, 10_000]);
      expect(Math.max(...windows.map(([start, end]) => end - start))).toBeLessThanOrEqual(vertical ? 3 : 8);
      expect(setup.captureCharFrame()).toContain(vertical ? '9999' : '23456789');
      await setup.mockMouse.click(1, vertical ? 2 : 0);
      expect(picked).toBe(vertical ? 9999 : 9993);
      box.destroyRecursively();
    }
  } finally {
    renderer.destroy();
  }
});

test('Activity playhead stops at the bar and keeps the selected glyphs and their heights', () => {
  const counts = [1, 512, 0, 0];
  const column = (head: number) => {
    const cells = Array.from({ length: 3 }, () => [' ', '']);
    paintReplayActivity(counts, [{ left: 2, right: 2 }], { height: 3, head, showOrigin: true },
      { head: 'head', bar: 'accent', muted: 'muted' }, (glyph, x, y, ink) => {
        if (x === head) cells[y] = [glyph, ink];
      });
    return cells;
  };
  expect(column(0)).toEqual([['┃', 'head'], ['┃', 'head'], ['▃', 'head']]);
  expect(column(1)).toEqual([['█', 'head'], ['█', 'head'], ['█', 'head']]);
  expect(column(2)).toEqual([['┃', 'head'], ['┃', 'head'], ['·', 'head']]);
  expect(column(3)).toEqual([['┃', 'head'], ['┃', 'head'], ['┃', 'head']]);
});

test('Timeline fits whole labels before painting the playhead over them', () => {
  const call = { id: '1', agentId: 'a', tool: 'canvas_write', startedAt: 0, endedAt: 1 };
  expect(replayActionLabel(call, 4, false)).toBe('');
  expect(replayActionLabel(call, 5, false)).toBe('write');
  expect(replayActionLabel({ ...call, tool: '写入' }, 3, false)).toBe('');
  expect(replayActionLabel({ ...call, tool: '写入' }, 4, false)).toBe('写入');

  const labels = (actions: ReplayTrackAction[], head = -1, showOrigin = false) => {
    const drawn: [string, number][] = [];
    paintReplayLane(actions, { gutter: 0, head, live: false, showOrigin }, {
      range: 'range', label: 'label', accent: 'accent', muted: 'muted',
      foreground: 'foreground', background: 'background',
    }, (text, x, fg) => { if (fg === 'label') drawn.push([text, x]); }, () => {});
    return drawn;
  };
  const write = { left: 0, right: 5, label: 'write' };
  expect(labels([write, { left: 3, right: 6, label: 'read' }])).toEqual([['read', 3]]);
  expect(labels([write], 1)).toEqual([['write', 0]]);
  expect(labels([write], 0)).toEqual([['write', 0]]);
  expect(labels([write], -1, true)).toEqual([['write', 1]]);
  expect(labels([{ left: 0, right: 4, label: '× read' }], 2)).toEqual([['×', 2]]);

  const cells = Array<string>(4).fill(' ');
  paintReplayLane([{ left: 0, right: 3, label: 'read' }], { gutter: 0, head: 2, live: true, showOrigin: false }, {
    range: 'range', label: 'label', accent: 'accent', muted: 'muted',
    foreground: 'foreground', background: 'background',
  }, (text, x) => { cells.splice(x, text.length, ...text); }, () => {});
  expect(cells.join('')).toBe('re┃d');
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

test('Replay removes metadata-only directories after the writer releases its lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-empty-'));
  try {
    const directory = join(root, 'run');
    await mkdir(directory);
    await writeFile(join(directory, REPLAY_DEMO_MARKER), '');
    const writer = lockReplayWriter(directory);
    try {
      expect(await removeEmptyReplayDirectory(directory)).toBe(false);
    } finally {
      writer[Symbol.dispose]();
    }
    expect(await removeEmptyReplayDirectory(directory)).toBe(true);
    await expect(lstat(directory)).rejects.toHaveProperty('code', 'ENOENT');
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
    const historical = event('a', 50, 2);
    if (historical.event.kind !== 'read') throw new Error('Expected a read event.');
    effects.setEvents([{ ...historical, event: { ...historical.event, historical: true } }]);
    effects.seek(50);
    const { viewport, plane } = workspace.model;
    expect(effects.frame(viewport, plane).regions).toHaveLength(1);
    effects.seek(650);
    expect(effects.frame(viewport, plane).regions).toEqual([]);
    const timed = { ...historical, highlightDurationMs: 1200 };
    const restored = decodeReplayActivity(encodeReplayActivity(timed));
    expect(restored.highlightDurationMs).toBe(1200);
    effects.setEvents([restored, event('b', 800, 2)]);
    expect(effects.animationIntervals('a')[0]?.end).toBe(1250);
    expect(effects.animationIntervals('b')[0]?.end).toBe(1400);
    effects.seek(1249);
    expect(effects.frame(viewport, plane).regions).toHaveLength(2);
    effects.seek(1250);
    expect(effects.frame(viewport, plane).regions).toHaveLength(1);
    effects.seek(1400);
    expect(effects.frame(viewport, plane).regions).toEqual([]);
  } finally {
    await setup.dispose();
    workspace.dispose();
  }
});

test('Action previews scroll horizontally with recorded colors and intact wide glyphs', async () => {
  const bounds = { x: 4, y: 3, width: 5, height: 1 };
  const operation = (color: string, fill: string) => gridEntriesToCellPlaneOperation('preview', [
    ['5,3', { char: '界', color }],
    ['8,3', { char: ' ', color: '#ffffff', bgColor: fill }],
  ])!;
  const activity: ReplayActivity = { timestamp: 0, event: {
    kind: 'write', canvasId: 'canvas', documentId: 'document', pageId: 'page', version: 'recorded',
    agent: { id: 'agent' }, bounds, writtenCells: 3,
    before: operation('#cc0000', '#0022cc'), after: operation('#00cc00', '#cc6600'),
  } };
  const animation = { activity, effect: 'highlight' as const, start: 0, end: 200 };
  const actions = [{ kind: 'animation' as const, animation, start: 0, end: 200 }];
  const options = {
    start: 0, time: 0, width: 5, empty: '',
    diff: { read: (event: ReplayActivity) => replayActionDiff([], event),
      before: 'Before', after: 'After', empty: 'Empty', clipped: 'Clipped' },
  };
  const narrow = replayDetailRows(actions, { ...options, width: 2 });
  const previews = narrow.filter(row => row.preview);
  expect(previews.map(row => [row.text, row.columns])).toEqual([[' 界  ', 5], [' 界  ', 5]]);
  expect(narrow.map(row => row.text).join('')).not.toContain('Clipped');
  const setup = await createTestRenderer({ width: 18, height: 4 });
  const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
  try {
    const [before, after] = previews.map(row => replayPreviewChunks(row.preview!, appearance.getSnapshot()));
    const scroll = new ScrollBoxRenderable(setup.renderer, { width: 3, height: 4, scrollX: true });
    setup.renderer.root.add(scroll);
    let clickedColumn: number | undefined;
    const content = new TextRenderable(setup.renderer, {
      width: previews[0]!.columns, wrapMode: 'none',
      content: new StyledText([...before!, { __isChunk: true, text: '\n' }, ...after!]),
      onMouseDown: event => { clickedColumn = event.x - content.screenX; },
    });
    scroll.add(content);
    await setup.renderOnce();
    expect(scroll.horizontalScrollBar.visible).toBe(true);
    const first = setup.captureSpans().lines;
    await setup.mockMouse.scroll(1, 0, 'right');
    await setup.mockMouse.scroll(1, 0, 'right');
    await setup.renderOnce();
    expect(scroll.scrollLeft).toBe(2);
    await setup.mockMouse.click(1, 0);
    expect(clickedColumn).toBe(3);
    const shifted = setup.captureSpans().lines;
    for (const [index, fg, bg] of [[0, '#cc0000', '#0022cc'], [1, '#00cc00', '#cc6600']] as const) {
      expect(rgbToHex(first[index]!.spans.find(span => span.text === '界')!.fg)).toBe(fg);
      expect(shifted[index]!.spans.some(span => /^ +$/u.test(span.text) && rgbToHex(span.bg) === bg)).toBe(true);
    }
  } finally {
    appearance.dispose();
    setup.renderer.destroy();
  }
});

test('Replay schedules only the matching Code apply after its preview and protects later edits', () => {
  const bounds = { x: 4, y: 3, width: 2, height: 1 };
  const operation = (text: string) => gridEntriesToCellPlaneOperation(text, Array.from(text, (char, index) =>
    [`${bounds.x + index},${bounds.y}`, { char, color: '#eeeeee' }] as const))!;
  const write = (units: number, duration: number) => ({
    advance: (elapsed: number) => Math.floor(elapsed * units / duration), dispose() {}, tail: () => 0,
  });
  const effects = createReplaySampler(index => index, write);
  const target = {
    canvasId: 'canvas', documentId: 'document', pageId: 'page', bounds, agent: { id: 'a' },
  };
  const preview: ReplayActivity = { timestamp: 100, event: {
    ...target, kind: 'code-preview', version: 'original', previewKey: 'matching', regions: [bounds],
  } };
  const code: ReplayActivity = { timestamp: 300, event: {
    ...target, kind: 'code', version: 'applied', previewKey: 'matching',
    before: operation('AB'), after: operation('CD'),
  } };
  const later: ReplayActivity = { timestamp: 400, event: {
    ...target, kind: 'write', agent: { id: 'b' }, version: 'newest', writtenCells: 1,
    before: operation('C'), after: operation('X'),
  } };
  effects.setEvents([preview, code, later]);
  const [highlight, apply] = effects.animationIntervals('a');
  expect([highlight!.start, highlight!.end, apply!.start]).toEqual([100, 700, 700]);
  expect(resolveReplayAction([], {
    kind: 'animation', animation: apply!, start: apply!.start, end: apply!.end,
  }).time).toBe(700);
  const current = new CellPlaneIndex([operation('XD')]);
  try {
    const viewport = { x: 0, y: 0, width: 20, height: 10 };
    const displayed = (time: number) => {
      effects.seek(time);
      const frame = effects.frame(viewport, current, undefined, () => true);
      const row = ['X', 'D'];
      for (const present of frame.presentations)
        present.visit((x, _y, cell) => { row[x - bounds.x] = cell.char; });
      return { row: row.join(''), frame };
    };
    const waiting = displayed(699);
    expect(waiting.row).toBe('XB');
    expect(waiting.frame.regions.filter(region => region.observation)).toHaveLength(1);
    expect(displayed(1300).row).toBe('XD');
    expect(displayed(699).row).toBe('XB');
  } finally {
    current.dispose();
  }
  const rewritten = new CellPlaneIndex([operation('CD')]);
  try {
    const old = new Set(['b']);
    effects.seek(699);
    const waiting = effects.frame({ x: 0, y: 0, width: 20, height: 10 }, rewritten, old,
      () => true, version => version === 'applied' ? [{ ...bounds, width: 1 }] : []);
    expect(waiting.presentations[0]?.group(4, 3, 1)).toBeUndefined();
    expect(waiting.presentations[0]?.group(5, 3, 1)).toBeDefined();
  } finally {
    rewritten.dispose();
  }

  if (code.event.kind !== 'code') throw new Error('Expected Code apply.');
  const unrelated: ReplayActivity = { ...code, event: { ...code.event, previewKey: 'different' } };
  effects.setEvents([preview, unrelated]);
  expect(effects.animationIntervals('a')[1]?.start).toBe(300);
});

test('overlapping agent requests retain their actual commit order and allow seeking in both directions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-history-'));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: root } });
  const workspace = TerminalWorkspace.empty();
  const sessions = await LocalSessions.open(paths);
  const saved = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const secondSaved = Promise.withResolvers<void>();
  const resumeSecond = Promise.withResolvers<void>();
  let stop: (() => Promise<void>) | undefined;
  let finishLive: Awaited<ReturnType<typeof startLiveRecording>> | undefined;
  let live: Awaited<ReturnType<typeof openLiveRecording>>;

  try {
    await sessions.attach(workspace);
    const file = await sessions.create('Concurrent replay');
    const canvasId = sessions.forFile(file)!.id;
    const events: ReplayActivity[] = [];
    observeReplay(sessions, events);
    const liveDir = join(root, 'library', 'live-run');
    await mkdir(liveDir, { recursive: true });
    finishLive = await startLiveRecording(liveDir, 'Concurrent replay', sessions, canvasId, events);
    live = await openLiveRecording(liveDir);
    expect(await createRecordingDiscovery([join(root, 'library')], false)()).toMatchObject([
      { directory: liveDir, live: 'live' },
    ]);
    const saveFile = workspace.saveFile.bind(workspace);
    let saves = 0;
    workspace.saveFile = async (...args) => {
      const save = saves++;
      const result = await saveFile(...args);
      if (save === 0) {
        saved.resolve();
        await resume.promise;
      }
      if (save === 1) {
        secondSaved.resolve();
        await resumeSecond.promise;
      }
      return result;
    };
    stop = await startLocalEndpoint(paths, workspace, sessions);

    const slow = callRunningSession(paths, { file: file.path }, 'canvas_write', {
      at: [1, 1], content: 'A', format: 'text',
    }, { id: 'agent-a', name: 'Agent A' }, {
      argv: ['chardesk', 'canvas', 'write', '--agent', 'agent-a', '--agent-name=Agent A', '--json'],
    });
    await Promise.race([
      saved.promise,
      slow.then((reply) => { throw new Error(`Agent A finished early: ${JSON.stringify(reply)}`); }),
    ]);
    const second = callRunningSession(paths, { file: file.path }, 'canvas_write', {
      at: [120, 2], content: 'B', format: 'text',
    }, { id: 'agent-b', name: 'Agent B' });
    await secondSaved.promise;
    for (let attempt = 0; attempt < 25; attempt++) {
      await live!.refresh();
      if (live!.recording.calls.length === 2 && live!.recording.versions.length === 3) break;
      await Bun.sleep(30);
    }
    expect(live!.recording.calls.map(({ status }) => status)).toEqual(['working', 'working']);
    expect(live!.recording.versions).toHaveLength(3);
    resumeSecond.resolve();
    const fast = await second;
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
    expect(last!.version).toBe(sessions.content.resolveToolReference(canvasId, 'v', String(fast.result.version)));
    expect(first!.version).toBe(sessions.content.resolveToolReference(canvasId, 'v', String(late.result.version)));
    const chars = (version: string) => {
      const grid = new Map(history.snapshot(canvasId, version)!.pages[0]!.grid);
      return [grid.get('1,1')?.char, grid.get('120,2')?.char];
    };
    expect(chars(baseline!.version)).toEqual([undefined, undefined]);
    expect(chars(first!.version)).toEqual(['A', undefined]);
    expect(chars(last!.version)).toEqual(['A', 'B']);
    expect(chars(first!.version)).toEqual(['A', undefined]);
    const archive = captureReplay(sessions, canvasId, 'Concurrent replay', events);
    await finishLive();
    await live!.refresh();
    expect(live!.recording.calls.map(({ startedAt, endedAt, status }) => [startedAt, endedAt, status]))
      .toEqual(archive.calls.map(({ startedAt, endedAt, status }) => [startedAt, endedAt, status]));
    expect(live!.recording.versions.map(({ version }) => version))
      .toEqual(archive.versions.map(({ version }) => version));
    expect(live!.recording.activities).toHaveLength(archive.activities!.length);
    const lastHeartbeat = live!.at;
    await writeFile(join(liveDir, REPLAY_EVENTS), '{"seq":', { flag: 'a' });
    expect(await live!.refresh()).toEqual([]);
    expect(live!.at).toBe(lastHeartbeat);
    const stoppedAt = new Date(Date.now() - REPLAY_STALE_MS - 100);
    await utimes(join(liveDir, REPLAY_EVENTS), stoppedAt, stoppedAt);
    expect(await createRecordingDiscovery([join(root, 'library')], false)()).toMatchObject([
      { directory: liveDir, live: 'interrupted' },
    ]);
    await writeFile(join(liveDir, 'recording.json'), serializeRecording(archive));
    expect(await live!.archived()).toBe(true);
    const [finished] = await createRecordingDiscovery([join(root, 'library')], false)();
    expect(finished?.live).toBeUndefined();
    expect(finished?.directory).toBe(liveDir);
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
    const animation = { start: action.timestamp, end: action.timestamp + 1200, activity: action, effect: 'character' as const };
    const call = replayCallInterval(write);
    expect(call).toEqual({ kind: 'call', start: write.startedAt, end: write.endedAt, call: write });
    const shortCall = replayCallInterval({ ...write, endedAt: write.startedAt });
    expect(replayActionAt(shortCall, shortCall.start - 1)).toBe(false);
    expect(replayActionAt(shortCall, shortCall.start)).toBe(true);
    expect(replayActionAt(shortCall, shortCall.start + 1)).toBe(false);
    const activeAnimation = { kind: 'animation' as const, ...animation, animation };
    expect(replayActionName(activeAnimation)).toBe('write');
    expect(replayActionName(replayCallInterval({
      ...write, tool: 'canvas_history', details: { input: '{"action":"undo","operationId":"op-existing"}' },
    }))).toBe('restore');
    expect(replayActionAt(activeAnimation, animation.end - 1)).toBe(true);
    expect(replayActionAt(activeAnimation, animation.end)).toBe(false);
    expect(effects.animationIntervals(write.agentId)).toEqual([animation]);
    expect(effects.animationIntervals(write.agentId, action.timestamp + 300))
      .toEqual([{ ...animation, end: action.timestamp + 300 }]);
    expect(effects.animationIntervals(write.agentId, action.timestamp - 1)).toEqual([]);
    expect(resolveReplayAction(replay.versions, call).time).toBe(write.startedAt);
    expect(resolveReplayAction(replay.versions, { kind: 'animation', ...animation, animation }))
      .toMatchObject({ time: action.timestamp, version: 2, bounds: action.event.bounds });

    const toolOnly = { ...write, agentId: 'tool-only', activityId: undefined };
    expect(replayCallInterval(toolOnly).end).toBe(toolOnly.endedAt);
    expect(effects.animationIntervals(toolOnly.agentId)).toEqual([]);
    const { canvasId: activityCanvasId, documentId, pageId, version, bounds } = action.event;
    const agent = { id: 'animation-only' };
    const animationTime = action.timestamp + 2000;
    effects.appendEvents([{ timestamp: animationTime,
      event: { kind: 'read', canvasId: activityCanvasId, documentId, pageId, version, bounds, agent } }]);
    expect(effects.animationIntervals(agent.id)[0]).toMatchObject({ start: animationTime, effect: 'highlight' });
    const working = replayCallInterval({ ...toolOnly, status: 'working' }, write.endedAt + 500);
    expect(working.end).toBe(write.endedAt + 500);
    expect(replayActionAt(working, working.end)).toBe(true);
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
    const includesVersion = (version: string) => projection.includesVersion(version);
    try {
      hold(2, 114);
      effects.seek(action.timestamp);
      await setup.renderOnce();
      effects.seek(action.timestamp + 900);
      expect(effects.frame(model.viewport, model.plane).regions).toMatchObject([{ bounds: { x: 120, width: 1 } }]);
      expect(effects.frame(model.viewport, model.plane, new Set(['b'])).regions).toEqual([]);
      effects.seek(action.timestamp);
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
      hold(1);
      const otherVersion = effects.frame(model.viewport, model.plane, undefined, includesVersion);
      expect(otherVersion.regions).toMatchObject([{ bounds: { x: 120, y: 2, width: 1, height: 1 } }]);
      expect(otherVersion.presentations).toEqual([]);
      expect(model.plane.get({ x: 120, y: 2 })).toBeUndefined();
      expect(replayActionDiff(replay.versions, action)).toMatchObject({ before: { cells: [] }, after: { cells: [{ char: 'B' }] } });
      hold(2);
      const matching = effects.frame(model.viewport, model.plane, undefined, includesVersion);
      expect(matching.presentations).toHaveLength(1);
      hold(versionAt(replay.versions, action.timestamp - 1));
      effects.seek(action.timestamp - 1);
      await setup.renderOnce();
      expect(model.plane.get({ x: 120, y: 2 })).toBeUndefined();
      hold(versionAt(replay.versions, action.timestamp));
      effects.seek(action.timestamp);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toEqual(firstFrame);
      const concurrentEffects = createReplayEffects(surface);
      const firstAction = replay.activities!.find(({ event }) => event.agent.id === 'a')!;
      concurrentEffects.setEvents([{ ...firstAction, timestamp: 0 }, { ...action, timestamp: 100 }]);
      concurrentEffects.seek(100);
      hold(1, 0);
      const beforeNextCommit = concurrentEffects.frame(model.viewport, model.plane, undefined, includesVersion);
      expect(beforeNextCommit.regions).toEqual([]);
      expect(beforeNextCommit.presentations).toHaveLength(1);
      hold(2, 0);
      expect(projection.editsAfter(replay.versions[1]!.version, { x: 119, y: 2, width: 3, height: 1 }))
        .toEqual([{ x: 120, y: 2, width: 1, height: 1 }]);
      const afterNextCommit = concurrentEffects.frame(model.viewport, model.plane, undefined, includesVersion);
      expect(afterNextCommit.regions).toEqual(beforeNextCommit.regions);
      expect(afterNextCommit.presentations).toHaveLength(1);
      hold(2, 114);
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
    resumeSecond.resolve();
    await stop?.();
    await finishLive?.();
    await live?.close();
    await sessions.dispose();
    workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
