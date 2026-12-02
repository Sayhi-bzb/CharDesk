import { containsMarkdownBounds, cropMarkdownBlock, intersectsMarkdownBounds, liveMarkdownBlocks, type MarkdownBlock } from './markdownBlocks.js';
import type { GridCell, GridCellSource } from '@chardesk/cell-plane/types';
import { getGraphemeCellWidth } from '@chardesk/protocol';
import type { CanvasReadViewport } from './viewport.js';

export type MarkdownGridCell = GridCell & { x: number; y: number; width: number };

const role = (cell: GridCell) => cell.foregroundRef?.replace(/^role:(?:graph-)?/, '');
const language = (cell: GridCell) => /^scope:source\.([a-z0-9_+-]+)(?: |$)/i.exec(cell.foregroundRef ?? '')?.[1];

export function markdownCellSemantics(cell: GridCell) {
  const meaning = role(cell);
  const lang = language(cell);
  return {
    ...(cell.attrs?.bold ? { bold: true } : {}),
    ...(cell.attrs?.italic ? { italic: true } : {}),
    ...(cell.attrs?.strike ? { strike: true } : {}),
    ...(cell.attrs?.underline ? { underline: true } : {}),
    ...(cell.href ? { href: cell.href } : {}),
    ...(meaning === 'inline-code' ? { code: 'inline' } : {}),
    ...(meaning === 'heading-marker' ? { headingMarker: true } : {}),
    ...(lang ? { code: 'block', language: lang } : {}),
  };
}

const escapeMarkdown = (text: string) => text.replace(/[\\`*_~[\]<>|]/g, '\\$&');
const fenceFor = (text: string, min = 1) =>
  '`'.repeat(Math.max(min, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)));
const safeLink = (href: string) =>
  href && !/[\p{Cc}]/u.test(href) && (!/^[a-z][a-z0-9+.-]*:/i.test(href) || /^(https?|mailto):/i.test(href));

function markdownRun(text: string, cell: MarkdownGridCell) {
  const padding = /^(\s*)(.*?)(\s*)$/u.exec(text);
  if (!padding?.[2]) return text;
  const [, before, body, after] = padding;
  const tags = markdownCellSemantics(cell);
  let value = escapeMarkdown(body);
  if (tags.code === 'inline') {
    const fence = fenceFor(body);
    const pad = body.startsWith('`') || body.endsWith('`') ? ' ' : '';
    value = fence + pad + body + pad + fence;
  }
  if (tags.bold) value = '**' + value + '**';
  if (tags.italic) value = '*' + value + '*';
  if (tags.strike) value = '~~' + value + '~~';
  if (tags.href && safeLink(tags.href)) {
    const target = tags.href.replace(/[\s<>()\\]/gu, char => encodeURIComponent(char).replace(/[()]/g, c => c === '(' ? '%28' : '%29'));
    value = '[' + value + '](<' + target + '>)';
  }
  return before + value + after;
}

export function markdownPhysicalRows(
  cells: readonly MarkdownGridCell[],
  [x, y, width, height]: CanvasReadViewport
): string[] {
  const rows = Array.from({ length: height }, () => Array<string>(width).fill(' '));
  for (const cell of cells) {
    const column = cell.x - x;
    const row = rows[cell.y - y];
    if (!row || column < 0 || column + cell.width > width) continue;
    row[column] = cell.char;
    for (let offset = 1; offset < cell.width; offset++) row[column + offset] = '';
  }
  return rows.map(row => row.join(''));
}

export function exportMarkdownRegion(
  reader: GridCellSource,
  viewport: CanvasReadViewport,
  blocks: readonly MarkdownBlock[] = [],
  options: {
    captured?: { rows: readonly string[]; cells: readonly MarkdownGridCell[] };
    proofReader?: GridCellSource;
  } = {},
) {
  const [x, y, width, height] = viewport;
  const cells = options.captured?.cells ?? captureMarkdownCells(reader, viewport);
  const rows = options.captured?.rows ?? markdownPhysicalRows(cells, viewport);
  const region = { x, y, width, height };
  const candidates = blocks.filter(block => intersectsMarkdownBounds(region, block.bounds));
  const selected = liveMarkdownBlocks(candidates, options.proofReader ?? reader).flatMap(block => {
    const cropped = cropMarkdownBlock(block, region);
    return cropped ? [cropped] : [];
  }).filter(({ bounds }) =>
    cells.every(cell => cell.y < bounds.y || cell.y >= bounds.y + bounds.height ||
      cell.char === ' ' || containsMarkdownBounds(bounds, { ...cell, height: 1 }))
  );
  if (!selected.length || selected.some((block, i) => i > 0 &&
    selected[i - 1]!.bounds.y + selected[i - 1]!.bounds.height > block.bounds.y)) {
    return projectMarkdownRegion(rows, cells, viewport);
  }
  let from = y;
  let spatial = false;
  const output: string[] = [];
  const appendCells = (to: number) => {
    if (to <= from) return;
    const result = projectMarkdownRegion(rows.slice(from - y, to - y), cells, [x, from, width, to - from]);
    if (result.content) output.push(result.content);
    spatial ||= result.spatial;
  };
  for (const block of selected) {
    appendCells(block.bounds.y);
    output.push(block.source);
    from = block.bounds.y + block.bounds.height;
  }
  appendCells(y + height);
  return { content: output.join('\n\n'), spatial };
}

export function projectMarkdownRegion(rows: readonly string[], cells: readonly MarkdownGridCell[], [x, y, width, height]: CanvasReadViewport) {
  const lines: MarkdownGridCell[][] = Array.from({ length: height }, () => []);
  for (const cell of cells) if (cell.x >= x && cell.x + cell.width <= x + width) lines[cell.y - y]?.push(cell);
  const codeLanguage = lines.map(line => {
    const words = line.filter(cell => cell.char.trim());
    const kind = words[0] && language(words[0]);
    return kind && words.every(cell => language(cell) === kind) ? kind : undefined;
  });
  const output: string[] = [];
  let spatial = false;
  for (let row = 0; row < height; row++) {
    const lang = codeLanguage[row];
    if (lang) {
      const block = [rows[row]!.trimEnd()];
      while (codeLanguage[row + 1] === lang) block.push(rows[++row]!.trimEnd());
      const fence = fenceFor(block.join('\n'), 3);
      output.push(fence + lang, ...block, fence);
      continue;
    }
    const line = lines[row]!;
    let text = '';
    let heading = '';
    let col = x;
    for (let i = 0; i < line.length;) {
      const first = line[i++]!;
      const key = JSON.stringify(markdownCellSemantics(first));
      let run = first.char;
      let end = first.x + first.width;
      while (line[i]?.x === end && JSON.stringify(markdownCellSemantics(line[i]!)) === key) {
        const next = line[i++]!;
        run += next.char;
        end += next.width;
      }
      text += ' '.repeat(first.x - col);
      if (!text.trim() && role(first) === 'heading-marker' && /^#{1,6}\s*$/u.test(run)) {
        heading = run.trim() + ' ';
      } else {
        text += markdownRun(run, first);
      }
      col = end;
    }
    if (line.some(cell => ['table-header', 'table-separator'].includes(role(cell) ?? '')) ||
      /\S {2,}\S|[\u2500-\u259f]|^ {4,}\S/u.test(rows[row]!.trimEnd())) spatial = true;
    output.push(heading ? heading + text.trim() : text.trim().replace(/^(?:[#>+-](?=\s)|\d+[.)](?=\s))/u, match =>
      /^\d/u.test(match) ? match.slice(0, -1) + '\\' + match.slice(-1) : '\\' + match));
  }
  if (spatial) {
    const text = rows.join('\n');
    const fence = fenceFor(text, 3);
    return { content: fence + 'text\n' + text + '\n' + fence, spatial };
  }
  return { content: output.join('\n').trim(), spatial };
}

export function captureMarkdownCells(surface: GridCellSource, [x, y, width, height]: CanvasReadViewport) {
  const cells: MarkdownGridCell[] = [];
  const left = x > Number.MIN_SAFE_INTEGER ? x - 1 : x;
  surface.visit({ x: left, y, width: width + x - left, height }, (cellX, cellY, cell) => {
    const occupancy = getGraphemeCellWidth(cell.char);
    if (occupancy > 0 && cellX + occupancy > x)
      cells.push({ ...cell, ...(cell.attrs ? { attrs: { ...cell.attrs } } : {}), x: cellX, y: cellY, width: occupancy });
  });
  return cells.sort((a, b) => a.y - b.y || a.x - b.x);
}
