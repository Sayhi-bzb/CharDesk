import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { createTestRenderer } from '@opentui/core/testing';
import { attachInputTrace } from './inputTrace.ts';
import { attachControls } from './controller.ts';
import { TerminalCanvas } from './model.ts';
import { CANVAS_TOP, CanvasSurface } from './surface.ts';

const lastContentCounter = (source: string): number =>
  source.trim().split('\n').map((line) => JSON.parse(line))
    .findLast((event) => event.kind === 'state')!.state.contentVersion;

test('real input tracing preserves dispatch, records modifiers and excludes document/paste text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-input-test-'));
  const path = join(directory, 'trace.jsonl');
  const setup = await createTestRenderer({
    width: 60,
    height: 18,
    kittyKeyboard: true,
    screenMode: 'alternate-screen',
  });
  const model = new TerminalCanvas('PRIVATE_DOCUMENT');
  let detach = () => {},
    detachTrace = () => {};
  try {
    const surface = new CanvasSurface(setup.renderer, model, 'trace-test', 'darwin');
    setup.renderer.root.add(surface);
    detach = attachControls(surface, () => {});
    detachTrace = attachInputTrace(surface, path);
    surface.settings.set('selectionColor', 6);
    expect(() => attachInputTrace(surface, path)).toThrow();
    surface.setTool('edit');
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    await setup.renderOnce();
    await setup.mockMouse.click(0, CANVAS_TOP);
    await setup.renderOnce();
    await setup.mockMouse.click(3, CANVAS_TOP, 0, { modifiers: { shift: true } });
    expect(model.selection).toEqual({ anchor: { x: 0, y: 0 }, focus: { x: 3, y: 0 } });
    await setup.mockMouse.click(5, CANVAS_TOP + 1, 0, { modifiers: { ctrl: true } });
    setup.renderer.emit('blur');
    setup.renderer.emit('focus');
    const before = { ...model.viewport };
    setup.mockInput.pressArrow('up', { meta: true });
    expect(model.viewport.y).toBe(before.y - 10);
    setup.mockInput.pressArrow('down', { meta: true });
    expect(model.viewport).toEqual(before);
    const beforeDeletion = model.version;
    await setup.mockInput.pressKeys(['\x7f']);
    expect(model.version).not.toBe(beforeDeletion);
    await setup.mockInput.typeText('PRIVATE_TYPED_TEXT', 0);
    await setup.mockInput.pasteBracketedText('PRIVATE_PASTED_TEXT');
    const trace = await readFile(path, 'utf8');
    const events = trace
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.kind === 'terminal-focus').map((event) => ({
      focused: event.focused,
      ranges: event.state.selectionRangeCount,
    }))).toEqual([{ focused: false, ranges: 2 }, { focused: true, ranges: 2 }]);
    expect(events.filter((event) => event.kind === 'canvas-press').map((event) => [
      event.mouse.ctrl, event.resolved.ctrl,
    ])).toEqual([[false, false], [false, false], [true, true]]);
    expect(
      events.some((event) => event.kind === 'appearance' && event.appearance.revision > 0)
    ).toBe(true);
    expect(
      events.some(
        (e) => e.kind === 'key' && e.name === 'up' && (e.modifiers.option || e.modifiers.meta)
      )
    ).toBe(true);
    expect(events.some((e) => e.kind === 'state' && e.state.viewport.y === before.y - 10)).toBe(
      true
    );
    expect(
      events.some(
        (e) =>
          e.kind === 'raw-navigation' && Buffer.from(e.hex, 'hex').toString().includes('\x1b[<4;')
      )
    ).toBe(true);
    expect(events.some((e) => e.kind === 'raw-deletion' && e.hex === '7f')).toBe(true);
    expect(
      events.some(
        (e) =>
          e.kind === 'key' &&
          e.name === 'backspace' &&
          e.state.deletionEnabled.backward &&
          e.state.focus.dock === null &&
          !e.state.focus.style
      )
    ).toBe(true);
    expect(events.some((e) => e.kind === 'state' && e.state.contentVersion > 0)).toBe(true);
    const textPackets = ['\x1b[127;1;80:82:73:86:65:84:69u', '\x1b[57352;1;20320:22909u'];
    await setup.mockInput.pressKeys(textPackets);
    const withAssociatedText = await readFile(path, 'utf8');
    expect(withAssociatedText).toContain('"textCommit":true');
    expect(withAssociatedText).not.toContain('PRIVATE"');
    expect(events.some((event) => event.kind === 'paste' && event.bytes > 0)).toBe(true);
    for (const packet of textPackets)
      expect(withAssociatedText).not.toContain(Buffer.from(packet).toString('hex'));
    expect(withAssociatedText).not.toContain('你好');
    expect(events.some((e) => e.kind === 'raw-redacted' && e.bytes > 0)).toBe(true);
    expect(trace).not.toContain('PRIVATE_DOCUMENT');
    expect(trace).not.toContain('PRIVATE_TYPED_TEXT');
    expect(trace).not.toContain('PRIVATE_PASTED_TEXT');
    const beforeUnrecorded = lastContentCounter(withAssociatedText);
    const historyVersion = model.historyPositionAt();
    model.documents.applyCellPlanePatch({
      rows: [{ y: 2, erase: [], spans: [{ x: 30, text: 'PRIVATE_UNRECORDED', color: '#000000' }] }],
    }, 'none');
    expect(model.historyPositionAt()).toBe(historyVersion);
    const afterUnrecorded = await readFile(path, 'utf8');
    expect(lastContentCounter(afterUnrecorded)).toBe(beforeUnrecorded + 1);
    expect(afterUnrecorded).not.toContain('PRIVATE_UNRECORDED');
    detachTrace();
    detachTrace = () => {};
    const closedTrace = await readFile(path, 'utf8');
    setup.mockInput.pressArrow('up', { meta: true });
    expect(model.viewport.y).toBe(before.y - 10);
    expect(await readFile(path, 'utf8')).toBe(closedTrace);
  } finally {
    detachTrace();
    detach();
    await setup.dispose();
    model.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
