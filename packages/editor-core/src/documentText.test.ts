import * as Y from 'yjs';
import { buildClipboardPayload } from './clipboard/payload.js';
import { expect, test } from 'vitest';
import { parseCanvasDocument, serializeCanvasDocument } from './documentText.js';
import { FreeformEditorSession } from './runtime.js';
import { parseCharDeskDocumentEnvelope } from '@chardesk/document';
import { createGridMapSource } from '@chardesk/cell-plane/grid-source';
import { exportToCharDesk } from '@chardesk/cell-plane/text';
import { parseCharDeskText } from '@chardesk/protocol';
import type { CanvasPageDraft } from './canvasDocumentModel.js';

test('native save keeps sparse padding plain while ANSI and Clipboard retain compact encoding', () => {
  const grid: NonNullable<CanvasPageDraft['grid']> = [
    ['0,0', { char: 'A', color: '#000000', attrs: { bold: true } }],
    ['5,0', { char: 'B', color: '#000000' }],
  ];
  const input = createGridMapSource(new Map(grid));
  const clipboard = buildClipboardPayload(
    input, [{ start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }], null, '#000000', 'ansi'
  );
  for (const text of [exportToCharDesk(input), clipboard!.plain]) {
    const parsed = parseCharDeskText(text, { syntax: 'ansi' });
    expect(parsed.plainText).toBe('A    B');
    expect(parsed.cells.filter(cell => cell.attrs?.bold).map(cell => cell.x)).toEqual([0, 1, 2, 3, 4]);
  }

  const source = serializeCanvasDocument({
    id: 'sparse', mode: 'freeform', activePageId: 'p',
    pages: [{ id: 'p', kind: 'cell-plane', grid }],
  });
  const restored = parseCanvasDocument(source).document.pages[0]!.grid!;
  expect(restored.map(([, cell]) => cell.char).join('')).toBe('A    B');
  expect(restored.filter(([, cell]) => cell.attrs?.bold).map(([key]) => key)).toEqual(['0,0']);
});

test.each([false, true])('native save preserves explicit styled spaces and wide offsets, fragmented=%s', fragmented => {
  const grid: NonNullable<CanvasPageDraft['grid']> = [
    ['-8,-7', { char: '界', color: '#000000', attrs: { bold: true } }],
    ['-4,-7', { char: ' ', color: '#000000', attrs: { bold: true } }],
    ['-2,-7', { char: 'B', color: '#000000' }],
    ['-1,-7', { char: ' ', color: '#123456', attrs: { italic: true } }],
  ];
  if (fragmented) grid.push(['2000000,2', { char: 'Z', color: '#000000' }]);
  const source = serializeCanvasDocument({
    id: 'offset', mode: 'freeform', activePageId: 'p',
    pages: [{ id: 'p', kind: 'cell-plane', grid }],
  });
  const restored = new Map(parseCanvasDocument(source).document.pages[0]!.grid);
  for (const [key, cell] of grid) expect(restored.get(key)).toEqual(cell);
  expect(restored.has('-7,-7')).toBe(false);
  for (const key of ['-6,-7', '-5,-7', '-3,-7']) {
    expect(restored.get(key)).toEqual({ char: ' ', color: '#000000' });
  }
});

test('versioned text keeps page identities, offsets, styles, links and anchor hierarchy', () => {
  const session = new FreeformEditorSession();
  try {
    session.commands.pointAt({ x: -5, y: -10 });
    session.commands.insert('界A');
    const address = session.documents.getActiveAddress();
    const root = session.documents.addAnchorAt(address, { x: -5, y: -10 }, 'root')!;
    session.documents.addAnchorAt(address, { x: -3, y: -10 }, 'child');
    session.documents.ensurePage(address.documentId, {
      id: 'other',
      kind: 'cell-plane',
      name: 'Second',
      size: { columns: 80, rows: 24 },
      grid: [
        [
          '10,20',
          {
            char: 'Z',
            color: '#ff0000',
            bgColor: '#0000ff',
            attrs: { bold: true },
            href: 'https://example.com',
          },
        ],
      ],
    });
    const draft = session.documents.getDocumentDraft()!;
    draft.pages[0]!.anchors![1] = { ...draft.pages[0]!.anchors![1]!, parentId: root.id };
    const source = serializeCanvasDocument(draft, 'Example');
    expect(source).toContain('chardesk: document/v2');
    expect(source.split('---\n').at(-1)).toContain('界A');
    expect(() => parseCharDeskDocumentEnvelope(source)).toThrow(
      'Unsupported CharDesk document version'
    );
    const parsed = parseCanvasDocument(source);
    expect(parsed.title).toBe('Example');
    expect(parsed.document.pages[0]!.grid?.find(([key]) => key === '-5,-10')?.[1].char).toBe('界');
    expect(parsed.document.pages[0]!.anchors).toEqual(draft.pages[0]!.anchors);
    expect(parsed.document.pages[1]).toMatchObject({
      id: 'other',
      name: 'Second',
      size: { columns: 80, rows: 24 },
    });
    expect(parsed.document.pages[1]!.grid).toEqual(draft.pages[1]!.grid);
    const restored = new FreeformEditorSession('', { document: parsed.document });
    try {
      expect(restored.plane.get({ x: -5, y: -10 })?.char).toBe('界');
      expect(restored.documents.getAnchorsAt(restored.documents.getActiveAddress())).toHaveLength(
        2
      );
    } finally {
      restored.dispose();
    }
  } finally {
    session.dispose();
  }
});

test('legacy documents remain readable with their original origin and no required metadata', () => {
  const parsed = parseCanvasDocument(
    '---\nchardesk: document/v1\nmode: freeform\ntitle: Old\n---\nA',
    'new-id'
  );
  expect(parsed.document).toMatchObject({ id: 'new-id', activePageId: 'new-id:page:main' });
  expect(parsed.document.pages[0]!.grid).toEqual([['0,0', { char: 'A', color: '#000000' }]]);
});

test('a sparse page containing only insignificant spaces still produces a valid empty document', () => {
  const source = serializeCanvasDocument({
    id: 'spaces',
    mode: 'freeform',
    activePageId: 'p',
    pages: [
      {
        id: 'p',
        kind: 'cell-plane',
        grid: [
          ['0,0', { char: ' ', color: '#000000' }],
          ['1000000,1000000', { char: ' ', color: '#000000' }],
        ],
      },
    ],
  });
  expect(parseCanvasDocument(source).document.pages[0]!.grid).toEqual([]);
});

test.each([
  { version: 2 },
  { version: 1, documentId: 'x', activePageId: 'absent', pages: [] },
  {
    version: 1,
    documentId: 'x',
    activePageId: 'p',
    pages: [{ id: 'p', origin: { x: 0.1, y: 0 } }],
  },
  {
    version: 1,
    documentId: 'x',
    activePageId: 'p',
    pages: [{ id: 'p', origin: { x: 0, y: 0 } }],
    future: true,
  },
  {
    version: 1,
    documentId: 'x',
    activePageId: 'p',
    pages: [
      {
        id: 'p',
        origin: { x: 0, y: 0 },
        fragments: [{ origin: { x: 0, y: 0 }, text: 'overwrite' }],
      },
    ],
  },
])('invalid metadata is rejected instead of partially imported: %j', (canvas) => {
  const source = `---\nchardesk: document/v2\nmode: freeform\ncanvas: ${JSON.stringify(canvas)}\n---\nA`;
  expect(() => parseCanvasDocument(source)).toThrow('Invalid or unsupported Canvas metadata');
});

test('Markdown mappings survive native save, whole moves and undo, and are retired by blank overwrite', () => {
  const session = new FreeformEditorSession();
  let reopened: FreeformEditorSession | undefined;
  try {
    const source = '## Hello';
    const position = { x: -2, y: 3, width: 8, height: 1 };
    session.apply({
      rows: [{ y: 3, erase: [], spans: [{ x: -2, text: '## Hello', color: '#000000' }] }],
      markdownBlocks: [{ source, bounds: position, lines: ['## Hello'] }],
    });
    const saved = serializeCanvasDocument(session.documents.getDocumentDraft()!);
    reopened = new FreeformEditorSession('', { document: parseCanvasDocument(saved).document });
    const address = reopened.documents.getActiveAddress();
    const blocks = () => reopened!.documents.getMarkdownBlocksAt(address);
    expect(blocks()).toMatchObject([{ source, bounds: position }]);
    expect(buildClipboardPayload(reopened.plane, [{ start: { x: -2, y: 3 }, end: { x: 5, y: 3 } }],
      null, '#000000', 'markdown', blocks())).toEqual({ plain: source, rich: null });
    reopened.selection = { anchor: { x: -2, y: 3 }, focus: { x: 5, y: 3 } };
    expect(reopened.moveSelection(5, 2)).toBe(true);
    expect(blocks()).toMatchObject([{ source, bounds: { ...position, x: 3, y: 5 } }]);

    reopened.apply({ rows: [{ y: 5, erase: [], spans: [{ x: 3, text: '        ', color: '#000000' }] }] });
    expect(blocks()).toEqual([]);
    const blank = serializeCanvasDocument(reopened.documents.getDocumentDraft()!);
    expect(blank).not.toContain('Hello');
    expect(parseCanvasDocument(blank).document.pages[0]?.markdownBlocks).toBeUndefined();

    reopened.undo();
    expect(blocks()).toMatchObject([{ source, bounds: { ...position, x: 3, y: 5 } }]);
    reopened.undo();
    expect(blocks()).toMatchObject([{ source, bounds: position }]);
    reopened.redo();
    expect(blocks()).toMatchObject([{ source, bounds: { ...position, x: 3, y: 5 } }]);
  } finally {
    reopened?.dispose();
    session.dispose();
  }
});


test('a concurrent write without a mapping retires a now-conflicting Markdown record', () => {
  const local = new FreeformEditorSession();
  const address = local.documents.getActiveAddress();
  const row = (text: string) => ({ rows: [{ y: 0, erase: [], spans: [{ x: 0, text, color: '#000000' }] }] });
  local.apply(row('Hello'));
  const fork = local.documents.forkContentDocument(address.documentId).documents;
  try {
    const localDoc = local.documents.getCollaborationDocument(address.documentId)!;
    const peerDoc = fork.getCollaborationDocument(address.documentId)!;
    local.apply({ ...row('Hello'), markdownBlocks: [{
      source: '**Hello**', bounds: { x: 0, y: 0, width: 5, height: 1 }, lines: ['Hello'],
    }] });
    expect(local.documents.getMarkdownBlocksAt(address)).toHaveLength(1);
    fork.applyCellPlanePatchAt(address, row('World'));
    Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(localDoc)));
    if (local.plane.get({x: 0, y: 0})?.char !== 'W') {
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(localDoc, Y.encodeStateVector(peerDoc)));
      fork.applyCellPlanePatchAt(address, row('World'));
      Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(localDoc)));
    }
    expect(local.plane.get({x: 0, y: 0})?.char).toBe('W');
    expect(local.documents.getMarkdownBlocksAt(address)).toEqual([]);
    local.apply(row('Hello'));
    expect(local.documents.getMarkdownBlocksAt(address)).toEqual([]);
  } finally {
    fork.dispose();
    local.dispose();
  }
});
