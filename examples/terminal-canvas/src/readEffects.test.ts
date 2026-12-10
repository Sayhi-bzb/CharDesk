import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RGBA, rgbToHex, type TerminalColors } from '@opentui/core';
import { contentColorContrast } from '@chardesk/rendering/theme';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { resolveAppPaths } from '../../../packages/local-runtime/src/appPaths.ts';
import { LocalSessions } from '../../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../../packages/local-runtime/src/workspace.ts';
import { localCapabilities } from '../../../packages/local-runtime/src/capabilities.ts';
import { startLocalEndpoint, callRunningSession } from '../../../packages/local-runtime/src/ipc.ts';
import type { CanvasActivityEvent } from '../../../packages/local-runtime/src/agents.ts';
import { CanvasSurface, CANVAS_TOP } from './surface.ts';
import { attachControls } from './controller.ts';
import { projectMinimapObservation } from './minimap.ts';

const palette = (background = '#111111'): TerminalColors => ({
  defaultForeground: '#eeeeee',
  defaultBackground: background,
  palette: ['#111111', '#ee6666', '#44bb77', '#ddbb44', '#4466aa', '#bb66cc', '#22aabb', '#dddddd'],
  cursorColor: null,
  mouseForeground: null,
  mouseBackground: null,
  tekForeground: null,
  tekBackground: null,
  highlightForeground: null,
  highlightBackground: null,
});
const readerFill = RGBA.fromHex('#4466aa');
const writerFill = RGBA.fromHex('#bb66cc');
async function fixture(knownPalette = true, { width = 60, height = 20 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'chardesk-read-effects-'));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: root } });
  const sessions = await LocalSessions.open(paths),
    workspace = TerminalWorkspace.empty();
  await sessions.attach(workspace);
  const file = await sessions.create('Read effects'),
    id = sessions.forFile(file)!.id;
  const api = localCapabilities(workspace, sessions, true);
  expect(
    await api.execute('canvas_write', {
      at: [0, 0],
      content: '🦀界 text',
      style: { href: 'https://example.com' },
    })
  ).toMatchObject({ persistence: 'saved' });
  const clock = new ManualClock();
  const setup = await createTestRenderer({ width, height, clock, kittyKeyboard: true });
  const surface = new CanvasSurface(setup.renderer, workspace.model, 'Read effects', 'darwin');
  setup.renderer.root.add(surface);
  const detach = attachControls(surface, () => {}, undefined, workspace, sessions);
  if (knownPalette) surface.appearance.acceptPalette(palette(), 'dark');
  await setup.renderOnce();
  const events: CanvasActivityEvent[] = [];
  const unsubscribe = sessions.agents.subscribeActivity((event) => events.push(event));
  const endpoint = await startLocalEndpoint(paths, workspace, sessions);
  return {
    setup,
    surface,
    workspace,
    sessions,
    id,
    clock,
    api,
    events,
    mutate: (kind: 'write' | 'erase' | 'fill', input: Record<string, unknown>) =>
      callRunningSession(paths, { file: file.path }, `canvas_${kind}`, input, {
        id: 'writer',
        name: 'Writer',
      }),
    write: (at: [number, number], content: string, agent = 'writer', extra = {}) =>
      callRunningSession(
        paths,
        { file: file.path },
        'canvas_write',
        { at, content, ...extra },
        {
          id: agent,
          name: agent,
        }
      ),
    read: (viewport?: [number, number, number, number], agent = 'reader') =>
      callRunningSession(paths, { file: file.path }, 'canvas_read', viewport ? { viewport } : {}, {
        id: agent,
        name: agent,
      }),
    search: (query: string) =>
      callRunningSession(paths, { file: file.path }, 'canvas_search', { query }, { id: 'reader', name: 'Reader' }),
    code: (script: string, mode: 'preview' | 'apply') =>
      callRunningSession(paths, { file: file.path }, 'canvas_code', { script, mode }, { id: 'writer', name: 'Writer' }),
    async advance(ms: number) {
      clock.advance(ms);
      await setup.renderOnce();
    },
    async reveal(units: number) {
      for (let elapsed = 0; elapsed < 10_000; elapsed += 50) {
        if ((surface.activityEffects?.presentations[0]?.visible ?? -1) >= units) return;
        clock.advance(50);
        await setup.renderOnce();
      }
      throw new Error('Mutation did not reach the requested reveal step.');
    },
    bg(x: number, y = 0) {
      return setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const at =
          ((CANVAS_TOP + y - workspace.model.viewport.y) * cells.width +
            x -
            workspace.model.viewport.x) *
          4;
        return RGBA.fromArray(cells.bg.slice(at, at + 4));
      });
    },
    async dispose() {
      unsubscribe();
      await endpoint();
      detach();
      await setup.dispose();
      await sessions.dispose();
      workspace.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('real IPC read paints an immediate fixed fill for 1.2 seconds, preserving wide glyphs, links and state', async () => {
  const f = await fixture();
  try {
    const model = f.workspace.model;
    const before = structuredClone({
      cursor: model.cursor,
      selection: model.selection,
      viewport: model.viewport,
      version: model.documents.getContentVersion(),
      grid: model.plane.materialize(),
    });
    const canvasFrame = () =>
      f.setup.captureCharFrame().split('\n').slice(CANVAS_TOP, f.surface.footerBounds.y).join('\n');
    const frame = canvasFrame();
    expect(model.plane.get({ x: 0, y: 0 })?.href).toBe('https://example.com');
    await f.read([1, 0, 5, 2]);
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({
      kind: 'read',
      canvasId: f.id,
      agent: { id: 'reader' },
      bounds: { x: 1, y: 0, width: 5, height: 2 },
    });
    await f.setup.renderOnce();
    const activeGlyph = f.bg(0);
    const activeBlank = f.bg(4, 1);
    expect(activeGlyph.intent).toBe('rgb');
    expect(activeGlyph.equals(f.bg(1))).toBe(true);
    expect(activeBlank.equals(readerFill)).toBe(true);
    expect(activeBlank.equals(activeGlyph)).toBe(true);
    expect(f.bg(7, 1).intent).toBe('default');
    expect(canvasFrame()).toContain('🦀界 text');
    const linked = f.setup
      .captureSpans()
      .lines[CANVAS_TOP - model.viewport.y]!.spans.find((span) => span.text.includes('🦀'))!;
    expect(contentColorContrast(rgbToHex(linked.fg), rgbToHex(activeGlyph))).toBeGreaterThanOrEqual(
      4.5
    );
    for (const elapsed of [90, 510, 599]) {
      await f.advance(elapsed);
      expect(f.bg(0).equals(activeGlyph)).toBe(true);
      expect(f.bg(4, 1).equals(activeBlank)).toBe(true);
      expect(f.bg(7, 1).intent).toBe('default');
    }
    await f.advance(1);
    expect(f.bg(0).intent).toBe('default');
    expect(f.bg(4, 1).intent).toBe('default');
    expect(canvasFrame()).toBe(frame);
    expect({
      cursor: model.cursor,
      selection: model.selection,
      viewport: model.viewport,
      version: model.documents.getContentVersion(),
      grid: model.plane.materialize(),
    }).toEqual(before);
    expect(f.sessions.agents.count(f.id)).toBe(1);
  } finally {
    await f.dispose();
  }
});

test('minimap projects live read and search feedback without reframing', async () => {
  const f = await fixture(true, { width: 90, height: 28 });
  try {
    f.surface.activateDock('minimap');
    await f.setup.renderOnce();
    const map = f.surface.minimapFrame!;
    const readBounds = { x: 8, y: 4, width: 10, height: 3 };
    const cell = (bounds: typeof readBounds) => {
      const point = projectMinimapObservation(map, bounds);
      return { x: map.panel.x + 1 + point.x, y: map.panel.y + 1 + point.y };
    };
    const bgAt = (x: number, y: number) => f.setup.renderer.currentRenderBuffer.withBuffers((cells) => {
      const offset = (y * cells.width + x) * 4;
      return RGBA.fromArray(cells.bg.slice(offset, offset + 4));
    });
    const readCell = cell(readBounds);
    const before = bgAt(readCell.x, readCell.y);
    await f.read([readBounds.x, readBounds.y, readBounds.width, readBounds.height]);
    await f.setup.renderOnce();
    expect(bgAt(readCell.x, readCell.y).equals(before)).toBe(false);
    expect(f.surface.minimapFrame!.transform).toEqual(map.transform);
    await f.advance(1200);
    expect(bgAt(readCell.x, readCell.y).equals(before)).toBe(true);

    await f.search('text');
    const search = f.events.at(-1)!;
    expect(search.kind).toBe('search');
    const searchCell = cell(search.bounds);
    const searchBefore = bgAt(searchCell.x, searchCell.y);
    await f.setup.renderOnce();
    expect(bgAt(searchCell.x, searchCell.y).equals(searchBefore)).toBe(false);
    await f.advance(1200);

    const far = { x: 500, y: 4, width: 10, height: 3 };
    await f.read([far.x, far.y, far.width, far.height]);
    await f.setup.renderOnce();
    const edgeCell = cell(far);
    const marker = () => f.setup.captureCharFrame().split('\n')[edgeCell.y]?.[edgeCell.x];
    expect(marker()).toBe('→');
    expect(f.surface.minimapFrame!.transform).toEqual(map.transform);
    await f.advance(1200);
    expect(marker()).not.toBe('→');
  } finally {
    await f.dispose();
  }
});

test('live Agent titles follow reading and small writes start with the character cursor', async () => {
  const f = await fixture();
  try {
    await f.read([2, 1, 4, 2]);
    await f.advance(50);
    expect(f.setup.captureCharFrame()).toContain('reader');
    await f.advance(2_000);
    expect(f.setup.captureCharFrame()).not.toContain('reader');

    await f.write([10, 3], 'XY');
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('writer');
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.cursor).toEqual({ x: 10, y: 3, width: 1, height: 1 });
    expect(f.surface.activityEffects!.frame(f.workspace.model.viewport).regions).toEqual([]);
    expect(f.bg(9, 3).intent).toBe('default');
    await f.reveal(1);
    expect(f.setup.captureCharFrame()).toContain('writer');
    expect(f.bg(10, 3).equals(writerFill)).toBe(true);
    expect(f.bg(9, 3).intent).toBe('default');
    await f.advance(3_000);
    expect(f.setup.captureCharFrame()).toContain('XY');
    expect(f.setup.captureCharFrame()).not.toContain('writer');
  } finally {
    await f.dispose();
  }
});

test('real write commits and saves atomically while its character presentation reveals whole glyphs', async () => {
  const f = await fixture();
  try {
    const model = f.workspace.model;
    const cursor = structuredClone(model.cursor);
    const reply = await f.write([10, 2], '🦀界ABC', 'writer', {
      style: { href: 'https://example.org' },
    });
    expect(reply).toMatchObject({ result: { persistence: 'saved' } });
    expect(f.events.at(-1)).toMatchObject({
      kind: 'write',
      agent: { id: 'writer' },
      writtenCells: 7,
    });
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.mode).toBe('character');
    expect(presentation.units).toBe(5);
    expect(presentation.visible).toBe(0);
    const version = model.documents.getContentVersion();
    expect(model.plane.get({ x: 10, y: 2 })?.char).toBe('🦀');
    expect(model.plane.get({ x: 12, y: 2 })?.char).toBe('界');
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).not.toContain('🦀界ABC');
    await f.advance(600);
    expect(presentation.visible).toBeGreaterThan(0);
    expect(presentation.visible).toBeLessThan(5);
    expect(f.bg(10, 2).equals(f.bg(11, 2))).toBe(true);
    expect(f.bg(10, 2).equals(writerFill)).toBe(true);
    const chars: string[] = [];
    presentation.visit((_x, _y, cell) => chars.push(cell.char));
    expect(chars).toEqual(['🦀', '界']);
    await f.advance(2000);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.setup.captureCharFrame()).toContain('🦀界ABC');
    expect(f.bg(10, 2).intent).toBe('default');
    expect(model.documents.getContentVersion()).toBe(version);
    expect(model.cursor).toEqual(cursor);
    model.commands.undo();
    expect(model.plane.get({ x: 10, y: 2 })).toBeUndefined();
    expect(model.plane.get({ x: 0, y: 0 })?.char).toBe('🦀');
  } finally {
    await f.dispose();
  }
});

test('large writes use lines, and human input ends presentation without another mutation', async () => {
  const f = await fixture(false);
  try {
    await f.write([5, 3], Array.from({ length: 101 }, () => 'x'.repeat(40)).join('\n'));
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.mode).toBe('line');
    expect(presentation.units).toBeGreaterThan(6);
    expect(presentation.cursor).toBeNull();
    await f.advance(700);
    expect(presentation.visible).toBeGreaterThan(0);
    expect(presentation.visible).toBeLessThan(presentation.units);
    const feedback = presentation.feedback!;
    expect(f.bg(feedback.x, feedback.y).intent).toBe('indexed');
    const version = f.workspace.model.documents.getContentVersion();
    f.setup.mockInput.pressKey('F2');
    await f.setup.renderOnce();
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.setup.captureCharFrame()).toContain('x'.repeat(40));
    expect(f.workspace.model.documents.getContentVersion()).toBe(version);
  } finally {
    await f.dispose();
  }
});

test('a full read camera write animates all 4000 glyphs within the activity lifetime', async () => {
  const f = await fixture(true, { width: 120, height: 55 });
  try {
    f.surface.inspector!.close();
    await f.write([0, 2], Array.from({ length: 40 }, () => 'x'.repeat(100)).join('\n'));
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.mode).toBe('character');
    expect(presentation.units).toBe(4000);
    await f.advance(4500);
    expect(presentation.visible).toBe(2000);
    expect(f.bg(99, 41).intent).toBe('default');
    await f.advance(5200);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(
      f.setup
        .captureCharFrame()
        .split('\n')
        .filter((row) => row.includes('x'.repeat(100)))
    ).toHaveLength(40);
  } finally {
    await f.dispose();
  }
});

test('new writes, Undo and document switches invalidate old write projections', async () => {
  const f = await fixture();
  try {
    await f.write([10, 2], 'FIRST');
    const first = f.surface.activityEffects!.presentations[0];
    await f.write([10, 2], 'SECOND');
    expect(f.surface.activityEffects!.presentations[0]).not.toBe(first);
    f.workspace.model.commands.undo();
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    await f.advance(3000);
    expect(f.setup.captureCharFrame()).toContain('FIRST');
    expect(f.setup.captureCharFrame()).not.toContain('SECOND');
    await f.write([10, 2], 'THIRD');
    expect(f.surface.activityEffects!.presentations[0]).toBeDefined();
    await f.sessions.create('Another');
    await f.advance(3000);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.setup.captureCharFrame()).not.toContain('THIRD');
  } finally {
    await f.dispose();
  }
});

test('two IPC writers show independently advancing glyphs and cursors on the same frame', async () => {
  const f = await fixture();
  try {
    const effects = f.surface.activityEffects!;
    await f.write([10, 3], 'ABCDE', 'writer');
    await f.advance(300);
    await f.write([30, 6], 'VWXYZ', 'reader');
    await f.advance(500);
    expect(effects.presentations).toHaveLength(2);
    expect(effects.presentations.map(({ visible }) => visible)).toEqual([3, 2]);
    const frame = f.setup.captureCharFrame();
    expect(frame).toContain('ABC');
    expect(frame).toContain('VW');
    expect(frame).not.toContain('ABCD');
    expect(frame).not.toContain('VWX');
    expect([...effects.writeCursors()].map(({ x, y }) => [x, y])).toEqual([[13, 3], [32, 6]]);
    expect(rgbToHex(f.bg(13, 3))).toBe(rgbToHex(writerFill));
    expect(rgbToHex(f.bg(32, 6))).toBe(rgbToHex(readerFill));

    await f.write([10, 8], 'SECOND', 'reader');
    expect(effects.presentations).toHaveLength(3);
    await f.read([10, 8, 3, 1], 'reader');
    expect(effects.presentations).toHaveLength(3);
    await f.advance(3000);
    expect(effects.presentations).toEqual([]);
    expect(f.setup.captureCharFrame()).toContain('ABCDE');
    expect(f.setup.captureCharFrame()).toContain('VWXYZ');
    expect(f.setup.captureCharFrame()).toContain('SECOND');
  } finally {
    await f.dispose();
  }
});

test('partial overlap settles the whole wide glyph and protects later human edits', async () => {
  const f = await fixture();
  try {
    const effects = f.surface.activityEffects!;
    await f.write([10, 3], 'A🦀BC', 'writer');
    const old = effects.presentations[0]!;
    await f.write([12, 3], 'XY', 'reader');
    expect(old.group(11, 3, 2)).toBeUndefined();
    expect(old.group(13, 3, 1)).toBeUndefined();
    expect(old.group(14, 3, 1)).toBeDefined();
    expect(effects.presentations).toEqual([old]);
    await f.api.execute('canvas_write', { at: [10, 3], content: 'H' });
    await f.setup.renderOnce();
    const row = () => f.setup.captureCharFrame().split('\n')[
      CANVAS_TOP + 3 - f.workspace.model.viewport.y
    ]!;
    expect(row()).toContain('H XY');
    expect(row()).not.toContain('🦀');
    expect(old.group(10, 3, 1)).toBeUndefined();
    expect(old.group(14, 3, 1)).toBeDefined();
    expect(f.bg(12, 3).intent).toBe('default');
    await f.advance(3000);
    expect(row()).toContain('H XYC');
  } finally {
    await f.dispose();
  }
});

test('real render replaces changed rows while preserving unchanged text and moving a continuous background', async () => {
  const f = await fixture();
  try {
    f.surface.inspector!.close();
    await f.api.execute('canvas_write', { at: [10, 2], content: 'KEEP A   B\nMID 🦀\nBOTTOM' });
    const reply = await f.mutate('write', {
      at: [10, 2],
      content: 'KEEP C   D\nMID 界\nBOTTOM',
      format: 'ansi',
      writeMode: 'replace',
    });
    expect(reply).toMatchObject({ result: { persistence: 'saved' } });
    expect(f.events.at(-1)).toMatchObject({ kind: 'render' });
    const model = f.workspace.model;
    const version = model.documents.getContentVersion();
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.mode).toBe('line');
    expect(presentation.units).toBe(2);
    expect(presentation.group(10, 2, 1)).toBeUndefined();
    expect(presentation.group(10, 4, 1)).toBeUndefined();
    expect(presentation.feedback).toBeNull();
    expect(model.plane.get({ x: 15, y: 2 })?.char).toBe('C');
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('KEEP A   B');
    expect(f.bg(17, 2).intent).toBe('default');
    await f.reveal(1);
    expect(presentation.visible).toBe(1);
    expect(f.setup.captureCharFrame()).toContain('KEEP C   D');
    expect(f.bg(17, 2).equals(writerFill)).toBe(true);
    expect(f.bg(10, 2).intent).toBe('default');
    expect(f.bg(14, 3).intent).toBe('default');
    const color = f.bg(17, 2);
    await f.advance(30);
    expect(f.bg(17, 2).equals(color)).toBe(true);
    await f.reveal(2);
    expect(presentation.visible).toBe(2);
    expect(presentation.feedback).toMatchObject({ y: 3, height: 1 });
    expect(f.bg(17, 2).intent).toBe('default');
    expect(f.bg(14, 3).equals(f.bg(15, 3))).toBe(true);
    expect(f.bg(14, 3).equals(writerFill)).toBe(true);
    await f.advance(presentation.duration + 800);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.bg(14, 3).intent).toBe('default');
    expect(model.documents.getContentVersion()).toBe(version);
    model.commands.undo();
    expect(model.plane.get({ x: 15, y: 2 })?.char).toBe('A');
    expect(model.plane.get({ x: 14, y: 3 })?.char).toBe('🦀');
  } finally {
    await f.dispose();
  }
});

test('real erase clears bottom-up, highlighting the removed row including spaces without stale glyphs', async () => {
  const f = await fixture(false);
  try {
    f.surface.inspector!.close();
    await f.api.execute('canvas_write', { at: [10, 3], content: 'A   🦀\nB   界\nC   Z' });
    expect(await f.mutate('erase', { at: [10, 3], size: [6, 3] })).toMatchObject({
      result: { persistence: 'saved' },
    });
    expect(f.events.at(-1)).toMatchObject({ kind: 'erase' });
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.units).toBe(3);
    expect(f.workspace.model.plane.get({ x: 10, y: 3 })).toBeUndefined();
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).toContain('A   🦀');
    await f.reveal(1);
    expect(presentation.visible).toBe(1);
    expect(presentation.feedback).toEqual({ x: 10, y: 5, width: 5, height: 1 });
    expect(f.bg(12, 5).intent).toBe('indexed');
    expect(f.bg(12, 4).intent).toBe('default');
    expect(f.setup.captureCharFrame()).not.toContain('C   Z');
    expect(f.setup.captureCharFrame()).toContain('A   🦀');
    await f.reveal(2);
    expect(presentation.visible).toBe(2);
    expect(f.bg(12, 5).intent).toBe('default');
    expect(f.bg(14, 4).equals(f.bg(15, 4))).toBe(true);
    f.setup.mockInput.pressKey('F2');
    await f.setup.renderOnce();
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.setup.captureCharFrame()).not.toContain('A   🦀');
    f.workspace.model.commands.undo();
    expect(f.workspace.model.plane.get({ x: 14, y: 3 })?.char).toBe('🦀');
  } finally {
    await f.dispose();
  }
});

test('real fill blends against the newly revealed background and keeps the row continuous', async () => {
  const f = await fixture();
  try {
    await f.api.execute('canvas_write', { at: [10, 3], content: 'A   🦀\nB   界\nC   Z' });
    const style = { color: '#55aa88', bgColor: '#332244', attrs: { bold: true } };
    const authoredBackground = RGBA.fromHex(style.bgColor);
    const blendedBackground = RGBA.fromHex('#9f59b1');
    expect(await f.mutate('fill', { at: [10, 3], size: [6, 3], style })).toMatchObject({
      result: { persistence: 'saved' },
    });
    expect(f.events.at(-1)).toMatchObject({ kind: 'fill' });
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.mode).toBe('line');
    const version = f.workspace.model.documents.getContentVersion();
    expect(f.workspace.model.plane.get({ x: 10, y: 5 })).toMatchObject(style);
    await f.reveal(1);
    expect(presentation.visible).toBe(1);
    expect(presentation.feedback).toEqual({ x: 10, y: 3, width: 6, height: 1 });
    expect(f.bg(14, 3).equals(blendedBackground)).toBe(true);
    expect(f.bg(15, 3).equals(blendedBackground)).toBe(true);
    expect(f.bg(12, 3).equals(writerFill)).toBe(true);
    expect(f.bg(16, 3).intent).toBe('default');
    expect(f.bg(12, 4).intent).toBe('default');
    const activeGlyph = f.setup
      .captureSpans()
      .lines[CANVAS_TOP + 3 - f.workspace.model.viewport.y]!.spans.find((span) =>
        span.text.includes('🦀')
      )!;
    expect(rgbToHex(activeGlyph.fg)).not.toBe(style.color);
    expect(contentColorContrast(rgbToHex(activeGlyph.fg), rgbToHex(blendedBackground))).toBeGreaterThanOrEqual(4.5);
    const projected: Array<{ y: number; color: string }> = [];
    presentation.visit((_x, y, cell) => projected.push({ y, color: cell.color }));
    expect(
      projected.filter((cell) => cell.y === 3).every((cell) => cell.color === style.color)
    ).toBe(true);
    expect(
      projected.filter((cell) => cell.y === 5).some((cell) => cell.color !== style.color)
    ).toBe(true);
    await f.reveal(2);
    expect(f.bg(14, 3).equals(authoredBackground)).toBe(true);
    expect(f.bg(12, 3).intent).toBe('default');
    expect(f.bg(14, 4).equals(blendedBackground)).toBe(true);
    await f.advance(presentation.duration + 800);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.bg(14, 3).equals(authoredBackground)).toBe(true);
    expect(f.bg(14, 4).equals(authoredBackground)).toBe(true);
    expect(f.workspace.model.documents.getContentVersion()).toBe(version);
    f.workspace.model.commands.undo();
    expect(f.workspace.model.plane.get({ x: 10, y: 5 })?.attrs?.bold).toBeUndefined();
  } finally {
    await f.dispose();
  }
});

test('unchanged and rejected render, fill and erase calls do not animate or retain subscriptions', async () => {
  const f = await fixture();
  try {
    await f.api.execute('canvas_write', { at: [10, 3], content: 'SAME', format: 'markdown', writeMode: 'replace' });
    await f.mutate('write', { at: [10, 3], content: 'SAME', format: 'markdown', writeMode: 'replace' });
    await f.mutate('fill', { at: [10, 3], size: [4, 1], style: {} });
    await f.mutate('erase', { at: [30, 5], size: [1, 1] });
    await f.mutate('fill', { at: [10, 3], size: [0, 1], style: { color: '#55aa88' } });
    expect(f.events).toHaveLength(0);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    await f.mutate('erase', { at: [10, 3], size: [4, 1] });
    expect(f.events).toHaveLength(1);
    expect(f.surface.activityEffects!.presentations[0]).toBeDefined();
  } finally {
    await f.dispose();
  }
});

test('anonymous, unchanged and failed writes do not start presentation', async () => {
  const f = await fixture();
  try {
    await f.api.execute('canvas_write', { at: [10, 2], content: 'SAME' });
    expect(f.events).toHaveLength(0);
    await f.write([10, 2], 'SAME');
    expect(f.events).toHaveLength(0);
    await f.write([10, 2], 'FAIL', 'writer', { baseVersion: 'stale' });
    expect(f.events).toHaveLength(0);
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
  } finally {
    await f.dispose();
  }
});

test('writing over an emoji follower captures the old whole glyph and never replays an offscreen write', async () => {
  const f = await fixture();
  try {
    await f.write([1, 0], 'A');
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.units).toBe(1);
    const cells: string[] = [];
    presentation.visit((_x, _y, cell) => cells.push(cell.char));
    expect(cells).toEqual(['🦀']);
    expect(f.workspace.model.plane.get({ x: 0, y: 0 })).toBeUndefined();
    expect(f.workspace.model.plane.get({ x: 1, y: 0 })?.char).toBe('A');
    await f.advance(2500);
    await f.write([500, 500], 'FAR🦀');
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    await f.advance(1500);
    expect(f.surface.activityBadgeControls).toHaveLength(1);
    f.surface.activityEffects!.locate('writer');
    await f.advance(300);
    expect(f.setup.captureCharFrame()).toContain('FAR🦀');
    expect(f.surface.activityEffects!.presentations[0]).toBeUndefined();
    expect(f.bg(500, 500).intent).toBe('rgb');
  } finally {
    await f.dispose();
  }
});

test('human selection wins; role colors and theme reprojection do not overwrite document colors', async () => {
  const f = await fixture();
  try {
    f.surface.setTool('edit');
    f.workspace.model.commands.selectAll();
    await f.read([0, 0, 15, 2], 'alpha');
    await f.advance(300);
    expect(f.bg(0).equals(f.surface.colors.selection)).toBe(true);
    const alpha = f.bg(12, 1);
    await f.read([10, 1, 4, 1], 'beta');
    await f.advance(300);
    const beta = f.bg(12, 1);
    expect(beta.equals(alpha)).toBe(false);
    const light = palette('#eeeeee');
    f.surface.appearance.acceptPalette(light, 'light');
    await f.setup.renderOnce();
    const betaOnLight = f.bg(12, 1);
    expect(betaOnLight.equals(beta)).toBe(true);
    expect(betaOnLight.intent).toBe('rgb');
    f.surface.appearance.acceptPalette(
      { ...light, palette: light.palette!.map((color, index) => (index === 5 ? '#884478' : color)) },
      'light'
    );
    await f.setup.renderOnce();
    expect(f.bg(12, 1).equals(betaOnLight)).toBe(false);
    expect(f.bg(0).equals(f.surface.colors.selection)).toBe(true);
  } finally {
    await f.dispose();
  }
});

test('new content and document switches invalidate old read effects; anonymous and invalid reads publish nothing', async () => {
  const f = await fixture();
  try {
    await f.read([0, 0, 8, 2]);
    await f.advance(300);
    expect(f.bg(0).intent).toBe('rgb');
    f.workspace.model.commands.insert('NEW');
    await f.setup.renderOnce();
    expect(f.bg(0).intent).toBe('default');
    const count = f.events.length;
    await f.api.execute('canvas_read', { viewport: [0, 0, 8, 2] });
    await f.api.execute(
      'canvas_read',
      { viewport: [0, 0, 0, 2] },
      { agent: { id: 'invalid', name: 'Invalid' } }
    );
    expect(f.events).toHaveLength(count);
    await f.read([0, 0, 8, 2]);
    await f.advance(300);
    await f.sessions.create('Other');
    await f.setup.renderOnce();
    expect(f.bg(0).intent).toBe('default');
    f.sessions.agents.publishActivity(f.events[0]!);
    await f.advance(300);
    expect(f.bg(0).intent).toBe('default');
  } finally {
    await f.dispose();
  }
});

test('read blends with the displayed background of an inverse wide glyph', async () => {
  const f = await fixture();
  try {
    expect(
      await f.api.execute('canvas_write', {
        at: [12, 0],
        content: '界',
        style: { color: '#88aaee', bgColor: '#223344', attrs: { inverse: true } },
      })
    ).toMatchObject({ persistence: 'saved' });
    await f.setup.renderOnce();
    const original = f.workspace.model.plane.get({ x: 12, y: 0 });
    const foreground = () =>
      f.setup.renderer.currentRenderBuffer.withBuffers((cells) => {
        const index =
          ((CANVAS_TOP - f.workspace.model.viewport.y) * cells.width +
            12 -
            f.workspace.model.viewport.x) *
          4;
        return RGBA.fromArray(cells.fg.slice(index, index + 4));
      });
    const before = foreground();
    const beforeBackground = f.bg(12);
    await f.read([13, 0, 1, 1]);
    await f.advance(300);
    expect(f.bg(12).equals(RGBA.fromHex('#587abe'))).toBe(true);
    expect(f.bg(12).equals(f.bg(13))).toBe(true);
    expect(contentColorContrast(rgbToHex(foreground()), rgbToHex(f.bg(12)))).toBeGreaterThanOrEqual(4.5);
    expect(f.bg(14).intent).toBe('default');
    await f.advance(1500);
    expect(foreground().equals(before)).toBe(true);
    expect(f.bg(12).equals(beforeBackground)).toBe(true);
    expect(f.bg(14).intent).toBe('default');
    expect(f.workspace.model.plane.get({ x: 12, y: 0 })).toEqual(original);
  } finally {
    await f.dispose();
  }
});

test('Agent search marks the first hit and blends gradually as the background diverges from the theme', async () => {
  const f = await fixture();
  try {
    await f.api.execute('canvas_write', { at: [10, 3], content: 'NEBULA     NEBULA' });
    await f.api.execute('canvas_write', {
      at: [10, 7], content: 'NEAR', style: { bgColor: '#121112' },
    });
    await f.api.execute('canvas_write', {
      at: [10, 5], content: 'SIGNAL', style: { color: '#ffff00', bgColor: '#332244' },
    });
    await f.search('missing');
    expect(f.events).toHaveLength(0);
    await f.search('NEBULA');
    expect(f.events.at(-1)).toMatchObject({ kind: 'search', bounds: { x: 10, y: 3, width: 6, height: 1 } });
    await f.setup.renderOnce();
    expect(f.bg(10, 3).equals(readerFill)).toBe(true);
    expect(f.bg(21, 3).intent).toBe('default');
    await f.search('NEAR');
    await f.setup.renderOnce();
    expect(f.bg(10, 7).equals(readerFill)).toBe(true);
    await f.search('SIGNAL');
    await f.setup.renderOnce();
    expect(f.bg(10, 3).intent).toBe('default');
    expect(f.bg(10, 7).equals(RGBA.fromHex('#121112'))).toBe(true);
    expect(f.bg(10, 5).equals(RGBA.fromHex('#435996'))).toBe(true);
    expect(f.bg(16, 5).intent).toBe('default');
    const signal = f.setup.captureSpans().lines[CANVAS_TOP + 5 - f.workspace.model.viewport.y]!.spans.find((span) =>
      span.text.includes('SIGNAL')
    )!;
    expect(rgbToHex(signal.fg)).toBe('#ffff00');
    await f.advance(1200);
    expect(f.bg(10, 5).equals(RGBA.fromHex('#332244'))).toBe(true);
  } finally {
    await f.dispose();
  }
});

test('reading a background that matches the role still produces visible solid feedback', async () => {
  const f = await fixture();
  try {
    await f.api.execute('canvas_write', {
      at: [10, 5], content: 'MATCH', style: { bgColor: '#4466aa' },
    });
    await f.read([10, 5, 5, 1]);
    await f.setup.renderOnce();
    const background = f.bg(10, 5);
    expect(background.equals(RGBA.fromHex('#1c3b7b'))).toBe(true);
    expect(background.a).toBe(1);
    await f.advance(1200);
    expect(f.bg(10, 5).equals(RGBA.fromHex('#4466aa'))).toBe(true);
    f.surface.appearance.acceptPalette(palette('#4466aa'), 'dark');
    await f.read([10, 6, 5, 1]);
    await f.setup.renderOnce();
    expect(f.bg(10, 6).equals(background)).toBe(true);
    await f.advance(1200);
    expect(f.bg(10, 6).intent).toBe('default');
  } finally {
    await f.dispose();
  }
});

test('Code Mode previews stay quiet and one committed patch animates only its changed rows', async () => {
  const f = await fixture();
  try {
    const script = "await canvas.write({at:[10,3],content:'TOP',format:'raw'}); await canvas.write({at:[10,5],content:'BOTTOM',format:'raw'});";
    await f.code(script, 'preview');
    expect(f.events).toHaveLength(0);
    expect(f.workspace.model.plane.get({ x: 10, y: 3 })).toBeUndefined();
    expect(await f.code(script, 'apply')).toMatchObject({ result: { persistence: 'saved', changed: true } });
    expect(f.events.map((event) => event.kind)).toEqual(['code']);
    const presentation = f.surface.activityEffects!.presentations[0]!;
    expect(presentation.units).toBe(2);
    await f.setup.renderOnce();
    expect(f.setup.captureCharFrame()).not.toContain('TOP');
    await f.reveal(1);
    expect(f.setup.captureCharFrame()).toContain('TOP');
    expect(f.setup.captureCharFrame()).not.toContain('BOTTOM');
    expect(f.bg(10, 3).equals(writerFill)).toBe(true);
    expect(f.bg(10, 4).intent).toBe('default');
    await f.reveal(2);
    expect(f.setup.captureCharFrame()).toContain('BOTTOM');
    expect(f.bg(10, 3).intent).toBe('default');
    expect(f.bg(10, 5).equals(writerFill)).toBe(true);
    await f.code(script, 'apply');
    expect(f.events).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

test('unknown terminal RGB uses native indexed fill; bursts stay bounded and repeated reads use the latest range', async () => {
  const f = await fixture(false);
  try {
    await f.read([0, 0, 8, 2]);
    await f.advance(300);
    expect(f.bg(0).intent).toBe('indexed');
    f.surface.appearance.acceptPalette(palette(), 'dark');
    for (let i = 0; i < 20; i++) await f.read([0, 0, 8, 2], `reader-${i}`);
    await f.advance(300);
    expect(f.bg(0).intent).toBe('rgb');
    await f.read([12, 1, 3, 1], 'latest');
    await f.read([20, 1, 3, 1], 'latest');
    await f.advance(300);
    expect(f.bg(12, 1).intent).toBe('default');
    expect(f.bg(20, 1).intent).toBe('rgb');
    await f.advance(1500);
    expect(f.bg(0).intent).toBe('default');
    expect(f.bg(20, 1).intent).toBe('default');
  } finally {
    await f.dispose();
  }
});

test('edge badges outlive the fill, locate without editing and expire without acknowledging records', async () => {
  const f = await fixture();
  try {
    const model = f.workspace.model;
    model.commands.selectAll();
    const before = structuredClone({
      cursor: model.cursor,
      selection: model.selection,
      tool: model.currentTool,
      version: model.documents.getContentVersion(),
    });
    await f.read([500, 500, 10, 4]);
    await f.advance(1600);
    const badge = f.surface.activityBadgeControls[0]!;
    expect(badge.label).toBe('↘ ●');
    expect(f.setup.captureCharFrame()).toContain(badge.label);
    expect(badge.color.intent).toBe('indexed');
    await f.setup.mockMouse.click(badge.x, badge.y);
    await f.advance(300);
    expect(f.surface.activityBadgeControls).toEqual([]);
    expect(model.viewport.x).toBeLessThanOrEqual(505);
    expect(model.viewport.x + model.viewport.width).toBeGreaterThan(505);
    expect(f.bg(505, 502).intent).toBe('rgb');
    expect({
      cursor: model.cursor,
      selection: model.selection,
      tool: model.currentTool,
      version: model.documents.getContentVersion(),
    }).toEqual(before);
    model.editor.transact(() => model.pan(1000, 0));
    await f.setup.renderOnce();
    expect(f.surface.activityBadgeControls).toHaveLength(1);
    await f.advance(9000);
    expect(f.surface.activityBadgeControls).toEqual([]);
    expect(f.sessions.agents.count(f.id)).toBe(1);
  } finally {
    await f.dispose();
  }
});

test('badges work without RGB, stay outside chrome, and yield to dialogs and content changes', async () => {
  const f = await fixture(false);
  try {
    await f.read([-300, -300, 6, 4]);
    await f.advance(1600);
    const badge = f.surface.activityBadgeControls[0]!;
    expect(badge.color.intent).toBe('indexed');
    expect(badge.y).toBeGreaterThanOrEqual(CANVAS_TOP);
    expect(badge.y).toBeLessThan(f.surface.footerBounds.y);
    const viewport = structuredClone(f.workspace.model.viewport);
    f.surface.help = true;
    await f.setup.renderOnce();
    expect(f.surface.activityBadgeControls).toEqual([]);
    await f.setup.mockMouse.click(badge.x, badge.y);
    expect(f.workspace.model.viewport).toEqual(viewport);
    f.surface.help = false;
    await f.setup.renderOnce();
    expect(f.surface.activityBadgeControls).toHaveLength(1);
    f.workspace.model.commands.insert('CHANGED');
    await f.setup.renderOnce();
    expect(f.surface.activityBadgeControls).toEqual([]);
  } finally {
    await f.dispose();
  }
});
