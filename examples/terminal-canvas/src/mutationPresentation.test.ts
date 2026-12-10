import { expect, test } from 'bun:test';
import type { CellPlaneOperation } from '@chardesk/cell-plane';
import type { CanvasMutationActivityEvent } from '@chardesk/local-runtime/agents';
import { MutationPresentation } from '../../../packages/terminal/src/mutationPresentation.ts';

const operation = (x: number, text: string, href?: string): CellPlaneOperation => ({
  id: text,
  bounds: { x: -2, y: 0, width: 40, height: 1 },
  rows: [{ y: 0, erase: [{ from: -2, to: 37 }], spans: [{ x, text, color: '#eeeeee', href }] }],
});
const event = (
  before: CellPlaneOperation,
  after: CellPlaneOperation,
  writtenCells = 4
): Exclude<CanvasMutationActivityEvent, { kind: 'code' }> => ({
  kind: 'write',
  canvasId: 'canvas',
  documentId: 'document',
  pageId: 'page',
  version: 'version',
  agent: { id: 'writer', name: 'Writer' },
  bounds: before.bounds,
  before,
  after,
  writtenCells,
});
const viewport = { x: 0, y: 0, width: 40, height: 4 };

test('overlapping old and new graphemes form one indivisible reveal unit', () => {
  const presentation = new MutationPresentation(
    event(operation(0, '🦀', 'https://old.example'), operation(0, 'AB', 'https://new.example')),
    viewport
  );
  expect(presentation.units).toBe(1);
  expect(presentation.group(1, 0, 1)).toMatchObject({ x: 0, width: 2 });
  const cells: Array<{ x: number; char: string; href?: string }> = [];
  presentation.visit((x, _y, cell) => cells.push({ x, char: cell.char, href: cell.href }));
  expect(cells).toEqual([{ x: 0, char: '🦀', href: undefined }]);
  presentation.sample(1, 600);
  cells.length = 0;
  presentation.visit((x, _y, cell) => cells.push({ x, char: cell.char, href: cell.href }));
  expect(cells).toEqual([
    { x: 0, char: 'A', href: 'https://new.example' },
    { x: 1, char: 'B', href: 'https://new.example' },
  ]);
});

test('wide glyphs at the left viewport boundary and ZWJ emoji stay whole', () => {
  const presentation = new MutationPresentation(
    event(operation(-1, ''), operation(-1, '🦀👨‍👩‍👧‍👦界')),
    viewport
  );
  expect(presentation.units).toBe(3);
  expect(presentation.group(0, 0, 1)).toMatchObject({ x: -1, width: 2, unit: 0 });
  expect(presentation.group(2, 0, 1)).toMatchObject({ x: 1, width: 2, unit: 1 });
  presentation.sample(2, 400);
  const chars: string[] = [];
  presentation.visit((_x, _y, cell) => chars.push(cell.char));
  expect(chars).toEqual(['🦀', '👨‍👩‍👧‍👦']);
});

test('offscreen writes and oversized views avoid materializing a presentation', () => {
  const change = event(operation(500, ''), operation(500, 'far'));
  expect(new MutationPresentation(change, viewport).units).toBe(0);
  expect(new MutationPresentation(change, { x: 0, y: 0, width: 1000, height: 1000 }).units).toBe(0);
});

test('the read camera cell budget is the inclusive character-to-line boundary', () => {
  const before = operation(0, '');
  const after = operation(0, 'text');
  expect(new MutationPresentation(event(before, after, 4000), viewport).mode).toBe('character');
  expect(new MutationPresentation(event(before, after, 4001), viewport).mode).toBe('line');
  expect(new MutationPresentation({ ...event(before, after, 4000), kind: 'render' }, viewport).mode).toBe('character');
  expect(new MutationPresentation({ ...event(before, after, 4001), kind: 'render' }, viewport).mode).toBe('line');
  expect(new MutationPresentation({ ...event(before, after, 4000), kind: 'fill' }, viewport).mode).toBe('line');
  expect(new MutationPresentation({ ...event(before, after, 4001), kind: 'fill' }, viewport).mode).toBe('line');
  const erased = (text: string) => {
    const bounds = { x: 0, y: 0, width: 4001, height: 1 };
    const before: CellPlaneOperation = {
      id: 'before',
      bounds,
      rows: [{ y: 0, erase: [], spans: [{ x: 0, text, color: '#eeeeee' }] }],
    };
    const after: CellPlaneOperation = {
      id: 'after',
      bounds,
      rows: [{ y: 0, erase: [{ from: 0, to: 4000 }], spans: [] }],
    };
    return new MutationPresentation({ ...event(before, after, 0), kind: 'erase' }, viewport);
  };
  const wideText = '🦀'.repeat(2000);
  expect(erased(wideText).mode).toBe('character');
  expect(erased(wideText + 'A').mode).toBe('line');
});

test('forward render payloads do not animate unchanged glyphs outside the inverse footprint', () => {
  const before: CellPlaneOperation = {
    id: 'inverse',
    bounds: { x: 5, y: 0, width: 1, height: 1 },
    rows: [{ y: 0, erase: [], spans: [{ x: 5, text: 'A', color: '#eeeeee' }] }],
  };
  const presentation = new MutationPresentation(
    { ...event(before, operation(0, 'KEEP B')), kind: 'render' },
    viewport
  );
  expect(presentation.units).toBe(1);
  expect(presentation.group(0, 0, 1)).toBeUndefined();
  expect(presentation.feedback).toBeNull();
  presentation.sample(1, 600);
  expect(presentation.feedback).toEqual({ x: 5, y: 0, width: 1, height: 1 });
});

test('Code Mode counts changed Cells across the commit even outside the viewport', () => {
  const bounds = { x: 0, y: 0, width: 4001, height: 1 };
  const initial: CellPlaneOperation = {
    id: 'original',
    bounds,
    rows: [{ y: 0, erase: [{ from: 0, to: 4000 }], spans: [] }],
  };
  const code = (text: string) => new MutationPresentation({
    ...event(initial, {
      id: 'changed',
      bounds,
      rows: [{ y: 0, erase: [], spans: [{ x: 0, text, color: '#eeeeee' }] }],
    }),
    kind: 'code',
  }, viewport);
  const wideText = '🦀'.repeat(2000);
  expect(code(wideText).mode).toBe('character');
  expect(code(wideText + 'A').mode).toBe('line');
});

test('line feedback covers sparse spaces across one row, and erase stays bottom-up', () => {
  const make = (first: string, second: string): CellPlaneOperation => ({
    id: first,
    bounds: { x: 0, y: 0, width: 6, height: 2 },
    rows: [first, second].map((text, y) => ({
      y,
      erase: [{ from: 0, to: 5 }],
      spans: [
        { x: 0, text: text[0]!, color: '#eeeeee' },
        { x: 5, text: text[1]!, color: '#eeeeee' },
      ],
    })),
  });
  const before = make('AZ', 'BY');
  const render = new MutationPresentation(
    { ...event(before, make('CX', 'DW'), 4001), kind: 'render' },
    viewport
  );
  expect(render.units).toBe(2);
  render.sample(0, 300);
  expect(render.feedbackRegions).toEqual([{ x: 0, y: 0, width: 6, height: 1 }]);
  expect(render.group(2, 0, 1)).toBeUndefined();
  expect(render.revealDuration).toBe(600);
  expect(render.duration).toBe(1200);
  render.sample(0, 600);
  expect(render.feedbackRegions.map(row => row.y)).toEqual([0, 1]);
  render.sample(0, 900);
  expect(render.feedbackRegions).toEqual([{ x: 0, y: 1, width: 6, height: 1 }]);
  render.sample(0, 1199);
  expect(render.feedbackRegions).toEqual([{ x: 0, y: 1, width: 6, height: 1 }]);
  render.sample(0, 1200);
  expect(render.feedbackRegions).toEqual([]);
  const erased: CellPlaneOperation = {
    id: 'erase',
    bounds: before.bounds,
    rows: [0, 1].map((y) => ({ y, erase: [{ from: 0, to: 5 }], spans: [] })),
  };
  const characterErase = new MutationPresentation({ ...event(before, erased, 0), kind: 'erase' }, viewport);
  expect(characterErase.mode).toBe('character');
  expect(characterErase.revealDuration).toBe(600);
  expect(characterErase.duration).toBe(1200);
  characterErase.sample(2, 300);
  expect(characterErase.feedback).toEqual({ x: 0, y: 1, width: 6, height: 1 });
  const remaining: number[] = [];
  characterErase.visit((_x, y) => remaining.push(y));
  expect(remaining).toEqual([0, 0]);
  characterErase.sample(3, 450);
  expect(characterErase.feedbackRegions).toEqual([
    { x: 0, y: 1, width: 6, height: 1 },
    { x: 5, y: 0, width: 1, height: 1 },
  ]);
  characterErase.sample(4, 1200);
  expect(characterErase.feedbackRegions).toEqual([]);
});

test('a character write keeps its whole revealed prefix and holds the completed line for 600 ms', () => {
  const text = 'ABCDEFGHIJKLMNOPQRSTUVWX';
  const presentation = new MutationPresentation(event(operation(0, ''), operation(0, text)), viewport);
  expect(presentation.revealDuration).toBe(1800);
  expect(presentation.duration).toBe(2400);
  presentation.sample(20, 1500);
  expect(presentation.feedbackRegions).toEqual([{ x: 0, y: 0, width: 20, height: 1 }]);
  presentation.sample(24, 2399);
  expect(presentation.feedbackRegions).toEqual([{ x: 0, y: 0, width: 24, height: 1 }]);
  presentation.sample(24, 2400);
  expect(presentation.feedbackRegions).toEqual([]);
});

test('a character restore keeps feedback on earlier restored cells beyond twelve glyphs', () => {
  const before = operation(0, '012345678901234567890123');
  const after = operation(0, 'ABCDEFGHIJKLMNOPQRSTUVWX');
  const restore = new MutationPresentation({ ...event(before, after), kind: 'restore' }, viewport);
  expect(restore.revealDuration).toBe(1800);
  restore.sample(20, 1500);
  expect(restore.feedbackRegions).toEqual([{ x: 0, y: 0, width: 20, height: 1 }]);
  restore.sample(24, 2399);
  expect(restore.feedbackRegions).toEqual([{ x: 0, y: 0, width: 24, height: 1 }]);
  restore.sample(24, 2400);
  expect(restore.feedbackRegions).toEqual([]);
});
