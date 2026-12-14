import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { replaySnapshot } from '../../packages/local-runtime/src/canvasHistory.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { createTextPreparation } from '../../packages/terminal/src/text.ts';
import { openReplayCapture } from './replay-capture.ts';
import { ReplayEditor } from './replay-edit.ts';
import { openLiveRecording } from './replay-live.ts';
import { readRecording } from './replay-recording.ts';
import { projectReplayActions, replayHumanActions } from './replay-timeline.ts';

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error('Live edit timed out.');
    await Bun.sleep(15);
  }
}

test('live keyboard edits and paste share the recorder Canvas with agents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-replay-edit-'));
  const view = TerminalWorkspace.empty({ prepareText: createTextPreparation('markdown') });
  const setup = await createTestRenderer({ width: 105, height: 28, clock: new ManualClock(), kittyKeyboard: true });
  const canvas = new CanvasSurface(setup.renderer, view.model, 'Live edit');
  const errors: unknown[] = [];
  const editor = new ReplayEditor(canvas, (_connection, error) => errors.push(error));
  let actionOpens = 0;
  let timelineToggles = 0;
  let playbackToggles = 0;
  let detach: (() => void) | undefined;
  try {
    await using capture = await openReplayCapture({ out: join(root, 'run') });
    const source = (await openLiveRecording(capture.directory))!;
    try {
      await source.refresh();
      const versions = source.recording.versions;
      const snapshot = replaySnapshot(versions, 0)!;
      editor.load(snapshot, versions[0]!.version);
      editor.enable(source.edit!);
      canvas.replay = {
        frame: () => ({ regions: [], labels: [], cursors: [], presentations: [] }),
        toggleTimeline: () => { timelineToggles++; },
        togglePlayback: () => { playbackToggles++; },
        timelineOpen: () => true,
        ownsInput: () => false,
        canEdit: () => editor.active,
        commands: { 'dock-activate': () => { actionOpens++; } },
        sessions: {
          list: () => [],
          active: () => undefined,
          open: async () => {},
          manage: async () => {},
        },
      };
      setup.renderer.root.add(canvas);
      detach = attachControls(canvas, () => {}, undefined, view);
      await setup.renderOnce();
      expect(canvas.headerControls.find(({ id }) => id === 'edit')?.label).toContain('Edit');
      expect(canvas.headerControls.map(({ id }) => id).slice(-2)).toEqual(['edit', 'hand']);
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('inspector');
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('shape');
      setup.mockInput.pressKey('t');
      expect(timelineToggles).toBe(1);
      setup.mockInput.pressKey('r');
      expect(canvas.panel?.title).toBe('Records');
      canvas.panel!.onClose?.();
      canvas.activateDock('edit');
      expect(canvas.headerControls.map(({ id }) => id).slice(-4)).toEqual(['inspector', 'shape', 'edit', 'hand']);
      setup.resize(32, 28);
      await setup.renderOnce();
      expect(canvas.headerControls.map(({ id }) => id).slice(-2)).toEqual(['edit', 'hand']);
      expect(canvas.headerOverflow.map(({ id }) => id)).toContain('shape');
      setup.resize(105, 28);
      await setup.renderOnce();
      canvas.activateDock('edit');
      expect(canvas.tool).toBe('edit');
      view.model.commands.pointAt({ x: 3, y: 4 });
      setup.mockInput.pressKey('a');
      setup.mockInput.pressKey('b');
      await until(() => !editor.pending);
      expect(errors).toEqual([]);
      const read = await capture.execute('canvas_read', { viewport: [3, 4, 2, 1], format: 'text' },
        { agent: { id: 'agent', name: 'Agent' } });
      expect(JSON.stringify(read)).toContain('ab');
      setup.mockInput.pressEnter();
      expect(view.model.cursor).toEqual({ x: 3, y: 5 });
      expect(actionOpens).toBe(0);
      await setup.mockInput.pasteBracketedText('**hi**');
      await until(async () => {
        await source.refresh();
        return versions.some(({ actor }) => actor.action === 'paste');
      });
      const actions = replayHumanActions(versions);
      expect(actions.map(({ commits }) => commits.map(({ actor }) => actor.action))).toEqual([
        ['edit', 'edit'], ['paste'],
      ]);
      const paste = actions[1]!;
      expect(paste.end).toBe(paste.start);
      expect(paste.commits[0]?.change.cells.some(([, , after]) => after?.char === 'h' && after.attrs?.bold)).toBe(true);
      expect(projectReplayActions([paste], { left: paste.start - 100, span: 200, width: 11 }))
        .toMatchObject([{ left: 5, right: 5 }]);

      const clickDock = async (id: 'inspector' | 'shape') => {
        const control = canvas.headerControls.find(item => item.id === id)!;
        await setup.mockMouse.click(control.x + 1, control.y);
        await setup.renderOnce();
      };
      const inspector = canvas.inspector!;
      if (inspector.isOpen) await clickDock('inspector');
      expect(inspector.isVisible).toBe(false);
      await clickDock('inspector');
      expect(inspector.isVisible).toBe(true);
      view.model.commands.pointAt({ x: 3, y: 4 });
      const foreground = inspector.controls.find(({ label }) => label === 'Text')!;
      await setup.mockMouse.click(foreground.x + 1, foreground.y);
      await setup.renderOnce();
      const swatch = inspector.paletteSwatches.find(({ color }) => color !== '#000000')!;
      await setup.mockMouse.click(swatch.x, swatch.y);
      expect(view.model.plane.get({ x: 3, y: 4 })?.color).toBe(swatch.color);
      await until(() => !editor.pending);
      expect(errors).toEqual([]);
      await until(async () => {
        await source.refresh();
        return versions.at(-1)?.version === editor.version;
      });
      expect(replaySnapshot(versions, versions.length - 1)?.pages[0]?.grid)
        .toContainEqual(['3,4', expect.objectContaining({ char: 'a', color: swatch.color })]);

      await clickDock('shape');
      expect(canvas.shape.isVisible).toBe(true);
      const box = canvas.shape.controls.find(({ id }) => id === 'box')!;
      await setup.mockMouse.click(box.x + 1, box.y);
      expect(view.model.currentTool).toBe('box');
      view.model.viewport = { ...view.model.viewport, x: 0, y: 0 };
      const { x, y } = canvas.canvasBounds;
      await setup.mockMouse.drag(x + 10, y + 10, x + 17, y + 14);
      await until(() => !editor.pending);
      const drawing = await capture.execute('canvas_read', { viewport: [10, 10, 8, 5], format: 'text' });
      expect(drawing).toMatchObject({ content: '╭──────╮\n│      │\n│      │\n│      │\n╰──────╯' });
      await clickDock('shape');

      view.model.commands.pointAt({ x: 30, y: 8 });
      for (const packet of ['界', '\x1b[13;1;20320:22909u', '\x1b[0;3;20013:25991u', '\x1b[13;1:3;20320:22909u'])
        setup.renderer.stdin.emit('data', Buffer.from(packet));
      expect(view.model.cursor).toEqual({ x: 40, y: 8 });
      await until(() => !editor.pending);
      expect(await capture.execute('canvas_read', { viewport: [30, 8, 10, 1], format: 'text' }))
        .toMatchObject({ content: '界你好中文' });

      view.model.commands.pointAt({ x: 30, y: 9 });
      view.model.editor.keymap.setUserBindings('terminal.documents', [['r', 'r']]);
      for (const key of ['t', 'r', ' ', 'g', '[', ']']) setup.mockInput.pressKey(key);
      expect(timelineToggles).toBe(1);
      expect(canvas.panel).toBeNull();
      expect(actionOpens).toBe(0);
      setup.mockInput.pressKey('p', { ctrl: true });
      expect(playbackToggles).toBe(1);
      await until(() => !editor.pending);
      expect(await capture.execute('canvas_read', { viewport: [30, 9, 6, 1], format: 'text' }))
        .toMatchObject({ content: 'tr g[]' });
      canvas.activateDock('hand');
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('inspector');
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('shape');
      canvas.activateDock('edit');

      const area = canvas.canvasBounds;
      const start = { x: area.x + 12, y: area.y + 17 };
      await setup.mockMouse.pressDown(start.x, start.y);
      await setup.mockMouse.emitMouseEvent('drag', start.x + 2, start.y + 1);
      const dragging = view.model.gestureState;
      expect(dragging.type).toBe('selecting');
      const beforeRefresh = editor.version;
      expect(await capture.execute('canvas_write', { at: [40, 16], content: 'Update', format: 'text' },
        { agent: { id: 'agent', name: 'Agent' } })).toMatchObject({ persistence: 'saved' });
      await until(async () => {
        await source.refresh();
        const index = versions.findIndex(({ version }) => version === beforeRefresh);
        return index >= 0 && versions.slice(index + 1).some(({ actor }) => actor.agent);
      });
      editor.update(versions.slice(versions.findIndex(({ version }) => version === beforeRefresh) + 1));
      expect(view.model.gestureState).toEqual(dragging);
      expect(view.model.plane.get({ x: 40, y: 16 })?.char).toBe('U');
      await setup.mockMouse.emitMouseEvent('drag', start.x + 4, start.y + 3);
      await setup.mockMouse.release(start.x + 4, start.y + 3);
      expect(view.model.selection).toMatchObject({
        anchor: { x: 12, y: 17 }, focus: { x: 16, y: 20 },
      });
      const write = await capture.execute('canvas_write', { at: [25, 5], content: 'Agent', format: 'text' },
        { agent: { id: 'agent', name: 'Agent' } });
      expect(write).toMatchObject({ persistence: 'saved' });
      view.model.commands.pointAt({ x: 25, y: 5 });
      setup.mockInput.pressKey('x');
      await until(() => !editor.pending);
      expect(errors).toHaveLength(1);
      expect(editor.active).toBe(false);
      const unchanged = await capture.execute('canvas_read', { viewport: [25, 5, 5, 1], format: 'text' });
      expect(JSON.stringify(unchanged)).toContain('Agent');
      await setup.renderOnce();
      expect(canvas.headerControls.find(({ id }) => id === 'edit')?.label).toContain('Select');
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('inspector');
      expect(canvas.headerControls.map(({ id }) => id)).not.toContain('shape');
    } finally {
      await source.close();
    }
    await capture.seal();
    expect(replayHumanActions((await readRecording(capture.directory)).versions)).toHaveLength(6);
  } finally {
    await editor.dispose();
    detach?.();
    await setup.dispose();
    view.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
