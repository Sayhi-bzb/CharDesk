import { expect, test } from 'vitest';
import { CellPlaneIndex, cellPlanePatchToOperation } from './index.js';
import { exportToCharDesk } from './text.js';
import type { GridCell } from './types.js';
import { parseCharDeskTextRows } from '@chardesk/protocol';
test('sparse updates catch up resident chunks without walking the empty rectangle', () => {
  const operation = (id: string, text: string) =>
    cellPlanePatchToOperation(id, {
      rows: [0, 1_000_000].map((y) => ({
        y,
        erase: [],
        spans: [{ x: y, text, color: '#ffffff' }],
      })),
    })!;
  const plane = new CellPlaneIndex([operation('initial', 'A')]);
  try {
    expect(plane.get({ x: 0, y: 0 })?.char).toBe('A');
    expect(plane.get({ x: 1_000_000, y: 1_000_000 })?.char).toBe('A');
    expect(plane.getStats().cachedChunks).toBe(2);
    plane.append(operation('replace', 'B'));
    expect(plane.getStats().cachedChunks).toBe(2);
    expect(plane.get({ x: 0, y: 0 })?.char).toBe('B');
    expect(plane.get({ x: 1_000_000, y: 1_000_000 })?.char).toBe('B');
  } finally {
    plane.dispose();
  }
});

test('incremental chunks match cold projection across a wide cell and style updates', () => {
  const operations = [
    cellPlanePatchToOperation('initial', {
      rows: [{ y: 0, erase: [], spans: [{ x: 127, text: '界B', color: '#ff0000', bgColor: '#123456' }] }],
    })!,
    cellPlanePatchToOperation('erase', {
      rows: [{ y: 0, erase: [{ from: 128, to: 128 }], spans: [] }],
    })!,
    cellPlanePatchToOperation('write', {
      rows: [{ y: 0, erase: [], spans: [{ x: 129, text: '🦀', color: '#00ff00', preserveTargetBackground: true }] }],
    })!,
  ];
  const warm = new CellPlaneIndex(operations.slice(0, 1));
  const cold = new CellPlaneIndex(operations);
  const viewport = { x: 126, y: 0, width: 8, height: 2 };
  const read = (plane: CellPlaneIndex) => {
    const cells = new Map<string, GridCell>();
    plane.visit(viewport, (x, y, cell) => cells.set(`${x},${y}`, cell));
    return cells;
  };
  try {
    expect(read(warm).size).toBe(2);
    for (const operation of operations.slice(1)) warm.append(operation);
    expect(read(warm)).toEqual(read(cold));
    expect(warm.get({ x: 127, y: 0 })).toBeUndefined();
    expect(warm.get({ x: 129, y: 0 })?.bgColor).toBe('#123456');
  } finally {
    warm.dispose();
    cold.dispose();
  }
});

test('chunk preparation can yield across an append without publishing mixed cell revisions', () => {
  const patch = (id: string, text: string) => cellPlanePatchToOperation(id, {
    rows: [0, 1].map((y) => ({ y, erase: [], spans: [{ x: 128, text, color: '#ffffff' }] })),
  })!;
  const plane = new CellPlaneIndex([patch('initial', 'A')]);
  try {
    const work = plane.prepareChunks({ x: 128, y: 0, width: 32, height: 2 });
    expect(work.next().done).toBe(false);
    expect(plane.getStats().cachedChunks).toBe(0);
    plane.append(patch('next', 'B'));
    expect(plane.get({ x: 128, y: 0 })?.char).toBe('B');
    while (!work.next().done) continue;
    expect(plane.getStats().cachedChunks).toBe(1);
    expect(plane.get({ x: 128, y: 1 })?.char).toBe('B');
  } finally {
    plane.dispose();
  }
});
test('headless sparse projection and styled native export preserve Unicode', () => {
  const op = cellPlanePatchToOperation('test', {
    rows: [
      {
        y: -30,
        erase: [],
        spans: [{ x: -50, text: '界👩🏽‍💻', color: '#ff0000', href: 'https://example.com' }],
      },
    ],
  })!;
  const plane = new CellPlaneIndex([op]);
  try {
    expect(plane.getContentBounds()).toEqual({ x: -50, y: -30, width: 4, height: 1 });
    const text = exportToCharDesk(plane);
    const decoded = parseCharDeskTextRows(text, { syntax: 'ansi' });
    expect(decoded.diagnostics).toEqual([]);
    expect(decoded.rows[0]?.spans.map((s) => s.text).join('')).toBe('界👩🏽‍💻');
    expect(plane.get({ x: -50, y: -30 })?.href).toBe('https://example.com');
  } finally {
    plane.dispose();
  }
});

test('large-area visit uses the sparse chunk directory and never warms empty chunks', () => {
  const operation = cellPlanePatchToOperation('sparse-visit', {
    rows: [
      { y: -1000000000, erase: [], spans: [{ x: -1000000000, text: '界', color: '#000000' }] },
      { y: 1000000000, erase: [], spans: [{ x: 1000000000, text: '🦀', color: '#000000' }] },
    ],
  })!;
  const plane = new CellPlaneIndex([operation]);
  try {
    const cells: string[] = [];
    plane.visit(plane.getContentBounds()!, (x, y, cell) => cells.push(`${x},${y}:${cell.char}`));
    expect(cells.sort()).toEqual(['-1000000000,-1000000000:界', '1000000000,1000000000:🦀']);
    expect(plane.getStats().cachedChunks).toBeLessThanOrEqual(4);
    expect(plane.getStats().cachedCells).toBeLessThanOrEqual(4);
  } finally {
    plane.dispose();
  }
});
