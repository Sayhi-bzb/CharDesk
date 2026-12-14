import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRenderer, KeyCodes, ManualClock } from '@opentui/core/testing';
import { RGBA } from '@opentui/core';
import { attachControls } from './controller.ts';
import { TerminalCanvas } from './model.ts';
import { CanvasSurface, CANVAS_TOP } from './surface.ts';
import { TerminalSettingsStore } from './settings.ts';
import { resolveTerminalPolicy } from './terminalPolicy.ts';
import type { ClipboardTextPreparation } from '@chardesk/editor-core/clipboard/commands';
import { createTextPreparation } from './text.ts';

async function fixture(
  kittyKeyboard = true,
  prepareText?: ClipboardTextPreparation,
  settings = new TerminalSettingsStore(),
  replay?: CanvasSurface['replay']
) {
  const clock = new ManualClock();
  const setup = await createTestRenderer({ width: 90, height: 26, kittyKeyboard, clock });
  const model = new TerminalCanvas('A🦀界B', {
    prepareText:
      prepareText ?? ((...args) => createTextPreparation(settings.values.pasteMode)(...args)),
  });
  const surface = new CanvasSurface(
    setup.renderer,
    model,
    'settings-test',
    'darwin',
    true,
    resolveTerminalPolicy({ TERM_PROGRAM: 'WarpTerminal' }),
    settings
  );
  surface.replay = replay;
  setup.renderer.root.add(surface);
  let clipboardCalls = 0,
    quits = 0;
  const detach = attachControls(surface, () => quits++, {
    read: async () => {
      clipboardCalls++;
      return { plainText: 'BAD' };
    },
    write: async () => {
      clipboardCalls++;
      return { status: 'written' };
    },
  });
  surface.setTool('edit');
  model.commands.selectAll();
  await setup.renderOnce();
  return {
    setup,
    model,
    settings,
    surface,
    get clipboardCalls() {
      return clipboardCalls;
    },
    get quits() {
      return quits;
    },
    async escape() {
      setup.mockInput.pressEscape();
      clock.advance(40);
      await setup.renderOnce();
    },
    async dispose() {
      detach();
      await setup.dispose();
      model.dispose();
    },
  };
}

test('Replay settings expose shortcuts and switch Canvas animations without changing the frame', async () => {
  let samples = 0;
  const replay: NonNullable<CanvasSurface['replay']> = {
    frame: () => {
      samples++;
      return { regions: [], labels: [], presentations: [] };
    },
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
  };
  const f = await fixture(true, undefined, undefined, replay);
  try {
    expect(samples).toBeGreaterThan(0);
    const content = f.model.plane.materialize();
    f.surface.activateDock('settings');
    expect(f.surface.panel?.tabs).toEqual(['View', 'Playback', 'Shortcuts']);
    expect(f.surface.panel?.items).toEqual([
      'Selection background', 'Language', 'Pan step', 'Theme',
      'Refresh terminal colors', 'Reset this section',
    ]);
    f.setup.mockInput.pressTab();
    expect(f.surface.panel?.items).toEqual(['Canvas animations', 'Tool calls', 'Timeline animations']);
    expect(f.surface.panel?.itemValues).toEqual(['‹ On ›', '‹ Off ›', '‹ On ›']);
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressEnter();
    expect(f.surface.panel?.itemValues).toEqual(['‹ On ›', '‹ On ›', '‹ On ›']);
    expect(f.surface.settings.replayToolCalls).toBe(true);
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressEnter();
    expect(f.surface.panel?.itemValues).toEqual(['‹ On ›', '‹ On ›', '‹ Off ›']);
    expect(f.surface.settings.replayTimelineAnimations).toBe(false);
    expect(f.surface.settings.replayAnimations).toBe(true);
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    expect(f.surface.panel?.itemValues).toEqual(['‹ Off ›', '‹ On ›', '‹ Off ›']);
    const samplesBeforeClose = samples;
    await f.escape();
    expect(samples).toBe(samplesBeforeClose);
    expect(f.model.plane.materialize()).toEqual(content);
    f.surface.activateDock('settings');
    expect(f.surface.panel?.selectedTab).toBe(1);
    f.setup.mockInput.pressEnter();
    await f.escape();
    expect(samples).toBeGreaterThan(samplesBeforeClose);
    f.setup.mockInput.pressKey(KeyCodes.F1);
    expect(f.surface.panel?.tabs).toEqual(['Timeline', 'Select', 'Records', 'App']);
    expect(f.surface.panel?.items).toContain('Play or pause');
  } finally {
    await f.dispose();
  }
});

test('Replay toggles Action from Playback settings and Enter without a header button', async () => {
  let action = false;
  let timeline = false;
  const toggleAction = () => {
    action = !action;
    if (action) timeline = true;
  };
  const replay: NonNullable<CanvasSurface['replay']> = {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => { timeline = !timeline; },
    timelineOpen: () => timeline,
    actionOpen: () => action,
    ownsInput: () => false,
    commands: {
      'replay-action': toggleAction,
      get 'dock-activate'() { return timeline ? toggleAction : undefined; },
    },
  };
  const f = await fixture(true, undefined, undefined, replay);
  try {
    const input = f.setup.mockInput;
    f.surface.setTool('hand');
    expect(f.surface.headerControls.map(control => control.id)).not.toContain('replay-action');
    f.surface.activateDock('settings');
    input.pressTab();
    expect(f.surface.panel?.items.at(-1)).toBe('Action');
    expect(f.surface.panel?.itemValues?.at(-1)).toBe('‹ Off ›');
    input.pressArrow('up');
    input.pressEnter();
    expect(f.surface.panel).toBeNull();
    expect(action).toBe(true);
    expect(timeline).toBe(true);
    f.surface.activateDock('settings');
    expect(f.surface.panel?.itemValues?.at(-1)).toBe('‹ On ›');
    await f.escape();
    input.pressEnter();
    expect(action).toBe(false);
    input.pressEnter();
    expect(action).toBe(true);
  } finally {
    await f.dispose();
  }
});

test('Theme preferences preview drafts, import local themes, and restore saved settings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chardesk-theme-settings-'));
  const path = join(directory, 'settings.json');
  const invalid = join(directory, 'invalid.tmTheme');
  const theme = join(directory, 'fixture.tmTheme');
  await writeFile(invalid, 'invalid');
  await writeFile(theme, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>name</key><string>Fixture</string>
<key>settings</key><array><dict><key>settings</key><dict>
<key>foreground</key><string>#123456</string>
</dict></dict></array></dict></plist>`);
  const settings = await TerminalSettingsStore.load(path);
  const f = await fixture(true, undefined, settings);
  try {
    const input = f.setup.mockInput;
    const openPicker = () => {
      input.pressEnter();
      expect(f.surface.panel?.title).toBe('Theme');
    };
    const preview = async () => {
      for (let tick = 0; tick < 150 && !f.surface.panel?.actions; tick++) await Bun.sleep(10);
      expect(f.surface.panel?.error).toBeUndefined();
      expect(f.surface.panel?.actions?.[0]?.id).toBe('apply');
      return f.surface.panel!.preview!;
    };
    const choose = (name: string) => {
      const index = f.surface.panel!.items.indexOf(name);
      expect(index).toBeGreaterThan(0);
      const step = index < f.surface.panel!.selected ? 'up' : 'down';
      for (let i = Math.abs(index - f.surface.panel!.selected); i > 0; i--) input.pressArrow(step);
      expect(f.surface.panel?.selected).toBe(index);
    };
    f.surface.activateDock('settings');
    f.surface.panel!.selected = f.surface.panel!.items.findIndex(item => item.startsWith('Theme'));
    openPicker();
    await preview();
    await f.setup.renderOnce();
    const sampleSpan = (text: string) => f.setup.captureSpans().lines
      .flatMap(row => row.spans)
      .find(span => span.text.includes(text));
    expect(sampleSpan('Plain')?.fg.intent).toBe('default');
    expect(sampleSpan('Bold')?.fg).toEqual(RGBA.fromIndex(4));

    choose('catppuccin-mocha');
    const mocha = await preview();
    await f.setup.renderOnce();
    const frame = f.setup.captureCharFrame();
    for (const sample of ['Plain', 'Bold', 'Italic', 'inline code', 'Field log', 'Archived'])
      expect(frame).toContain(sample);
    expect(sampleSpan('Plain')?.fg.toInts()).toEqual(RGBA.fromHex('#cdd6f4').toInts());
    expect(sampleSpan('Bold')?.fg.toInts()).toEqual(RGBA.fromHex('#f38ba8').toInts());
    const previewBackground = () => sampleSpan('Plain')?.bg.toInts();
    expect(previewBackground()).toEqual(RGBA.fromHex('#1e1e2e').toInts());
    expect(f.surface.appearance.getSnapshot().canvasTheme).toBeNull();
    choose('catppuccin-latte');
    const latte = await preview();
    await f.setup.renderOnce();
    expect(previewBackground()).toEqual(RGBA.fromHex('#eff1f5').toInts());
    expect(latte.rows).not.toEqual(mocha.rows);
    expect(latte.rows.map(row => row.spans.map(span => span.text).join(''))).toEqual(
      mocha.rows.map(row => row.spans.map(span => span.text).join(''))
    );
    await f.escape();
    expect(settings.renderProfile.canvasTheme).toEqual({ kind: 'auto' });

    openPicker();
    await preview();
    choose('catppuccin-mocha');
    await preview();
    input.pressEnter();
    expect((await f.surface.appearance.capture()).canvasTheme).toMatchObject({
      foreground: '#cdd6f4', background: '#1e1e2e',
    });
    openPicker();
    await preview();
    choose('Automatic');
    await preview();
    input.pressEnter();
    expect((await f.surface.appearance.capture()).canvasTheme).toBeNull();

    openPicker();
    await preview();
    input.pressArrow('up');
    input.pressEnter();
    await input.pasteBracketedText(invalid);
    input.pressEnter();
    for (let tick = 0; tick < 100 && !f.surface.panel?.error; tick++) await Bun.sleep(10);
    expect(f.surface.panel?.error).toBe('Could not import .tmTheme file');
    await f.escape();
    await preview();
    input.pressArrow('up');
    input.pressEnter();
    await input.pasteBracketedText(theme);
    input.pressEnter();
    const imported = await preview();
    expect(imported.rows.flatMap(row => row.spans).some(span => span.color === '#123456')).toBe(true);
    input.pressEnter();
    await settings.flush();
    const restored = await TerminalSettingsStore.load(path);
    expect(restored.renderProfile.canvasTheme).toMatchObject({ kind: 'custom', name: 'Fixture' });
    expect(restored.renderProfile.canvasTheme).toEqual(settings.renderProfile.canvasTheme);
  } finally {
    await f.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const kitty of [false, true]) {
  test(`Settings modal owns keyboard/paste input and preserves document and selection (Kitty ${kitty})`, async () => {
    const f = await fixture(kitty);
    try {
      const content = f.model.plane.materialize(),
        selection = structuredClone(f.model.selection),
        viewport = { ...f.model.viewport };
      f.surface.activateDock('settings');
      await f.setup.renderOnce();
      expect(f.surface.panel?.dialog).toBe(true);
      expect(f.setup.captureCharFrame()).toContain('Selection background');
      const frame = f.setup.captureCharFrame().split('\n');
      const layout = f.surface.panelLayout;
      expect(frame.slice(layout.y, layout.y + layout.height).join('\n')).not.toContain(
        'Tab section'
      );
      expect(frame[f.surface.footerBounds.y]).toContain('Settings · Tab section · Enter change');
      expect(f.setup.renderer.getCursorState().visible).toBe(false);
      await f.setup.mockInput.typeText('SHOULD_NOT_TYPE', 0);
      await f.setup.mockInput.pasteBracketedText('SHOULD_NOT_PASTE');
      f.setup.mockInput.pressKey('y', { ctrl: true });
      f.setup.mockInput.pressKey('x', { super: true });
      f.setup.mockInput.pressKey(KeyCodes.ARROW_DOWN, { meta: true });
      expect(f.model.editor.commands.canExecute('terminal.copy', undefined)).toBe(false);
      expect(f.model.editor.commands.canExecute('terminal.undo', undefined)).toBe(false);
      expect(f.clipboardCalls).toBe(0);
      expect(f.quits).toBe(0);
      expect(f.model.plane.materialize()).toEqual(content);
      expect(f.model.selection).toEqual(selection);
      expect(f.model.viewport).toEqual(viewport);
      expect(f.model.canUndo).toBe(false);
      await f.escape();
      expect(f.surface.panel).toBeNull();
      expect(f.setup.captureCharFrame().split('\n')[f.surface.footerBounds.y]).not.toContain(
        'Tab section'
      );
      expect(f.model.selection).toEqual(selection);
      f.setup.renderer.keyInput.processParsedKey({
        name: 'escape',
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        sequence: '\x1b',
        number: false,
        raw: '\x1b',
        eventType: 'repeat',
        source: 'kitty',
      });
      expect(f.model.selection).toEqual(selection);
    } finally {
      await f.dispose();
    }
  });
}

test('keyboard sections change live cursor, selection palette, navigation and paste preferences', async () => {
  const f = await fixture();
  try {
    f.surface.activateDock('settings');
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.cursorStyle).toBe('line');
    expect(f.setup.renderer.getCursorState().style).toBe('line');
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressEnter();
    expect(f.settings.values.cursorBlink).toBe(false);
    expect(f.setup.renderer.getCursorState().blinking).toBe(false);
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.selectionColor).toBe(8);
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.selectionColor).toBe(4);
    f.setup.mockInput.pressTab();
    expect(f.surface.panel?.selectedTab).toBe(1);
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.panStep).toBe(20);
    f.setup.mockInput.pressTab();
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.pasteMode).toBe('plain');
    f.setup.mockInput.pressTab({ shift: true });
    expect(f.surface.panel?.selectedTab).toBe(1);
    await f.escape();
    const before = { ...f.model.viewport };
    f.setup.mockInput.pressKey(KeyCodes.ARROW_UP, { meta: true });
    expect(f.model.viewport.y).toBe(before.y - 20);
    expect(f.surface.helpLines.join('\n')).toContain('pan 20 cells');
    f.model.viewport = { ...before, x: 0, y: 0 };
    await f.setup.renderOnce();
    const row = f.setup.captureSpans().lines[CANVAS_TOP]!;
    for (const span of row.spans.filter((span) => /[A🦀界B]/u.test(span.text)))
      expect(span.bg.toInts()).toEqual(RGBA.fromIndex(4).toInts());
    expect(f.model.canUndo).toBe(false);
  } finally {
    await f.dispose();
  }
});

test('the shared status bar follows focused panels, menus, help and canvas without duplicate hints or errors', async () => {
  const f = await fixture();
  try {
    const { surface, setup } = f;
    surface.input.openPanel({
      title: 'Open file',
      hint: 'Enter confirm · Esc cancel',
      input: 'example.chardesk',
      items: [],
      selected: 0,
      error: 'File unavailable',
    }, f);
    await setup.renderOnce();
    let lines = setup.captureCharFrame().split('\n');
    const body = lines.slice(CANVAS_TOP, surface.footerBounds.y).join('\n');
    expect(body).toContain('example.chardesk');
    expect(body).not.toContain('Enter confirm');
    expect(body).toContain('File unavailable');
    expect(lines[surface.footerBounds.y]?.trim()).toStartWith('Open file · Enter confirm · Esc cancel');
    surface.input.closePanel(f);
    surface.contextMenu!.open();
    await setup.renderOnce();
    expect(surface.statusBar).toMatchObject({ context: 'Context menu' });
    expect(surface.statusBar.hint).toContain('Enter run');
    surface.contextMenu!.close();
    setup.mockInput.pressKey(KeyCodes.F1);
    await setup.renderOnce();
    lines = setup.captureCharFrame().split('\n');
    expect(surface.statusBar.context).toBe('Shortcuts');
    expect(lines[surface.footerBounds.y]?.trim()).toStartWith(
      'Shortcuts · Tab section · ↑↓ scroll · Esc close'
    );
    await f.escape();
    expect(surface.statusBar.context).toBe('');
    expect(surface.statusBar.status).toBeUndefined();
    expect(surface.statusBar.hint).toBe('');
  } finally {
    await f.dispose();
  }
});

test('toolbar, tabs, value rows, reset and close targets work without click-through', async () => {
  const f = await fixture();
  try {
    const button = f.surface.headerControls.find((item) => item.id === 'settings')!;
    expect(button.label).toBe('[Settings]');
    await f.setup.mockMouse.click(button.x + 1, button.y);
    await f.setup.renderOnce();
    const selection = structuredClone(f.model.selection);
    const navigation = f.surface.panelTabControls[1]!;
    await f.setup.mockMouse.click(navigation.x + 1, navigation.y);
    expect(f.surface.panel?.selectedTab).toBe(1);
    const l = f.surface.panelLayout;
    await f.setup.mockMouse.click(l.x + 3, l.itemsY);
    expect(f.settings.values.panStep).toBe(20);
    await f.setup.mockMouse.click(l.x + 3, l.itemsY + 1);
    expect(f.settings.values.panStep).toBe(10);
    await f.setup.mockMouse.click(l.x + l.width - 3, l.y);
    expect(f.surface.panel?.dialog).toBe(true);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame().split('\n')[l.y]).not.toContain('×');
    await f.setup.mockMouse.click(0, CANVAS_TOP + 1);
    expect(f.surface.panel).toBeNull();
    expect(f.model.selection).toEqual(selection);
    expect(f.model.canUndo).toBe(false);
  } finally {
    await f.dispose();
  }
});

test('aligns Settings labels and values with the shared dialog content columns', async () => {
  const f = await fixture();
  try {
    const { surface, setup } = f;
    surface.activateDock('settings');
    await setup.renderOnce();
    const appearance = surface.panelLayout;
    const lines = setup.captureCharFrame().split('\n');
    const themeIndex = surface.panel!.items.indexOf('Theme');
    const theme = surface.panel!.itemValues![themeIndex]!;
    expect(lines[appearance.y]!.indexOf('Settings')).toBe(appearance.bodyX);
    expect(lines[appearance.itemsY + themeIndex]!.indexOf('Theme')).toBe(appearance.bodyX);
    expect(lines[appearance.itemsY + themeIndex]!.indexOf(theme))
      .toBe(lines[appearance.itemsY]!.indexOf('‹'));

    const rendering = surface.panelTabControls.find((tab) => tab.label.trim() === 'Rendering')!;
    await setup.mockMouse.click(rendering.x + 1, rendering.y);
    for (const width of [90, 34]) {
      setup.resize(width, 26);
      await setup.renderOnce();
      const layout = surface.panelLayout;
      const frame = setup.captureCharFrame().split('\n');
      const valueX = frame[layout.itemsY + 1]!.indexOf('80');
      expect(valueX).toBeGreaterThan(layout.bodyX);
      for (const offset of [0, 2]) expect(frame[layout.itemsY + offset]!.indexOf('On')).toBe(valueX);
      expect(frame[layout.itemsY + 1]!.indexOf('Wrap width')).toBe(layout.bodyX);
      expect(frame[layout.itemsY + 1]![layout.x + layout.width - 1]).toBe('│');
    }

    await f.escape();
    surface.input.openPanel({
      dialog: true, title: 'Command', hint: '', items: [], selected: 0,
      scrollArea: { lines: ['Command details'], scrollTop: 0 },
      status: 'Status', footerStatus: 'Page 1', actionPlacement: 'dialog-footer',
    }, f);
    await setup.renderOnce();
    const layout = surface.panelLayout;
    const detail = setup.captureCharFrame().split('\n');
    expect(detail[layout.itemsY]!.indexOf('Command details')).toBe(layout.bodyX);
    expect(detail[layout.itemsY + layout.rows]!.indexOf('Status')).toBe(layout.bodyX);
    expect(detail[layout.y + layout.height - 2]!.indexOf('Page 1')).toBe(layout.bodyX);
  } finally {
    await f.dispose();
  }
});

test('small terminals consume changes safely and recover the dialog after resizing', async () => {
  const f = await fixture();
  try {
    f.surface.activateDock('settings');
    f.setup.resize(22, 9);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('Enlarge terminal');
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.cursorStyle).toBe('block');
    f.setup.resize(22, 26);
    await f.setup.renderOnce();
    const hidden = f.surface.panelLayout;
    await f.setup.mockMouse.click(hidden.x + 3, hidden.itemsY);
    expect(f.settings.values.cursorStyle).toBe('block');
    f.setup.resize(90, 26);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('Appearance');
    f.setup.mockInput.pressArrow('right');
    expect(f.settings.values.cursorStyle).toBe('line');
    await f.escape();
    expect(f.surface.panel).toBeNull();
  } finally {
    await f.dispose();
  }
});

test('settings command and toolbar follow shared shortcut rebinding', async () => {
  const f = await fixture();
  try {
    f.model.editor.keymap.setUserBindings('terminal.settings', [['Ctrl+,']]);
    expect(f.surface.headerControls.find((item) => item.id === 'settings')?.label).toBe(
      '[Settings]'
    );
    f.setup.mockInput.pressKey(KeyCodes.F11);
    expect(f.surface.panel).toBeNull();
    f.setup.mockInput.pressKey(',', { ctrl: true });
    expect(f.surface.panel?.dialog).toBe(true);
  } finally {
    await f.dispose();
  }
});

test('opening Settings cancels an older asynchronous paste before it can mutate the canvas', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<ClipboardTextPreparation>>>();
  const f = await fixture(true, () => pending.promise);
  try {
    const content = f.model.plane.materialize(),
      selection = structuredClone(f.model.selection);
    const result = f.model.commands.pasteProvided('LATE');
    expect(result.status).toBe('pending');
    f.surface.activateDock('settings');
    pending.resolve({ plainText: 'LATE' });
    if (result.status === 'pending') await result.completion;
    expect(f.surface.panel?.dialog).toBe(true);
    expect(f.model.plane.materialize()).toEqual(content);
    expect(f.model.selection).toEqual(selection);
    expect(f.model.canUndo).toBe(false);
  } finally {
    pending.resolve({ plainText: '' });
    await f.dispose();
  }
});

test('changing Paste settings affects the next real paste without restarting the session', async () => {
  const f = await fixture();
  const pasteAt = async (y: number, source: string, expected: string) => {
    const point = { x: 0, y };
    f.model.commands.pointAt(point);
    let unsubscribe = () => {};
    const committed = new Promise<void>(resolve => {
      unsubscribe = f.model.subscribe(() => {
        if (f.model.plane.get(point)?.char === expected) resolve();
      });
    });
    try {
      await f.setup.mockInput.pasteBracketedText(source);
      await committed;
    } finally {
      unsubscribe();
    }
  };
  try {
    f.surface.activateDock('settings');
    f.setup.mockInput.pressTab();
    f.setup.mockInput.pressTab();
    f.setup.mockInput.pressArrow('right');
    await f.escape();
    await pasteAt(3, '**literal**', '*');
    f.surface.activateDock('settings');
    f.setup.mockInput.pressArrow('left');
    await f.escape();
    await pasteAt(5, '**bold**', 'b');
    expect(f.model.plane.get({ x: 0, y: 5 })?.attrs?.bold).toBe(true);
    expect(f.model.plane.get({ x: 0, y: 3 })?.char).toBe('*');
    expect(f.model.canUndo).toBe(true);
  } finally {
    await f.dispose();
  }
});
