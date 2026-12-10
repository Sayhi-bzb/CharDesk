import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TerminalSettingsStore } from '../../packages/terminal/src/settings.ts';
import { ReplayWorkspaceStore } from './replay-workspace.ts';

test('replay workspaces remember each recording and keep Replay preferences separate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-replay-workspace-'));
  try {
    const first = join(directory, 'first');
    const second = join(directory, 'second');
    const workspace = { lastRecording: first, timelineOpen: false, playbackRate: 2 } as const;
    const view = { playheadOffset: 159, canvasX: -14, canvasY: 9, timelineOffset: 55, zoom: 0.6, version: 'v1' };
    const anotherView = { ...view, canvasX: 17, playheadOffset: 800 };
    const store = new ReplayWorkspaceStore(directory);
    expect(await store.readWorkspace()).toEqual({ timelineOpen: true, playbackRate: 1 });
    store.remember(workspace, view);
    expect(await store.readRecording(first)).toEqual(view);
    await store.flush();

    const secondProcess = new ReplayWorkspaceStore(directory);
    await secondProcess.readWorkspace();
    secondProcess.remember({ ...workspace, lastRecording: second }, anotherView);
    await secondProcess.flush();

    const reopened = new ReplayWorkspaceStore(directory);
    expect(await reopened.readWorkspace()).toEqual({ ...workspace, lastRecording: second });
    expect(await reopened.readRecording(first)).toEqual(view);
    expect(await reopened.readRecording(second)).toEqual(anotherView);

    const terminal = await TerminalSettingsStore.load(join(directory, 'terminal.json'));
    const replay = await TerminalSettingsStore.load(join(directory, 'replay.json'));
    expect(replay.replayTimelineAnimations).toBe(true);
    expect(replay.replayToolCalls).toBe(false);
    replay.set('panStep', 20);
    replay.setReplayAnimations(false);
    replay.setReplayTimelineAnimations(false);
    replay.setReplayToolCalls(true);
    await replay.flush();
    const restored = await TerminalSettingsStore.load(join(directory, 'replay.json'));
    expect(restored.replayAnimations).toBe(false);
    expect(restored.replayTimelineAnimations).toBe(false);
    expect(restored.replayToolCalls).toBe(true);
    expect(restored.values.panStep).toBe(20);
    expect(terminal.replayAnimations).toBe(true);
    expect(terminal.replayTimelineAnimations).toBe(true);
    expect(terminal.replayToolCalls).toBe(false);
    expect(terminal.values.panStep).toBe(10);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('unrecognized workspace files survive a session using defaults', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-replay-state-version-'));
  try {
    const file = join(directory, 'workspace.json');
    const futureState = JSON.stringify({ schemaVersion: 7, unknown: true });
    await writeFile(file, futureState);
    const store = new ReplayWorkspaceStore(directory);
    expect(await store.readWorkspace()).toEqual({ timelineOpen: true, playbackRate: 1 });
    store.remember({ timelineOpen: false, playbackRate: 0.5 });
    await store.flush();
    expect(await readFile(file, 'utf8')).toBe(futureState);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
