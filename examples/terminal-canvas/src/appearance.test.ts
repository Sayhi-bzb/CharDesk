import { expect, test } from 'bun:test';
import { normalizeCharDeskTextRenderProfile } from '@chardesk/chargraph/profile';
import { CHARDESK_CONTENT_THEMES } from '@chardesk/rendering/theme';
import { RGBA, createTextAttributes, type TerminalColors } from '@opentui/core';
import { createTestRenderer } from '@opentui/core/testing';
import { TerminalAppearanceRuntime } from './appearance.ts';
import { TerminalSettingsStore } from './settings.ts';
import { TerminalCanvas } from './model.ts';
import { CanvasSurface, CANVAS_TOP } from './surface.ts';
import { attachControls } from './controller.ts';
import { createTextPreparation } from './text.ts';

const palette = (foreground = '#eeeeee', background = '#111111'): TerminalColors => ({
  defaultForeground: foreground,
  defaultBackground: background,
  palette: [
    '#111111',
    '#ee6666',
    '#44bb77',
    '#ddbb44',
    '#4466aa',
    '#bb66cc',
    '#22aabb',
    '#dddddd',
    '#111111',
    '#ff7777',
    '#55cc88',
    '#eecc55',
    '#5577bb',
    '#cc77dd',
    '#33bbcc',
    '#eeeeee',
  ],
  cursorColor: null,
  mouseForeground: null,
  mouseBackground: null,
  tekForeground: null,
  tekBackground: null,
  highlightForeground: null,
  highlightBackground: null,
});
async function paste(model: TerminalCanvas, source: string) {
  const result = model.commands.pasteProvided(source);
  if (result.status !== 'pending') throw new Error(`Expected pending, got ${result.status}`);
  expect((await result.completion).succeeded).toBe(true);
}

test('one appearance snapshot preserves native color intent and derives content colors from the terminal', () => {
  const settings = new TerminalSettingsStore();
  const appearance = new TerminalAppearanceRuntime(settings);
  try {
    const unknown = appearance.getSnapshot();
    expect(unknown.mode).toBe('unknown');
    expect(unknown.palette).toBeNull();
    expect(unknown.colors.minimapViewport.intent).toBe('indexed');
    expect(unknown.colors.minimapViewport.slot).toBe(8);
    appearance.acceptPalette(palette(), 'dark');
    const snapshot = appearance.getSnapshot();
    expect(snapshot.mode).toBe('dark');
    expect(snapshot.colors.foreground.intent).toBe('default');
    expect(snapshot.colors.background.intent).toBe('default');
    expect(snapshot.colors.accent.intent).toBe('indexed');
    expect(snapshot.colors.minimapViewport.intent).toBe('rgb');
    expect(snapshot.colors.minimapViewport.r).toBeGreaterThan(snapshot.colors.background.r);
    expect(snapshot.colors.minimapViewport.r).toBeLessThan(snapshot.colors.foreground.r);
    expect(snapshot.colors.selection.intent).toBe('indexed');
    expect(snapshot.colors.selection.slot).not.toBe(8);
    expect(snapshot.colors.muted.intent).toBe('default');
    expect(snapshot.contentTheme.accent).toBe('#4466aa');
    expect(snapshot.contentTheme.link).toBe('#22aabb');
    expect(snapshot.contentTheme.code).toBe('#bb66cc');
    expect(snapshot.contentTheme.background).toBe('#111111');
    settings.set('selectionColor', 8);
    expect(appearance.getSnapshot().colors.selection.slot).toBe(8);
    settings.set('cursorStyle', 'line');
    expect(appearance.getSnapshot().cursor.style).toBe('line');
    const revision = appearance.getSnapshot().revision;
    settings.set('panStep', 20);
    expect(appearance.getSnapshot().revision).toBe(revision);
  } finally {
    appearance.dispose();
  }
});

test('same-mode palette changes publish once and snapshots do not retain mutable query results', () => {
  const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
  try {
    appearance.acceptPalette(palette(), 'dark');
    const first = appearance.getSnapshot();
    const next = palette('#ddeeff', '#151515');
    appearance.acceptPalette(next, 'dark');
    const second = appearance.getSnapshot();
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.mode).toBe('dark');
    appearance.acceptPalette(palette('#ddeeff', '#151515'), 'dark');
    expect(appearance.getSnapshot()).toBe(second);
    next.palette[4] = '#abcdef';
    expect(second.contentTheme.accent).toBe('#4466aa');
    expect(second.palette?.slots[4]).toBe('#4466aa');
    expect(first.palette?.background).toBe('#111111');
    expect(second.colors.minimapViewport.equals(first.colors.minimapViewport)).toBe(false);
  } finally {
    appearance.dispose();
  }
});

test('newer queries win even when older success or failure arrives last', async () => {
  for (const failOld of [false, true]) {
    const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
    const old = Promise.withResolvers<TerminalColors>(),
      recent = Promise.withResolvers<TerminalColors>();
    let calls = 0;
    appearance.connect({
      mode: () => 'dark',
      read: () => (++calls === 1 ? old.promise : recent.promise),
    });
    try {
      const first = appearance.refresh();
      await Promise.resolve();
      const second = appearance.refresh();
      await Promise.resolve();
      recent.resolve(palette('#ffffff', '#222222'));
      await second;
      const current = appearance.getSnapshot();
      if (failOld) old.reject(new Error('old failure'));
      else old.resolve(palette());
      await first;
      expect(appearance.getSnapshot()).toBe(current);
      expect(current.palette?.background).toBe('#222222');
      expect(current.status).toBe('ready');
    } finally {
      old.resolve(palette());
      recent.resolve(palette());
      appearance.dispose();
    }
  }
});

test('PNG uses a readable fallback theme without changing native screen colors', async () => {
  for (const mode of ['dark', 'light', null] as const) {
    const settings = new TerminalSettingsStore();
    const appearance = new TerminalAppearanceRuntime(settings);
    try {
      appearance.connect({ mode: () => mode, read: async () => { throw new Error('no RGB'); } });
      const { palette: png } = await appearance.capturePngPalette();
      const theme = CHARDESK_CONTENT_THEMES[mode ?? 'light'];
      expect(png.color).toBe(theme.foreground);
      expect(png.background).toBe(theme.background);
      expect(png.resolveColor?.('role:strong', 'foreground')).toBe(theme.accent);
      expect(appearance.getSnapshot().colors.foreground.intent).toBe('default');
      expect(appearance.getSnapshot().artifactPalette).toBeNull();
    } finally {
      appearance.dispose();
    }
  }
});

test('query failure, missing RGB and disposal keep native drawing available without stale publication', async () => {
  const settings = new TerminalSettingsStore(),
    appearance = new TerminalAppearanceRuntime(settings);
  let calls = 0;
  const detach = appearance.connect({
    mode: () => null,
    read: async () => {
      if (++calls === 1) throw new Error('query failed');
      return { ...palette(), defaultBackground: null };
    },
  });
  await appearance.refresh();
  expect(appearance.getSnapshot().error).toBe('query failed');
  expect(appearance.getSnapshot().colors.foreground.intent).toBe('default');
  await appearance.ensurePalette();
  expect(appearance.getSnapshot().palette).toBeNull();
  expect(appearance.getSnapshot().mode).toBe('unknown');
  detach();
  const late = Promise.withResolvers<TerminalColors>();
  appearance.connect({ mode: () => 'dark', read: () => late.promise });
  const request = appearance.refresh();
  await Promise.resolve();
  appearance.dispose();
  const last = appearance.getSnapshot();
  late.resolve(palette());
  await request;
  settings.set('cursorStyle', 'line');
  expect(appearance.getSnapshot()).toBe(last);
});

test('OpenTUI palette/theme/focus events, Settings refresh and every overlay use the same runtime', async () => {
  const setup = await createTestRenderer({ width: 90, height: 26, kittyKeyboard: true });
  const model = new TerminalCanvas('A🦀\x1b[38;2;201;70;30mB\x1b[0m');
  const surface = new CanvasSurface(setup.renderer, model, 'appearance-test');
  setup.renderer.root.add(surface);
  const detach = attachControls(surface, () => {});
  let queries = 0,
    current = palette();
  setup.renderer.getPalette = async () => {
    queries++;
    return current;
  };
  surface.setTool('edit');
  model.viewport = { ...model.viewport, x: 0, y: 0 };
  await setup.renderOnce();
  model.commands.selectAll();
  const content = model.plane.materialize(),
    selection = structuredClone(model.selection),
    version = model.version;
  try {
    setup.renderer.emit('focus');
    await setup.waitFor(() => surface.appearance.getSnapshot().status === 'ready');
    expect(queries).toBe(1);
    current = palette('#ffffff', '#222222');
    setup.renderer.emit('theme_mode', 'dark');
    await setup.waitFor(() => surface.appearance.getSnapshot().palette?.background === '#222222');
    expect(queries).toBe(2);
    const newer = palette('#101010', '#fafafa');
    setup.renderer.emit('palette', newer);
    expect(surface.appearance.getSnapshot().palette?.background).toBe('#fafafa');
    surface.settings.set('selectionColor', 6);
    surface.contextMenu!.open();
    await setup.renderOnce();
    const menu = surface.contextMenu!.layout;
    setup.renderer.currentRenderBuffer.withBuffers((cells) => {
      const index = (menu.y + 1) * cells.width + menu.x + 2;
      const bg = RGBA.fromArray(cells.bg.slice(index * 4, index * 4 + 4));
      expect(bg.intent).toBe('indexed');
      expect(bg.slot).toBe(6);
    });
    surface.contextMenu!.close();
    surface.activateDock('settings');
    const refresh = surface.panel!.items.indexOf('Refresh terminal colors');
    surface.panel!.onPick!(refresh);
    await setup.waitFor(() => queries === 3 && surface.appearance.getSnapshot().status === 'ready');
    expect(model.plane.materialize()).toEqual(content);
    expect(model.selection).toEqual(selection);
    expect(model.version).toBe(version);
    expect(model.canUndo).toBe(false);
    expect(model.dirty).toBe(false);
  } finally {
    detach();
    const calls = queries;
    await setup.dispose();
    setup.renderer.emit('focus');
    expect(queries).toBe(calls);
    model.dispose();
  }
});

test('native default text follows themes while literal colors and wide selection coverage survive', async () => {
  const setup = await createTestRenderer({ width: 70, height: 22 });
  const model = new TerminalCanvas('A🦀\x1b[38;2;201;70;30mB\x1b[0m');
  const surface = new CanvasSurface(setup.renderer, model, 'native-colors');
  setup.renderer.root.add(surface);
  try {
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    for (const colors of [palette(), palette('#111111', '#ffffff')]) {
      setup.renderer.emit('palette', colors);
      await setup.renderOnce();
      setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const at = CANVAS_TOP * cells.width;
        expect(RGBA.fromArray(cells.fg.slice(at * 4, at * 4 + 4)).intent).toBe('default');
        const explicit = RGBA.fromArray(cells.fg.slice((at + 3) * 4, (at + 4) * 4));
        expect(explicit.intent).toBe('rgb');
        expect(explicit.toInts().slice(0, 3)).toEqual([201, 70, 30]);
      });
    }
    surface.setTool('edit');
    model.commands.selectAll();
    await setup.renderOnce();
    setup.renderer.currentRenderBuffer.withBuffers((cells) => {
      for (const x of [0, 1, 2, 3]) {
        const at = CANVAS_TOP * cells.width + x;
        const bg = RGBA.fromArray(cells.bg.slice(at * 4, at * 4 + 4));
        expect(bg.slot).toBe(surface.colors.selection.slot);
        expect(bg.intent).toBe('indexed');
      }
    });
    expect(model.canUndo).toBe(false);
  } finally {
    await setup.dispose();
    model.dispose();
  }
});

test('new Markdown uses one captured terminal palette and leaves inherited prose and authored colors intact', async () => {
  const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
  appearance.acceptPalette(palette(), 'dark');
  let captures = 0;
  const model = new TerminalCanvas('', {
    prepareText: createTextPreparation('markdown', async () => {
      captures++;
      return appearance.getSnapshot();
    }),
  });
  try {
    await paste(
      model,
      'plain [link](https://example.com)\n\n```typescript\nconst value = "hi";\n```'
    );
    expect(captures).toBe(1);
    expect(model.plane.get({ x: 0, y: 0 })?.color).toBe('#000000');
    const cells = [...model.plane.materialize().values()];
    expect([...new Set(cells.map((cell) => cell.color.toLowerCase()))]).toContain('#4466aa');
    const before = model.plane.materialize();
    appearance.acceptPalette(palette('#111111', '#ffffff'), 'light');
    expect(model.plane.materialize()).toEqual(before);
    model.commands.pointAt({ x: 0, y: 15 });
    const literal = createTextPreparation('ansi', () => {
      throw new Error('ANSI should not query appearance');
    });
    const other = new TerminalCanvas('', { prepareText: literal });
    try {
      await paste(other, '\x1b[38;2;201;70;30mX\x1b[0m');
      expect(other.plane.get({ x: 0, y: 0 })?.color).toBe('#c9461e');
    } finally {
      other.dispose();
    }
  } finally {
    model.dispose();
    appearance.dispose();
  }
});

test('unavailable RGB gives Markdown inherited colors, attributes and a diagnostic', async () => {
  const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
  const model = new TerminalCanvas('', {
    prepareText: createTextPreparation('markdown', () => appearance.capture()),
  });
  try {
    await paste(model, '**bold**\n\n```typescript\nconst value = 1;\n```');
    const cells = [...model.plane.materialize().values()];
    expect(cells.every((cell) => cell.color === '#000000' && !cell.bgColor)).toBe(true);
    expect(cells.some((cell) => cell.attrs?.bold)).toBe(true);
    expect(
      model
        .getSnapshot()
        .pasteDiagnostics.some((item) => item.code === 'terminal-colors-unavailable')
    ).toBe(true);
  } finally {
    model.dispose();
    appearance.dispose();
  }
});

test('template tokens use the captured terminal palette and identity templates retain literal colors', () => {
  const appearance = new TerminalAppearanceRuntime(new TerminalSettingsStore());
  try {
    const inherited = appearance.materializeTemplate('button');
    expect(inherited.source.get({ x: 0, y: 0 })).toMatchObject({ color: '#000000' });
    expect(inherited.source.get({ x: 0, y: 0 })?.bgColor).toBeUndefined();
    appearance.acceptPalette(palette(), 'dark');
    expect(appearance.materializeTemplate('button').source.get({ x: 0, y: 0 })).toMatchObject({
      color: '#eeeeee',
      bgColor: '#111111',
    });
    const identity = appearance.materializeTemplate('spotify').rows;
    appearance.acceptPalette(palette('#111111', '#ffffff'), 'light');
    expect(appearance.materializeTemplate('spotify').rows).toEqual(identity);
  } finally {
    appearance.dispose();
  }
});

test('OpenTUI recolors Light Markdown and pastes again using the new theme', async () => {
  const settings = new TerminalSettingsStore();
  const appearance = new TerminalAppearanceRuntime(settings);
  const setup = await createTestRenderer({ width: 70, height: 22 });
  const model = new TerminalCanvas('', {
    prepareText: (...args) =>
      createTextPreparation('markdown', () => appearance.capture(), settings.renderProfile)(...args),
  });
  const surface = new CanvasSurface(setup.renderer, model, 'semantic-colors', 'darwin', false, undefined, settings, appearance);
  setup.renderer.root.add(surface);
  try {
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    appearance.acceptPalette(palette('#111111', '#ffffff'), 'light');
    const source = 'Survey **stars**\n\n```python\nfor star in stars:\n    print(star)\n```';
    await paste(model, source);
    model.commands.pointAt({ x: 40, y: 0 });
    const original = model.plane.materialize();
    const code = [...original].find(([, cell]) => cell.foregroundRef?.includes('keyword.control'));
    expect(code).toBeDefined();
    const [x, y] = code![0].split(',').map(Number);
    const pixel = (x: number, y: number) => {
      let color: number[] = [];
      setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const at = (CANVAS_TOP + y) * cells.width + x;
        color = RGBA.fromArray(cells.fg.slice(at * 4, at * 4 + 4)).toInts().slice(0, 3);
      });
      return color;
    };
    model.apply({ rows: [{ y: 0, erase: [], spans: [{ x: 25, text: 'Z', color: '#ca4832' }] }] });
    model.markSaved();
    await setup.renderOnce();
    const light = pixel(x!, y!);
    settings.setRenderProfile({ ...settings.renderProfile, canvasTheme: { kind: 'builtin', id: 'catppuccin-mocha' } });
    await appearance.capture();
    await setup.renderOnce();
    expect(pixel(x!, y!)).not.toEqual(light);
    expect(pixel(0, 0)).toEqual([205, 214, 244]);
    expect(pixel(25, 0)).toEqual([202, 72, 50]);
    expect(model.plane.get({ x: x!, y: y! })).toEqual(code![1]);
    expect(model.dirty).toBe(false);
    model.cursor = { x: 0, y: 10 };
    await paste(model, source);
    model.commands.pointAt({ x: 40, y: 0 });
    await setup.renderOnce();
    expect(pixel(0, 10)).toEqual([205, 214, 244]);
  } finally {
    await setup.dispose();
    appearance.dispose();
    model.dispose();
  }
});

test('manual and Markdown attributes share theme overrides and native terminal fallbacks', async () => {
  const settings = new TerminalSettingsStore();
  settings.setRenderProfile({ canvasTheme: { kind: 'builtin', id: 'catppuccin-latte' } });
  const appearance = new TerminalAppearanceRuntime(settings);
  const setup = await createTestRenderer({ width: 70, height: 22 });
  const model = new TerminalCanvas('', {
    prepareText: (...args) =>
      createTextPreparation('markdown', () => appearance.capture(), settings.renderProfile)(...args),
  });
  const surface = new CanvasSurface(setup.renderer, model, 'native-foreground', 'darwin', false, undefined, settings, appearance);
  setup.renderer.root.add(surface);
  try {
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    await appearance.capture();
    expect(appearance.getSnapshot().palette).toBeNull();
    await paste(model, 'Text **bold** *italic*');
    model.apply({ rows: [{ y: 0, erase: [], spans: [{ x: 18, text: 'AB', color: '#000000' }] }] });
    model.commands.pointAt({ x: 18, y: 0 });
    model.commands.style({ kind: 'attributes', attributes: { bold: true } });
    model.commands.pointAt({ x: 19, y: 0 });
    model.commands.style({ kind: 'attributes', attributes: { italic: true } });
    model.apply({ rows: [{ y: 0, erase: [], spans: [{ x: 20, text: 'X', color: '#ca4832' }] }] });
    model.commands.pointAt({ x: 40, y: 0 });
    const saved = model.plane.materialize();
    const colorAt = (x: number) => {
      let ink!: RGBA;
      setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const offset = (CANVAS_TOP * cells.width + x) * 4;
        ink = RGBA.fromArray(cells.fg.slice(offset, offset + 4));
      });
      return ink;
    };
    expect(saved.get('0,0')).toMatchObject({ color: '#4c4f69', foregroundRef: 'role:foreground' });
    await setup.renderOnce();
    expect(colorAt(0).toInts().slice(0, 3)).toEqual([76, 79, 105]);
    expect(colorAt(18)).toEqual(colorAt(5));
    expect(colorAt(19)).toEqual(colorAt(10));

    const { features } = normalizeCharDeskTextRenderProfile({ features: {
      'markdown.strong': { colorOverrides: { foreground: '#aa0055' } },
      'markdown.emphasis': { colorOverrides: { foreground: '#009966' } },
    } });
    settings.setRenderProfile({ features });
    await appearance.capture();
    await setup.renderOnce();
    expect(colorAt(18)).toEqual(colorAt(5));
    expect(colorAt(18).toInts().slice(0, 3)).toEqual([170, 0, 85]);
    expect(colorAt(19)).toEqual(colorAt(10));
    expect(colorAt(19).toInts().slice(0, 3)).toEqual([0, 153, 102]);

    settings.setRenderProfile({ canvasTheme: { kind: 'auto' } });
    await appearance.capture();
    await setup.renderOnce();
    expect(colorAt(0).intent).toBe('default');
    expect(colorAt(18).toInts().slice(0, 3)).toEqual([170, 0, 85]);
    settings.setRenderProfile({ features: {} });
    await appearance.capture();
    await setup.renderOnce();
    expect(colorAt(5)).toEqual(RGBA.fromIndex(4));
    expect(colorAt(18)).toEqual(RGBA.fromIndex(4));
    expect(colorAt(20).toInts().slice(0, 3)).toEqual([202, 72, 50]);
    expect(model.plane.materialize()).toEqual(saved);

    model.commands.pointAt({ x: 5, y: 0 });
    model.commands.style({ kind: 'attributes', attributes: { bold: false } });
    model.commands.pointAt({ x: 40, y: 0 });
    await setup.renderOnce();
    expect(colorAt(5)).toEqual(colorAt(0));

    model.cursor = { x: 25, y: 0 };
    await paste(model, '**new**');
    model.commands.pointAt({ x: 40, y: 0 });
    await setup.renderOnce();
    expect(colorAt(25)).toEqual(RGBA.fromIndex(4));
  } finally {
    await setup.dispose();
    appearance.dispose();
    model.dispose();
  }
});

test('one theme paints the header, canvas, footer and dialogs, and Automatic restores native colors', async () => {
  const setup = await createTestRenderer({ width: 90, height: 26 });
  const settings = new TerminalSettingsStore();
  const appearance = new TerminalAppearanceRuntime(settings);
  const model = new TerminalCanvas('A\x1b[38;2;201;70;30mB\x1b[0m');
  const surface = new CanvasSurface(setup.renderer, model, 'global-theme', 'darwin', false, undefined, settings, appearance);
  setup.renderer.root.add(surface);
  const detach = attachControls(surface, () => {});
  const sample = (x: number, y: number) => {
    let value!: { foreground: RGBA; background: RGBA };
    setup.renderer.currentRenderBuffer.withBuffers((cells) => {
      const offset = (y * cells.width + x) * 4;
      value = {
        foreground: RGBA.fromArray(cells.fg.slice(offset, offset + 4)),
        background: RGBA.fromArray(cells.bg.slice(offset, offset + 4)),
      };
    });
    return value;
  };
  try {
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    appearance.acceptPalette(palette('#111111', '#ffffff'), 'light');
    model.commands.pointAt({ x: 22, y: 3 });
    const version = model.version;
    for (const [id, foreground, background, mode] of [
      ['dracula', '#f8f8f2', '#282a36', 'dark'],
      ['catppuccin-latte', '#4c4f69', '#eff1f5', 'light'],
    ] as const) {
      settings.setRenderProfile({ canvasTheme: { kind: 'builtin', id } });
      const active = await appearance.capture();
      expect(active.themeMode).toBe(mode);
      expect(active.palette?.background).toBe('#ffffff');
      const bg = RGBA.fromHex(background).toInts();
      await setup.renderOnce();
      for (const y of [0, CANVAS_TOP, surface.footerBounds.y])
        expect(sample(89, y).background.toInts()).toEqual(bg);
      expect(sample(0, CANVAS_TOP).foreground.toInts()).toEqual(RGBA.fromHex(foreground).toInts());
      expect(sample(1, CANVAS_TOP).foreground.toInts().slice(0, 3)).toEqual([201, 70, 30]);
      surface.activateDock('settings');
      await setup.renderOnce();
      const modal = surface.panelLayout;
      expect(sample(modal.x + 1, modal.y).background.toInts()).toEqual(bg);
      surface.panel!.onClose?.();
    }
    settings.setRenderProfile({ canvasTheme: { kind: 'auto' } });
    await appearance.capture();
    await setup.renderOnce();
    expect(sample(89, 0).background.intent).toBe('default');
    expect(sample(89, surface.footerBounds.y).background.intent).toBe('default');
    expect(model.version).toBe(version);
  } finally {
    detach();
    await setup.dispose();
    appearance.dispose();
    model.dispose();
  }
});

test('the canvas cursor and range remain visible on cells matching their theme colors', async () => {
  const settings = new TerminalSettingsStore();
  settings.setRenderProfile({ canvasTheme: { kind: 'builtin', id: 'catppuccin-mocha' } });
  const appearance = new TerminalAppearanceRuntime(settings);
  const setup = await createTestRenderer({ width: 70, height: 22 });
  const model = new TerminalCanvas('\x1b[48;2;132;137;161m界\x1b[0m\x1b[38;2;86;89;109mQ\x1b[0m');
  const surface = new CanvasSurface(setup.renderer, model, 'contrast', 'darwin', false, undefined, settings, appearance);
  setup.renderer.root.add(surface);
  const detach = attachControls(surface, () => {});
  try {
    model.viewport = { ...model.viewport, x: 0, y: 0 };
    surface.setTool('edit');
    model.commands.pointAt({ x: 1, y: 0 });
    model.commands.beginInsert();
    await appearance.capture();
    await setup.renderOnce();
    const cursor = setup.renderer.getCursorState();
    expect(cursor.visible).toBe(true);
    expect(cursor.color.toInts().slice(0, 3)).not.toEqual([132, 137, 161]);
    surface.activateDock('settings');
    await setup.renderOnce();
    expect(setup.renderer.getCursorState().visible).toBe(false);
    surface.panel!.onClose?.();

    const original = model.plane.materialize();
    model.commands.selectAll();
    surface.searchHighlights = [{ x: 2, y: 0, width: 1, height: 1 }];
    await setup.renderOnce();
    setup.renderer.currentRenderBuffer.withBuffers((cells) => {
      const at = CANVAS_TOP * cells.width + 2;
      const bg = RGBA.fromArray(cells.bg.slice(at * 4, at * 4 + 4));
      const fg = RGBA.fromArray(cells.fg.slice(at * 4, at * 4 + 4));
      expect(bg.toInts().slice(0, 3)).toEqual([86, 89, 109]);
      expect(fg.toInts().slice(0, 3)).not.toEqual([86, 89, 109]);
      expect(cells.attributes[at]! & createTextAttributes({ underline: true })).toBeTruthy();
    });
    expect(model.plane.materialize()).toEqual(original);
    expect(setup.renderer.getCursorState().visible).toBe(false);
  } finally {
    detach();
    await setup.dispose();
    appearance.dispose();
    model.dispose();
  }
});
