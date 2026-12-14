import { expect, test } from 'bun:test';
import { createTextAttributes, RGBA } from '@opentui/core';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAppPaths } from './appPaths.ts';
import { LocalSessions } from './sessions.ts';
import { TerminalWorkspace } from './workspace.ts';
import { CanvasSurface } from './surface.ts';
import { attachControls } from './controller.ts';

async function until(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out');
    await Bun.sleep(2);
  }
}
async function fixture(platform: NodeJS.Platform = 'darwin', replay?: CanvasSurface['replay']) {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-session-ui-'));
  const sessions = await LocalSessions.open(
    resolveAppPaths({ environment: { CHARDESK_HOME: root } })
  );
  const workspace = TerminalWorkspace.empty();
  await sessions.attach(workspace);
  const clock = new ManualClock();
  const setup = await createTestRenderer({
    width: 110,
    height: 34,
    kittyKeyboard: true,
    screenMode: 'alternate-screen',
    clock,
  });
  const surface = new CanvasSurface(setup.renderer, workspace.model, '', platform);
  surface.replay = replay;
  setup.renderer.root.add(surface);
  let quits = 0;
  const detach = attachControls(
    surface,
    () => {
      quits++;
    },
    undefined,
    workspace,
    sessions
  );
  await setup.renderOnce();
  return {
    sessions,
    workspace,
    setup,
    surface,
    get quits() {
      return quits;
    },
    primary(key: string) {
      setup.mockInput.pressKey(key, { super: true });
    },
    escape() {
      setup.mockInput.pressEscape();
      clock.advance(40);
    },
    async dispose() {
      detach();
      await setup.dispose();
      await sessions.dispose();
      workspace.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('Replay shortcuts share the keymap across Canvas, Timeline and Records', async () => {
  let timeline = false;
  let seeks = 0;
  const timelineKeys: string[] = [];
  let playback = 0;
  const host: { surface?: CanvasSurface } = {};
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => { timeline = !timeline; },
    timelineOpen: () => timeline,
    ownsInput: () => timeline && !host.surface?.panel,
    togglePlayback: () => { playback++; },
    commands: {
      Right: () => { seeks++; },
      'extend-Right': () => { timelineKeys.push('pan'); },
      'replay-start': () => { timelineKeys.push('start'); },
      'replay-end': () => { timelineKeys.push('end'); },
    },
    sessions: {
      list: () => [{ id: '1', title: 'record', revision: '1' }],
      active: () => undefined,
      open: async () => {},
      manage: async () => {},
    },
  });
  host.surface = f.surface;
  try {
    const input = f.setup.mockInput;
    f.surface.setTool('hand');
    expect(f.surface.shortcuts.quit.keys).toEqual(['Ctrl+Q']);
    input.pressKey('q');
    expect(f.quits).toBe(0);
    input.pressKey('t');
    expect(timeline).toBe(true);
    input.pressKey('\x1b[C');
    expect(seeks).toBe(1);
    input.pressKey('\x1b[1;2C');
    input.pressKey('\x1b[H');
    input.pressKey('\x1b[F');
    expect(timelineKeys).toEqual(['pan', 'start', 'end']);
    input.pressKey('q');
    expect(f.quits).toBe(0);
    input.pressKey('r');
    expect(f.surface.panel?.title).toBe('Records');
    input.pressKey('\x1b[H');
    input.pressKey('\x1b[F');
    expect(timelineKeys).toEqual(['pan', 'start', 'end']);
    input.pressKey('r');
    input.pressKey('t');
    expect(f.surface.panel?.input).toBe('rt');
    expect(timeline).toBe(true);
    input.pressKey('p', { ctrl: true });
    expect(playback).toBe(1);
    f.escape();
    expect(f.surface.panel).toBeNull();
    f.surface.model.editor.keymap.setUserBindings('terminal.replay-end', [['F7']]);
    input.pressKey('\x1b[18~');
    expect(timelineKeys).toEqual(['pan', 'start', 'end', 'end']);
    f.surface.model.editor.keymap.setUserBindings('terminal.documents', [['F3']]);
    f.surface.model.editor.keymap.setUserBindings('terminal.record-archive', [['F6']]);
    input.pressKey('r');
    expect(f.surface.panel).toBeNull();
    input.pressKey('\x1bOR');
    expect(f.surface.panel?.title).toBe('Records');
    expect(f.surface.panel?.hint).toContain('F6 archive');
    input.pressKey('\x1bOP');
    expect(f.surface.panel?.title).toBe('Shortcuts');
    input.pressTab();
    input.pressTab();
    const panel = f.surface.panel!;
    expect(panel.itemHints?.[panel.items.indexOf('Open Records')]).toBe('F3');
    input.pressKey('q', { ctrl: true });
    expect(f.quits).toBe(1);
  } finally {
    await f.dispose();
  }
});

test('Records and Settings reverse the active tab independently of the Canvas selection color', async () => {
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: () => [],
      active: () => undefined,
      open: async () => {},
      manage: async () => {},
    },
  });
  try {
    const inverse = createTextAttributes({ inverse: true });
    for (const dock of ['documents', 'settings'] as const) {
      f.surface.activateDock(dock);
      for (const [id, foreground, background, selection] of [
        ['dracula', '#f8f8f2', '#282a36', 4],
        ['catppuccin-latte', '#4c4f69', '#eff1f5', 6],
        [null, null, null, 8],
      ] as const) {
        f.surface.settings.set('selectionColor', selection);
        f.surface.settings.setRenderProfile({ canvasTheme: id ? { kind: 'builtin', id } : { kind: 'auto' } });
        await f.surface.appearance.capture();
        await f.setup.renderOnce();
        const panel = f.surface.panel!;
        const tabs = f.surface.panelTabControls;
        expect(tabs.length).toBeGreaterThan(1);
        f.setup.renderer.currentRenderBuffer.withBuffers((cells) => {
          for (const tab of tabs) {
            const at = tab.y * cells.width + tab.x + 1;
            expect(cells.attributes[at]! & inverse).toBe(tab.index === panel.selectedTab ? inverse : 0);
            const fg = RGBA.fromArray(cells.fg.slice(at * 4, at * 4 + 4));
            const bg = RGBA.fromArray(cells.bg.slice(at * 4, at * 4 + 4));
            if (foreground && background) {
              expect(fg.toInts()).toEqual(RGBA.fromHex(foreground).toInts());
              expect(bg.toInts()).toEqual(RGBA.fromHex(background).toInts());
            } else {
              expect(fg.intent).toBe('default');
              expect(bg.intent).toBe('default');
            }
          }
        });
        const nextTab = (panel.selectedTab! + 1) % panel.tabs!.length;
        f.setup.mockInput.pressTab();
        expect(f.surface.panel?.selectedTab).toBe(nextTab);
      }
      f.escape();
    }
  } finally {
    await f.dispose();
  }
});

test('Records shows LIVE in the right column using the theme red for both selected and resting rows', async () => {
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: () => [
        { id: '1', title: 'Brief', revision: '1', live: 'live' },
        { id: '2', title: 'Long recording title '.repeat(6), revision: '2', live: 'live' },
      ],
      active: () => undefined,
      open: async () => {},
      manage: async () => {},
    },
  });
  try {
    f.surface.activateDock('documents');
    await f.setup.renderOnce();
    const layout = f.surface.panelLayout;
    const x = layout.x + layout.width - 2 - 'LIVE'.length;
    const rows = f.setup.captureCharFrame().split('\n');
    for (const y of [layout.itemsY, layout.itemsY + 1]) {
      expect(rows[y]?.slice(x, x + 4)).toBe('LIVE');
      f.setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const offset = (y * cells.width + x) * 4;
        expect(RGBA.fromArray(cells.fg.slice(offset, offset + 4)).toInts())
          .toEqual(f.surface.colors.danger.toInts());
      });
    }
  } finally {
    await f.dispose();
  }
});

test('Records offers keep and delete for interrupted recordings while protecting live ones', async () => {
  const managed: string[] = [];
  let live: 'live' | 'interrupted' | undefined = 'live';
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: () => [{ id: '1', title: 'record', revision: '1', live }],
      active: () => '1',
      open: async () => {},
      manage: async (_record, action) => {
        managed.push(action);
        if (action === 'finish') live = undefined;
      },
    },
  });
  try {
    f.surface.activateDock('documents');
    f.setup.mockInput.pressKey('F4');
    f.setup.mockInput.pressKey('\x7f');
    expect(managed).toEqual([]);
    expect(f.surface.panelFooterControls).toEqual([]);
    live = 'interrupted';
    f.surface.panel!.onInput?.('');
    expect(f.surface.panelFooterControls.map(({ label }) => label)).toEqual(['[ Keep recorded content ]']);
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.title).toBe('Delete record?');
    f.escape();
    expect(f.surface.panel?.hint).toContain('F4 keep');
    f.setup.mockInput.pressKey('F4');
    await until(() => managed.length === 1 && !f.surface.panel?.busy);
    expect(managed).toEqual(['finish']);
    expect(f.surface.panel?.title).toBe('Records');
    expect(f.surface.panelFooterControls).toEqual([]);
  } finally {
    await f.dispose();
  }
});

test('Records has keyboard actions and Mac Delete preserves normal filter editing', async () => {
  const managed: string[] = [];
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: (query) => 'record'.startsWith(query) ? [{ id: '1', title: 'record', revision: '1' }] : [],
      active: () => undefined,
      open: async () => {},
      manage: async (_record, action) => { managed.push(action); },
    },
  });
  try {
    f.surface.activateDock('documents');
    expect(f.surface.panel?.title).toBe('Records');
    expect(f.surface.panelFooterControls).toEqual([]);
    expect(f.surface.panel?.hint).toContain('⌫ delete');
    f.setup.mockInput.pressKey('r');
    expect(f.surface.panel?.input).toBe('r');
    f.setup.mockInput.pressKey('\x1b[3~');
    expect(f.surface.panel?.title).toBe('Delete record?');
    f.setup.mockInput.pressEnter();
    expect(f.surface.panel?.input).toBe('r');
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.input).toBe('');
    expect(f.surface.panel?.title).toBe('Records');
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.title).toBe('Delete record?');
    expect(f.surface.panel?.selected).toBe(1);
    expect(managed).toEqual([]);
  } finally {
    await f.dispose();
  }
});

test('Records stays open after switching and keeps a neighboring row after archive or delete', async () => {
  const records = ['record a', 'record b', 'record c', 'record d'].map((id) => ({
    id, title: id, revision: '1', archived: false,
  }));
  let active = 'record a';
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: (query, archived) => records.filter((record) => record.archived === archived && record.title.includes(query)),
      active: () => active,
      open: async (id) => { active = id; },
      manage: async (selection, action) => {
        const index = records.findIndex(({ id }) => id === selection.id);
        if (action === 'delete') records.splice(index, 1);
        else records[index]!.archived = action === 'archive';
      },
    },
  });
  try {
    f.surface.activateDock('documents');
    await f.setup.mockInput.typeText('record', 0);
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.activeItem === 1 && !f.surface.panel.busy);
    expect(f.surface.panel).toMatchObject({ title: 'Records', input: 'record', selected: 1 });
    f.setup.mockInput.pressKey('F4');
    await until(() => f.surface.panel?.items.length === 3);
    expect(f.surface.panel).toMatchObject({ input: 'record', selected: 1, items: ['record a', 'record c', 'record d'] });
    f.setup.mockInput.pressArrow('down');
    f.setup.mockInput.pressKey('\x1b[3~');
    expect(f.surface.panel?.title).toBe('Delete record d?');
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Records');
    expect(f.surface.panel).toMatchObject({ input: 'record', selected: 1, items: ['record a', 'record c'] });
    expect(active).toBe('record b');
  } finally {
    await f.dispose();
  }
});

test('deleting the active recording opens the nearest filtered record and stops when no results remain', async () => {
  const records = ['other', 'run a', 'run b'].map((id) => ({ id, title: id, revision: '1' }));
  const opened: string[] = [];
  let active: string | undefined = 'run a';
  const f = await fixture('darwin', {
    frame: () => ({ regions: [], labels: [], presentations: [] }),
    toggleTimeline: () => {},
    timelineOpen: () => false,
    ownsInput: () => false,
    sessions: {
      list: (query) => records.filter((record) => record.title.includes(query)),
      active: () => active,
      open: async (id) => { opened.push(id); active = id; },
      manage: async (record) => {
        records.splice(records.findIndex(({ id }) => id === record.id), 1);
        if (active === record.id) active = undefined;
      },
    },
  });
  try {
    f.surface.activateDock('documents');
    await f.setup.mockInput.typeText('run', 0);
    f.setup.mockInput.pressKey('\x1b[3~');
    expect(f.surface.panel?.title).toBe('Delete run a?');
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Records' && f.surface.panel.activeItem === 0 && !f.surface.panel.busy);
    expect(f.surface.panel).toMatchObject({ input: 'run', selected: 0, items: ['run b'] });
    expect(opened).toEqual(['run b']);
    f.setup.mockInput.pressKey('\x1b[3~');
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Records');
    expect(f.surface.panel).toMatchObject({ input: 'run', items: [], activeItem: -1 });
    expect(active).toBeUndefined();
    expect(opened).toEqual(['run b']);
  } finally {
    await f.dispose();
  }
});

test('Canvas keeps the nearest row after archiving and removing an item', async () => {
  const f = await fixture();
  try {
    for (const name of ['First', 'Second', 'Third', 'Fourth']) await f.sessions.create(name);
    f.surface.activateDock('documents');
    const panel = f.surface.panel!;
    const order = [...panel.items];
    panel.selected = 1;
    f.setup.mockInput.pressKey('a');
    await until(() => f.surface.panel?.items.length === 3);
    expect(f.surface.panel).toMatchObject({ selected: 1, items: [order[0], order[2], order[3]] });
    f.surface.panel!.selected = 2;
    f.setup.mockInput.pressKey('\x7f');
    await until(() => f.surface.panel?.items.includes('Yes') === true);
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Canvas');
    expect(f.surface.panel).toMatchObject({ selected: 1, items: [order[0], order[2]] });
  } finally {
    await f.dispose();
  }
});

for (const [name, sequence, platform] of [
  ['Mac Delete', '\x7f', 'darwin'],
  ['legacy Backspace', '\x08', 'darwin'],
  ['Kitty Backspace', '\x1b[127;1u', 'darwin'],
  ['Windows Delete', '\x1b[3~', 'win32'],
] as const) {
  test(`${name} opens removal for both open and closed sessions without changing content`, async () => {
    const f = await fixture(platform);
    const { readOptional } = await import('./document.ts');
    try {
      const file = await f.sessions.create('Working');
      const record = f.sessions.forFile(file)!;
      f.workspace.model.commands.insert('Keep 🦀');
      f.surface.activateDock('documents');
      f.setup.mockInput.pressKey(sequence);
      await until(() => Boolean(f.surface.panel?.items.includes('Yes')));
      expect(f.workspace.files).toEqual([file]);
      expect(f.sessions.catalog.get(record.id)).not.toBeNull();
      f.setup.mockInput.pressEnter();
      expect(f.surface.panel?.hint).toContain(platform === 'darwin' ? '⌫ remove' : 'Del remove');
      await f.sessions.close(file);
      f.setup.mockInput.pressKey(sequence);
      await until(() => Boolean(f.surface.panel?.items.includes('Yes')));
      expect(f.workspace.files).toHaveLength(0);
      expect(f.sessions.catalog.get(record.id)).not.toBeNull();
      expect(await readOptional(file.path)).toContain('Keep');
      expect(f.quits).toBe(0);
      f.escape();
      await f.sessions.open(record.id);
      expect(f.workspace.model.plane.get({ x: 5, y: 0 })?.char).toBe('🦀');
    } finally {
      await f.dispose();
    }
  });
}

test('Backspace edits session names and modified deletion keys cannot remove a session', async () => {
  const f = await fixture();
  try {
    const file = await f.sessions.create('Working');
    f.surface.activateDock('documents');
    f.setup.mockInput.pressKey('\x1b[127;5u');
    expect(f.surface.panel?.title).toBe('Canvas');
    expect(f.workspace.files).toEqual([file]);
    f.setup.mockInput.pressKey('r');
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.input).toBe('');
    await f.setup.mockInput.typeText('New界', 0);
    f.setup.mockInput.pressKey('👩‍💻');
    expect(f.surface.panel?.input).toBe('New界👩‍💻');
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.input).toBe('New界');
    f.setup.mockInput.pressKey('\x7f');
    expect(f.surface.panel?.input).toBe('New');
    expect(f.workspace.files).toEqual([file]);
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Canvas');
    expect(f.surface.panel?.items[0]).toContain('New');
  } finally {
    await f.dispose();
  }
});

test('empty workspace blocks canvas edits but exposes sessions and creates a durable canvas without a path prompt', async () => {
  const f = await fixture();
  try {
    expect(f.surface.hasDocument).toBe(false);
    f.surface.activateDock('edit');
    await f.setup.mockInput.typeText('ghost', 0);
    await f.setup.mockInput.pasteBracketedText('ghost paste');
    f.primary('z');
    await f.setup.mockMouse.click(8, 8);
    expect(f.workspace.model.plane.materialize().size).toBe(0);
    expect(f.workspace.model.canUndo).toBe(false);
    f.surface.activateDock('documents');
    expect(f.surface.panel?.items).toEqual([]);
    expect(f.surface.panelFooterControls.map((control) => control.id)).toEqual(['new', 'open']);
    f.setup.mockInput.pressEnter();
    expect(f.workspace.files).toHaveLength(0);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('Canvas');
    f.escape();
    f.primary('n');
    expect(f.surface.panel?.title).toBe('New canvas');
    expect(f.surface.panel?.dialog).toBe(true);
    expect(f.surface.panel?.input).toBeUndefined();
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    expect(f.surface.hasDocument).toBe(true);
    expect(f.sessions.list()[0]?.status).toBe('ready');
    f.primary('w');
    await until(() => f.workspace.files.length === 0 && f.surface.panel?.title === 'Canvas');
    expect(f.quits).toBe(0);
    expect(f.surface.hasDocument).toBe(false);
    expect(f.sessions.list()).toHaveLength(1);
    f.setup.mockInput.pressEnter();
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
  } finally {
    await f.dispose();
  }
});

test('session panel renames, duplicates unsaved content, archives and restores through the service', async () => {
  const f = await fixture();
  try {
    f.primary('n');
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    f.workspace.model.commands.insert('Hello 🦀');
    const original = f.workspace.requireActive();
    f.surface.activateDock('documents');
    f.setup.mockInput.pressKey('r');
    expect(f.surface.panel?.dialog).toBe(true);
    await f.setup.mockInput.typeText('Project', 0);
    f.setup.mockInput.pressEnter();
    await until(() => f.surface.panel?.title === 'Canvas');
    expect(f.surface.panel?.items[0]).toContain('Project');
    f.setup.mockInput.pressKey('d');
    await until(() => f.workspace.files.length === 2 && !f.surface.panel);
    expect(f.workspace.model.plane.get({ x: 6, y: 0 })?.char).toBe('🦀');
    expect(f.workspace.requireActive().address?.documentId).not.toBe(original.address?.documentId);
    const copy = f.sessions.forFile(f.workspace.requireActive())!;
    f.surface.activateDock('documents');
    f.setup.mockInput.pressKey('a');
    await until(
      () =>
        f.sessions.list(true).length === 1 &&
        f.surface.panel?.title === 'Canvas' &&
        !f.surface.panel.busy
    );
    expect(f.workspace.files).toHaveLength(1);
    f.setup.mockInput.pressKey('F10');
    expect(f.surface.panel?.title).toBe('Canvas');
    expect(f.surface.panel?.selectedTab).toBe(1);
    expect(f.surface.panel?.items[0]).toContain('Project copy');
    f.setup.mockInput.pressEnter();
    await until(() => f.workspace.files.length === 2 && !f.surface.panel);
    expect(f.sessions.catalog.get(copy.id)?.archived).toBe(false);
  } finally {
    await f.dispose();
  }
});

test('cancelling managed creation preserves its durable record without stealing the active editor', async () => {
  const f = await fixture();
  try {
    f.primary('n');
    f.escape();
    await until(() => f.sessions.list().some((record) => record.status === 'ready'));
    await Bun.sleep(10);
    expect(f.workspace.files).toHaveLength(0);
    expect(f.surface.panel).toBeNull();
    f.surface.activateDock('documents');
    f.setup.mockInput.pressEnter();
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
  } finally {
    await f.dispose();
  }
});

test('empty session lists keep New and Open in the clickable footer at narrow widths', async () => {
  const f = await fixture();
  try {
    await f.setup.resize(32, 24);
    f.surface.activateDock('documents');
    await f.setup.renderOnce();
    expect(f.surface.panel?.items).toEqual([]);
    expect(f.setup.captureCharFrame()).toContain('No sessions');
    f.setup.mockInput.pressTab();
    await f.setup.renderOnce();
    expect(f.surface.panel?.items).toEqual([]);
    expect(f.setup.captureCharFrame()).toContain('No archived sessions');
    const open = f.surface.panelFooterControls.find((control) => control.id === 'open')!;
    expect(open.x + open.width).toBeLessThanOrEqual(32);
    const list = f.surface.panel!;
    const task = f.surface.input.lease(list)!.beginTask()!;
    await f.setup.mockMouse.click(open.x + 1, open.y);
    expect(f.surface.panel).toBe(list);
    task.finish();
    await f.setup.mockMouse.click(open.x + 1, open.y);
    expect(f.surface.panel?.title).toBe('Open document');
    expect(f.surface.panel?.input).toBe('');
    expect(f.workspace.files).toHaveLength(0);
    f.escape();
    f.surface.activateDock('documents');
    const create = f.surface.panelFooterControls.find((control) => control.id === 'new')!;
    await f.setup.mockMouse.click(create.x + 1, create.y);
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    expect(f.sessions.list()).toHaveLength(1);
    expect(f.workspace.requireActive().baselineSource).not.toBeNull();
    f.surface.activateDock('documents');
    f.setup.mockInput.pressTab();
    expect(f.surface.panel?.items).toHaveLength(1);
    expect(f.surface.panel?.items[0]).not.toContain('+ ');
  } finally {
    await f.dispose();
  }
});

test('Chinese session commands fit one footer row while errors stay inside the dialog', async () => {
  const f = await fixture();
  try {
    f.surface.settings.set('language', 'zh-CN');
    await f.setup.resize(80, 30);
    await f.sessions.create('当前画布');
    f.surface.activateDock('documents');
    await f.setup.renderOnce();
    const footer = '画布 · N 新建 · O 打开 · R 重命名 · D 复制 · A 归档 · ⌫ 移除 · F5 刷新';
    let frame = f.setup.captureCharFrame().split('\n');
    expect(frame[f.surface.footerBounds.y]?.trim().replace(/\s+Agents$/, '')).toBe(footer);
    expect(f.surface.panel?.tabs).toEqual(['画布', '已归档']);
    f.surface.panel!.error = '无法读取源文件';
    await f.setup.renderOnce();
    frame = f.setup.captureCharFrame().split('\n');
    expect(frame[f.surface.footerBounds.y]?.trim().replace(/\s+Agents$/, '')).toBe(footer);
    expect(frame.slice(f.surface.panelLayout.y, f.surface.footerBounds.y).join('\n')).toContain(
      '无法读取源文件'
    );
  } finally {
    await f.dispose();
  }
});

test('Canvas reuse the Settings dialog geometry, tabs, footer and outside dismissal without editing the canvas', async () => {
  const f = await fixture();
  try {
    const file = await f.sessions.create('Working');
    const archived = await f.sessions.createManaged('Archived canvas');
    await f.sessions.archive(archived.id, true, archived.revision);
    const model = f.workspace.model;
    model.commands.insert('Work 🦀');
    model.commands.pointAt({ x: 0, y: 0 });
    model.commands.navigate(3, 0, true);
    model.pan(12, -4);
    const content = model.plane.materialize(),
      interaction = structuredClone(model.getSnapshot().interaction),
      view = { ...model.viewport };
    f.surface.activateDock('settings');
    const settingsLayout = f.surface.panelLayout;
    f.escape();
    f.surface.activateDock('documents');
    expect(f.surface.panel?.dialog).toBe(true);
    expect(f.surface.panelLayout).toMatchObject({
      x: settingsLayout.x,
      y: settingsLayout.y,
      width: settingsLayout.width,
      height: settingsLayout.height,
    });
    await f.setup.renderOnce();
    const frame = f.setup.captureCharFrame().split('\n');
    const l = f.surface.panelLayout;
    expect(frame[l.y]?.indexOf('Canvas')).toBe(l.bodyX);
    expect(frame[l.y]).not.toContain('×');
    expect(frame.slice(l.y, l.y + l.height).join('\n')).not.toContain('Tab list');
    expect(frame[f.surface.footerBounds.y]?.trim()).toStartWith(
      'Canvas · N new · O open · R rename · D copy · A archive · ⌫ remove · F5 refresh'
    );
    const archivedTab = f.surface.panelTabControls[1]!;
    await f.setup.mockMouse.click(archivedTab.x + 1, archivedTab.y);
    expect(f.surface.panel?.selectedTab).toBe(1);
    expect(f.surface.panel?.items[0]).toBe('Archived canvas');
    expect(f.surface.statusBar.hint).toBe(
      'N new · O open · R rename · D copy · A restore · ⌫ remove · F5 refresh'
    );
    f.setup.mockInput.pressTab({ shift: true });
    expect(f.surface.panel?.selectedTab).toBe(0);
    expect(f.surface.panel?.items[0]).toContain('Working');
    await f.setup.mockInput.pasteBracketedText('must not edit');
    await f.setup.renderOnce();
    await f.setup.mockMouse.click(0, 0);
    expect(f.surface.panel).toBeNull();
    expect(f.workspace.active).toBe(file);
    expect(model.plane.materialize()).toEqual(content);
    expect(model.getSnapshot().interaction).toEqual(interaction);
    expect(model.viewport).toEqual(view);
    f.surface.activateDock('documents');
    f.setup.mockInput.pressKey('o');
    expect(f.surface.panel?.dialog).toBe(true);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('Open document');
    f.escape();
  } finally {
    await f.dispose();
  }
});

test('Canvas suppress actions when the shared dialog cannot fit and recover on resize', async () => {
  const f = await fixture();
  try {
    f.surface.activateDock('documents');
    await f.setup.resize(22, 9);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('Enlarge terminal');
    f.setup.mockInput.pressKey('n');
    f.setup.mockInput.pressEnter();
    f.setup.mockInput.pressTab();
    expect(f.sessions.list()).toHaveLength(0);
    expect(f.surface.panel?.selectedTab).toBe(0);
    await f.setup.resize(110, 34);
    await f.setup.renderOnce();
    f.setup.mockInput.pressTab();
    expect(f.surface.panel?.selectedTab).toBe(1);
    f.setup.mockInput.pressTab({ shift: true });
    expect(f.surface.panel?.selectedTab).toBe(0);
    f.escape();
    expect(f.surface.panel).toBeNull();
  } finally {
    await f.dispose();
  }
});

test('scrolling and pointer picking share dialog row geometry for long session lists', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 18; i++) await f.sessions.createManaged(`Canvas ${i} — 🦀`);
    f.surface.activateDock('documents');
    const records = f.sessions.list();
    f.setup.mockInput.pressArrow('up');
    expect(f.surface.panel?.selected).toBe(records.length - 1);
    f.setup.mockInput.pressArrow('down');
    expect(f.surface.panel?.selected).toBe(0);
    for (let i = 0; i < 13; i++) f.setup.mockInput.pressArrow('down');
    await f.setup.renderOnce();
    const layout = f.surface.panelLayout;
    const firstVisible = 13 - layout.rows + 1;
    const frame = f.setup.captureCharFrame().split('\n');
    expect(frame[layout.itemsY]).toContain(records[firstVisible]!.name);
    expect(frame[layout.y + layout.height - 1]).toContain('└');
    await f.setup.mockMouse.click(layout.x + 3, layout.itemsY);
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    expect(f.sessions.forFile(f.workspace.requireActive())?.id).toBe(records[firstVisible]!.id);
  } finally {
    await f.dispose();
  }
});

test('an empty workspace leaves Tab unfocused while New and Canvas remain clickable and the session dialog owns its tabs', async () => {
  const f = await fixture();
  try {
    f.setup.mockInput.pressTab();
    expect(f.surface.focusedDockControl).toBeNull();
    expect(f.surface.panel).toBeNull();
    const create = f.surface.dockControls.find((control) => control.id === 'new')!;
    await f.setup.mockMouse.click(create.x + 1, create.y);
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    f.primary('w');
    await until(() => !f.workspace.files.length && f.surface.panel?.title === 'Canvas');
    f.escape();
    f.setup.mockInput.pressTab();
    f.setup.mockInput.pressTab({ shift: true });
    expect(f.surface.focusedDockControl).toBeNull();
    const sessions = f.surface.headerControls.find((control) => control.id === 'documents')!;
    await f.setup.mockMouse.click(sessions.x + 1, sessions.y);
    expect(f.surface.panel?.title).toBe('Canvas');
    f.setup.mockInput.pressTab();
    expect(f.surface.panel?.selectedTab).toBe(1);
    expect(f.surface.focusedDockControl).toBeNull();
  } finally {
    await f.dispose();
  }
});

test('Session removal is a compact modal over the unchanged session list', async () => {
  const f = await fixture();
  const externalRoot = await mkdtemp(join(tmpdir(), 'chardesk-external-session-'));
  const { readOptional } = await import('./document.ts');
  try {
    const file = await f.sessions.create('Working'),
      record = f.sessions.forFile(file)!;
    await f.sessions.createManaged('Other canvas');
    f.workspace.model.commands.insert('🦀keep');
    const before = f.workspace.model.plane.materialize();
    f.surface.activateDock('documents');
    const parent = f.surface.panel!,
      parentLayout = f.surface.panelLayout;
    const remove = async () => {
      f.setup.mockInput.pressKey('\x7f');
      await until(() => Boolean(f.surface.panel?.items.includes('Yes')));
    };
    await remove();
    expect(f.surface.panel?.underlay).toBe(parent);
    expect(f.surface.panel?.selected).toBe(1);
    expect(f.surface.panel?.items).toEqual(['Yes', 'No']);
    expect(f.surface.panel?.status).toBeUndefined();
    const modal = f.surface.panelLayout;
    expect(modal.width).toBeLessThan(parentLayout.width);
    expect(modal.height).toBeLessThan(parentLayout.height);
    await f.setup.renderOnce();
    const frame = f.setup.captureCharFrame();
    expect(frame.split('\n')[parentLayout.y]?.indexOf('Canvas')).toBe(parentLayout.bodyX);
    expect(frame).toContain('Delete Working?');
    expect(frame).not.toContain('Cannot be undone.');
    await f.setup.mockInput.typeText('ignored', 0);
    expect(f.workspace.model.plane.materialize()).toEqual(before);
    f.escape();
    expect(f.surface.panel).toBe(parent);
    const selected = parent.selected;
    await remove();
    await f.setup.mockMouse.click(parentLayout.x + 2, parentLayout.itemsY);
    expect(f.surface.panel).toBe(parent);
    expect(parent.selected).toBe(selected);
    expect(f.sessions.catalog.get(record.id)).not.toBeNull();
    await remove();
    f.setup.mockInput.pressEnter();
    expect(f.surface.panel).toBe(parent);
    await remove();
    const source = await readOptional(file.path);
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(
      () => f.sessions.catalog.get(record.id) === null && f.surface.panel?.title === 'Canvas'
    );
    expect(await readOptional(file.path)).toBeNull();
    f.escape();
    const external = join(externalRoot, 'external.chardesk');
    await writeFile(external, source!);
    await f.sessions.openPath(external);
    const externalRecord = f.sessions.forFile(f.workspace.requireActive())!;
    f.surface.activateDock('documents');
    await remove();
    expect(f.surface.panel?.title).toBe(`Remove ${externalRecord.name}?`);
    f.setup.mockInput.pressArrow('up');
    f.setup.mockInput.pressEnter();
    await until(
      () =>
        f.sessions.catalog.get(externalRecord.id) === null && f.surface.panel?.title === 'Canvas'
    );
    expect(await readOptional(external)).toBe(source);
    f.escape();
    f.escape();
    const managed = await f.sessions.create('Delete me'),
      owned = f.sessions.forFile(managed)!;
    f.surface.activateDock('documents');
    await remove();
    await f.setup.renderOnce();
    const layout = f.surface.panelLayout;
    await f.setup.mockMouse.click(layout.x + 3, layout.itemsY);
    await until(
      () => f.sessions.catalog.get(owned.id) === null && f.surface.panel?.title === 'Canvas'
    );
    expect(await readOptional(managed.path)).toBeNull();
    expect(f.quits).toBe(0);
  } finally {
    await f.dispose();
    await rm(externalRoot, { recursive: true, force: true });
  }
});

test('Tab cycles header tools while other header actions remain clickable and configurable', async () => {
  const f = await fixture();
  try {
    f.primary('n');
    await until(() => f.workspace.files.length === 1 && !f.surface.panel);
    await f.setup.renderOnce();
    const model = f.workspace.model;
    const content = model.plane.materialize();
    expect(f.surface.headerControls.map((control) => control.label)).toEqual([
      '[Settings]',
      '[Minimap]',
      '[Canvas]',
      '[History]',
      '[Edit]',
      '[Hand]',
      '[Style]',
      '[Shape]',
    ]);
    for (const key of ['F4', 'F7', 'F11']) f.setup.mockInput.pressKey(key);
    expect(f.surface.panel).toBeNull();
    expect(f.surface.minimapOpen).toBe(false);
    for (let i = 0; i < 9; i++) {
      f.setup.mockInput.pressTab();
      expect(['edit', 'hand', 'inspector', 'shape']).toContain(f.surface.focusedDockControl!.id);
      expect(f.surface.focusedDockControl?.y).toBe(0);
    }
    const settings = f.surface.headerControls.find((control) => control.id === 'settings')!;
    await f.setup.mockMouse.click(settings.x + 1, settings.y);
    expect(f.surface.panel?.title).toBe('Settings');
    expect(f.surface.focusedDockControl).toBeNull();
    f.escape();
    for (const id of ['minimap', 'documents'] as const) {
      const control = f.surface.headerControls.find((control) => control.id === id)!;
      await f.setup.mockMouse.click(control.x + 1, control.y);
      if (id === 'minimap') expect(f.surface.minimapOpen).toBe(true);
      else expect(f.surface.panel?.title).toBe('Canvas');
    }
    f.escape();
    model.editor.keymap.setUserBindings('terminal.documents', [['F7']]);
    f.setup.mockInput.pressKey('F7');
    expect(f.surface.panel?.title).toBe('Canvas');
    f.escape();
    model.editor.keymap.setUserBindings('terminal.documents', null);
    f.setup.mockInput.pressKey('F7');
    expect(f.surface.panel).toBeNull();
    expect(model.plane.materialize()).toEqual(content);
    expect(model.canUndo).toBe(false);
  } finally {
    await f.dispose();
  }
});
