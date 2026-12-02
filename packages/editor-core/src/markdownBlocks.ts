import type { GridCellSource, NodeBounds, Point } from '@chardesk/cell-plane/types';
import type { CellPlanePatch } from '@chardesk/cell-plane';
import { getGraphemeCellWidth } from '@chardesk/protocol';

export type MarkdownTable = {
  align: (null | 'left' | 'right' | 'center')[];
  rows: string[][];
  fragments: (readonly [row: number, column: number, y: number, x: number, width: number])[];
};

export type MarkdownBlock = { id: string; source: string; bounds: NodeBounds; proof: string; table?: MarkdownTable };
export type MarkdownBlockSeed = Omit<MarkdownBlock, 'id' | 'proof'> & { lines?: readonly string[] };
export type MarkdownBlockChange = { id: string; value: MarkdownBlock | null };
export type CanvasContentPatch = CellPlanePatch & {
  markdownBlocks?: readonly MarkdownBlockSeed[];
  moveMarkdownBlocks?: { source: NodeBounds; delta: Point };
  replaceMarkdownBlocks?: readonly MarkdownBlock[];
};

const validBounds = (value: unknown): value is NodeBounds => {
  if (!value || typeof value !== 'object') return false;
  const { x, y, width, height } = value as NodeBounds;
  return [x, y, width, height, x + width, y + height].every(Number.isSafeInteger)
    && width > 0 && height > 0 && width * height <= 100_000;
};

function validMarkdownTable(value: unknown, bounds: NodeBounds): value is MarkdownTable {
  if (!value || typeof value !== 'object') return false;
  const { align, rows, fragments } = value as MarkdownTable;
  if (!Array.isArray(align) || !align.length ||
    !align.every(item => item === null || item === 'left' || item === 'right' || item === 'center') ||
    !Array.isArray(rows) || !rows.length || rows.length * align.length > 100_000 ||
    !rows.every(row => Array.isArray(row) && row.length === align.length &&
      row.every(cell => typeof cell === 'string' && cell.length <= 100_000 && !/[\r\n]/u.test(cell))) ||
    !Array.isArray(fragments) || fragments.length > 100_000) return false;
  const cells = new Set<number>();
  for (const span of fragments) {
    if (!Array.isArray(span) || span.length !== 5 ||
      !span.every(n => Number.isSafeInteger(n) && n >= 0)) return false;
    const [row, column, y, x, width] = span;
    if (row >= rows.length || column >= align.length || y >= bounds.height || x + width > bounds.width) return false;
    cells.add(row * align.length + column);
  }
  return cells.size === rows.length * align.length;
}

export function readMarkdownBlock(value: unknown): MarkdownBlock | null {
  if (!value || typeof value !== 'object') return null;
  const { id, bounds, source, proof, table } = value as MarkdownBlock;
  return typeof id === 'string' && id.length > 0 && id.length <= 128
    && validBounds(bounds) && typeof source === 'string' && source.length > 0 && source.length <= 100_000
    && typeof proof === 'string' && proof.length <= 2_000_000
    ? { id, bounds: { ...bounds }, source, proof, ...(validMarkdownTable(table, bounds) ? { table } : {}) } : null;
}

export function markdownBlockProof(reader: GridCellSource, bounds: NodeBounds): string {
  const entries: [number, number, string, number, string][] = [];
  reader.visit(bounds, (x, y, cell) => {
    if (x < bounds.x || x >= bounds.x + bounds.width || y < bounds.y || y >= bounds.y + bounds.height) return;
    const attrs = cell.attrs;
    const marks = (attrs?.bold ? 1 : 0) | (attrs?.italic ? 2 : 0)
      | (attrs?.strike ? 4 : 0) | (attrs?.underline ? 8 : 0);
    if (cell.char !== ' ' || cell.href) entries.push([x - bounds.x, y - bounds.y, cell.char, marks, cell.href ?? '']);
  });
  entries.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return JSON.stringify(entries);
}

export function makeMarkdownBlock(seed: MarkdownBlockSeed, id: string, reader: GridCellSource): MarkdownBlock | null {
  if (!validBounds(seed.bounds) || !seed.source.trim() || seed.source.length > 100_000) return null;
  const proof = markdownBlockProof(reader, seed.bounds);
  if (proof === '[]') return null;
  if (seed.lines) {
    const rows = Array.from({ length: seed.bounds.height }, () => Array<string>(seed.bounds.width).fill(' '));
    reader.visit(seed.bounds, (x, y, cell) => {
      const row = rows[y - seed.bounds.y];
      const column = x - seed.bounds.x;
      const width = getGraphemeCellWidth(cell.char);
      if (!row || column < 0 || column + width > row.length) return;
      row[column] = cell.char;
      for (let i = 1; i < width; i++) row[column + i] = '';
    });
    if (seed.lines.length !== rows.length || rows.some((row, i) => row.join('').trimEnd() !== seed.lines![i])) return null;
  }
  return readMarkdownBlock({ ...seed, id, proof });
}

export function liveMarkdownBlocks(values: Iterable<unknown>, reader: GridCellSource): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  for (const value of values) {
    const block = readMarkdownBlock(value);
    if (block && markdownBlockProof(reader, block.bounds) === block.proof) blocks.push(block);
  }
  return blocks.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
}

export const containsMarkdownBounds = (outer: NodeBounds, inner: NodeBounds) =>
  outer.x <= inner.x && outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;

export const intersectsMarkdownBounds = (a: NodeBounds, b: NodeBounds) =>
  a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height;

export const offsetMarkdownBlocks = (blocks: readonly MarkdownBlockSeed[], { x, y }: Point) =>
  blocks.map(block => ({ ...block, bounds: { ...block.bounds, x: block.bounds.x + x, y: block.bounds.y + y } }));

export function cropMarkdownBlock(block: MarkdownBlock, region: NodeBounds): MarkdownBlock | null {
  if (containsMarkdownBounds(region, block.bounds)) return block;
  const { bounds, table } = block;
  if (!table || !intersectsMarkdownBounds(region, bounds) ||
    region.y > bounds.y || region.y + region.height < bounds.y + bounds.height) return null;
  const left = region.x - bounds.x;
  const right = left + region.width;
  const columnState = table.align.map(() => ({ inside: false, outside: false, cuts: false }));
  for (const [, column, , x, width] of table.fragments) {
    const state = columnState[column]!;
    const inside = x >= left && (width ? x + width <= right : x < right);
    const overlaps = width > 0 && x < right && x + width > left;
    state.inside ||= inside;
    state.outside ||= !inside;
    state.cuts ||= overlaps && !inside;
  }
  if (columnState.some(state => state.cuts || state.inside && state.outside)) return null;
  const columns = columnState.flatMap((state, index) => state.inside ? [index] : []);
  if (!columns.length) return null;
  const row = (values: string[]) => '| ' + columns.map(index => values[index]!).join(' | ') + ' |';
  const alignment = table.align.map(value => value === 'left' ? ':---' :
    value === 'right' ? '---:' : value === 'center' ? ':---:' : '---');
  const source = [row(table.rows[0]!), row(alignment), ...table.rows.slice(1).map(row)].join('\n');
  const x = Math.max(bounds.x, region.x);
  return { ...block, bounds: { ...bounds, x, width: Math.min(bounds.x + bounds.width, region.x + region.width) - x }, source };
}
