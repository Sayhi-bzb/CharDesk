import { expect, test } from 'vitest';
import { FreeformEditorSession } from '../runtime.js';
import { parseCanvasDocument, serializeCanvasDocument } from '../documentText.js';
import { planSelectionStyle, readSelectionStyle, readSelectionStyleChange } from './style.js';
import { isDefaultArtifactForeground } from '@chardesk/cell-plane/artifact-style';
import { buildClipboardPayload } from '../clipboard/payload.js';
import { parseRichClipboardText } from '../clipboard/rich.js';
import * as Y from 'yjs';
const point = (x: number, y = 0) => ({ x, y });
const range = (start: number, end: number, y = 0) => ({
  start: point(start, y),
  end: point(end, y),
});

function fixture() {
  const session = new FreeformEditorSession();
  session.apply({
    rows: [
      {
        y: 0,
        erase: [],
        spans: [
          {
            x: -2,
            text: '🦀',
            color: '#ff0000',
            attrs: { bold: true },
            href: 'https://example.com',
          },
          { x: 1, text: '界', color: '#00ff00', attrs: { italic: true }, bgColor: '#0000ff' },
          { x: 4, text: ' ', color: '#ff0000', href: 'https://example.com/blank' },
        ],
      },
    ],
  });
  session.documents.clearHistory();
  session.markSaved();
  return session;
}

test('theme ink and fixed black remain distinct through undo, file, clipboard and Yjs', () => {
  const model = new FreeformEditorSession('AB');
  try {
    const select = [range(1, 1)];
    model.apply(planSelectionStyle(model.plane, select, { kind: 'foreground', color: '#000000' }, '#000000'));
    expect(isDefaultArtifactForeground(model.plane.get(point(0))!)).toBe(true);
    expect(model.plane.get(point(1))!.foregroundMode).toBe('fixed');
    expect(isDefaultArtifactForeground(model.plane.get(point(1))!)).toBe(false);
    model.commands.undo();
    expect(isDefaultArtifactForeground(model.plane.get(point(1))!)).toBe(true);
    model.commands.redo();
    model.apply(planSelectionStyle(model.plane, [range(0, 0)], { kind: 'foreground', color: null }, '#000000'));
    expect(model.plane.get(point(0))!.foregroundMode).toBe('theme');

    const draft = model.documents.getDocumentDraft()!;
    const source = serializeCanvasDocument(draft);
    expect(parseCanvasDocument(source).document.pages[0]?.grid).toEqual(draft.pages[0]?.grid);
    const clipboard = buildClipboardPayload(model.plane, [range(0, 1)], null, '#000000')!;
    expect(parseRichClipboardText(clipboard.rich!)?.richCells.map(cell => cell.foregroundMode)).toEqual(['theme', 'fixed']);
    const doc = model.documents.getCollaborationDocument(draft.id)!;
    const remote = new FreeformEditorSession();
    try {
      const remoteDoc = new Y.Doc();
      Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(doc));
      remote.documents.adoptDocument(draft.id, remoteDoc);
      expect(remote.plane.get(point(0))?.foregroundMode).toBe('theme');
      expect(remote.plane.get(point(1))?.foregroundMode).toBe('fixed');
    } finally {
      remote.dispose();
    }
  } finally {
    model.dispose();
  }
});

test('style state merges overlapping ranges and counts wide anchors once, including follower-only selection', () => {
  const model = fixture();
  try {
    const style = readSelectionStyle(model.plane, [range(-1, 1), range(-2, 2)]);
    expect(style.count).toBe(2);
    expect(style.attributes).toMatchObject({ bold: 'mixed', italic: 'mixed', underline: 'off' });
    expect(style.foreground).toEqual({ kind: 'mixed' });
    expect(style.background).toEqual({ kind: 'mixed' });
    expect(readSelectionStyle(model.plane, [range(-1, -1)]).attributes?.bold).toBe('on');
    expect(readSelectionStyle(model.plane, []).attributes).toBeNull();
  } finally {
    model.dispose();
  }
});

test('one style patch preserves links, other attributes, coverage holes, selection and history across ranges', () => {
  const model = fixture();
  try {
    const before = model.plane.materialize();
    const patch = planSelectionStyle(
      model.plane,
      [range(-1, -1), range(2, 2)],
      { kind: 'attributes', attributes: { underline: true, bold: false } },
      '#000000'
    );
    model.apply(patch);
    expect(model.plane.get(point(-2))).toMatchObject({
      char: '🦀',
      href: 'https://example.com',
      attrs: { underline: true },
    });
    expect(model.plane.get(point(1))).toMatchObject({
      char: '界',
      bgColor: '#0000ff',
      attrs: { italic: true, underline: true },
    });
    expect(model.plane.get(point(-1))).toBeUndefined();
    expect(model.plane.get(point(2))).toBeUndefined();
    expect(model.plane.get(point(0))).toBeUndefined();
    expect(model.plane.get(point(4))).toEqual(before.get('4,0'));
    model.commands.undo();
    expect(model.plane.materialize()).toEqual(before);
    expect(model.canUndo).toBe(false);
    model.commands.redo();
    expect(model.plane.get(point(-2))?.attrs?.underline).toBe(true);
  } finally {
    model.dispose();
  }
});

test('blank materialization and cleanup distinguish attributes, foreground, background and linked spaces', () => {
  const model = fixture();
  try {
    const apply = (change: Parameters<typeof planSelectionStyle>[2]) =>
      model.apply(planSelectionStyle(model.plane, [range(4, 6)], change, '#123456'));
    apply({ kind: 'attributes', attributes: { bold: true } });
    expect(model.plane.get(point(5))).toBeUndefined();
    apply({ kind: 'foreground', color: '#ffffff' });
    expect(model.plane.get(point(4))?.color).toBe('#ffffff');
    expect(model.plane.get(point(5))).toBeUndefined();
    apply({ kind: 'background', color: '#112233' });
    expect(model.plane.get(point(5))).toEqual({ char: ' ', color: '#123456', bgColor: '#112233' });
    apply({ kind: 'background', color: null });
    expect(model.plane.get(point(5))).toBeUndefined();
    expect(model.plane.get(point(4))?.href).toBe('https://example.com/blank');
    apply({ kind: 'attributes', attributes: { underline: true } });
    expect(model.plane.get(point(6))?.attrs?.underline).toBe(true);
    apply({ kind: 'attributes', attributes: { underline: false } });
    expect(model.plane.get(point(6))).toBeUndefined();
  } finally {
    model.dispose();
  }
});

test('Session commands preserve interaction, support native document round trips, and leave no-op history empty', () => {
  const model = fixture();
  try {
    model.selection = { anchor: point(-1), focus: point(2) };
    model.pan(10, -20);
    const interaction = structuredClone(model.getSnapshot().interaction),
      view = { ...model.viewport };
    model.commands.style({ kind: 'attributes', attributes: { strike: false } });
    expect(model.canUndo).toBe(false);
    model.commands.style({ kind: 'background', color: '#aabbcc' });
    const draft = parseCanvasDocument(
      serializeCanvasDocument(model.documents.getDocumentDraft()!)
    ).document;
    const restored = new FreeformEditorSession('', { document: draft });
    try {
      for (const [key, cell] of model.plane.materialize()) {
        const [x, y] = key.split(',').map(Number);
        expect(restored.plane.get({ x: x!, y: y! })).toEqual(cell);
      }
      expect(restored.plane.get(point(3))).toEqual({ char: ' ', color: '#000000' });
    } finally {
      restored.dispose();
    }
    expect(model.getSnapshot().interaction).toEqual(interaction);
    expect(model.viewport).toEqual(view);
    model.commands.undo();
    expect(model.canUndo).toBe(false);
  } finally {
    model.dispose();
  }
});

test('oversized or malformed requests reject atomically while Inspector queries remain bounded', () => {
  const model = fixture();
  try {
    const before = model.plane.materialize();
    const ranges = [range(-1000000, 1000000)];
    expect(readSelectionStyle(model.plane, ranges)).toMatchObject({
      limited: true,
      attributes: null,
    });
    expect(() =>
      planSelectionStyle(
        model.plane,
        ranges,
        { kind: 'attributes', attributes: { bold: true } },
        '#000000'
      )
    ).toThrow('too large');
    for (const input of [
      { kind: 'attributes', attributes: [] },
      { kind: 'attributes', attributes: { bad: true } },
      { kind: 'attributes', attributes: { bold: 1 } },
      { kind: 'foreground', color: 0 },
    ])
      expect(() => readSelectionStyleChange(input)).toThrow();
    expect(model.plane.materialize()).toEqual(before);
    expect(model.canUndo).toBe(false);
  } finally {
    model.dispose();
  }
});

test('semantic colors survive compact operations, native files, clipboard and Yjs until authored over', () => {
  const local = new FreeformEditorSession();
  const remote = new FreeformEditorSession();
  try {
    const refs = { foregroundRef: 'scope:source.python string.quoted.double.python', backgroundRef: 'role:inline-code' };
    local.apply({ rows: [{ y: 0, erase: [], spans: [
      { x: 0, text: '🦀 ', color: '#405080', ...refs },
      { x: 3, text: 'X', color: '#405080' },
      { x: 4, text: ' ', color: '#405080', foregroundRef: 'role:foreground' },
    ] }] });
    const draft = local.documents.getDocumentDraft()!;
    expect(parseCanvasDocument(serializeCanvasDocument(draft)).document.pages[0]?.grid)
      .toEqual(draft.pages[0]?.grid);
    expect(parseCanvasDocument(serializeCanvasDocument(draft, undefined, { includeColor: false }))
      .document.pages[0]?.grid?.every(([, cell]) => !cell.foregroundRef && !cell.backgroundRef)).toBe(true);
    const payload = buildClipboardPayload(local.plane, [range(0, 3)], null, '#000000')!;
    const cells = parseRichClipboardText(payload.rich!)?.richCells;
    expect(cells?.[0]).toMatchObject({ char: '🦀', ...refs });
    expect(cells?.[2]?.foregroundRef).toBeUndefined();
    const remoteDoc = new Y.Doc();
    Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(local.documents.getCollaborationDocument(draft.id)!));
    remote.documents.adoptDocument(draft.id, remoteDoc);
    expect(remote.plane.get(point(0))).toMatchObject(refs);
    expect(remote.plane.get(point(1))).toBeUndefined();
    expect(remote.plane.get(point(3))?.foregroundRef).toBeUndefined();
    local.apply(planSelectionStyle(local.plane, [range(1, 1)], {
      kind: 'foreground', color: '#405080',
    }, '#000000'));
    expect(local.plane.get(point(0))).toMatchObject({ color: '#405080', backgroundRef: refs.backgroundRef });
    expect(local.plane.get(point(0))?.foregroundRef).toBeUndefined();
    local.commands.undo();
    expect(local.plane.get(point(0))).toMatchObject(refs);
  } finally {
    remote.dispose();
    local.dispose();
  }
});
