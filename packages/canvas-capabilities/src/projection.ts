import type { CanvasSurfaceReader } from '@chardesk/cell-plane';
import type { Point } from '@chardesk/cell-plane/types';
import { getTextCellWidth } from '@chardesk/protocol';
import { CanvasWriteError, type CanvasStrokeStyle, type CanvasWriteMode } from '@chardesk/editor-core/writeText';
import type { RichTextRow } from '@chardesk/editor-core/textCommandTypes';
import { canvasWriteFormats } from './contracts.mjs';

export function parseCanvasWriteMaterial(input: Record<string, unknown>): {
  content: string;
  format: (typeof canvasWriteFormats)[number];
  writeMode: CanvasWriteMode;
  style: CanvasStrokeStyle | undefined;
} {
  const { content } = input;
  const format = input.format === undefined ? 'text' : canvasWriteFormats.find(value => value === input.format);
  const writeMode = input.writeMode === undefined
    ? 'patch'
    : input.writeMode;
  if (
    typeof content !== 'string' || !isCanvasStrokeStyle(input.style) ||
    !format ||
    (writeMode !== 'patch' && writeMode !== 'replace')
  ) throw new CanvasWriteError('invalid_input', 'Expected text, an optional style, format text|markdown|ansi, and writeMode patch|replace.');
  return { content, format, writeMode, style: input.style };
}

export function styleCanvasWriteRows(
  rows: readonly { y: number; markdownBlock?: RichTextRow['markdownBlock']; spans: readonly (Omit<RichTextRow['spans'][number], 'color'> & { color?: string })[] }[],
  style: CanvasStrokeStyle | undefined,
  fallbackColor: string,
): RichTextRow[] {
  return rows.map((row) => ({
    y: row.y,
    ...(row.markdownBlock ? { markdownBlock: row.markdownBlock } : {}),
    spans: row.spans.map((span) => ({
      ...span,
      color: (span.foregroundRef === 'role:foreground' ? style?.color : undefined) ?? span.color ?? style?.color ?? fallbackColor,
      ...(style?.color && span.foregroundRef === 'role:foreground' ? { foregroundRef: undefined } : {}),
      bgColor: span.bgColor ?? style?.bgColor,
      ...(style?.bgColor && !span.bgColor ? { backgroundRef: undefined } : {}),
      href: span.href ?? style?.href,
      attrs: style?.attrs ? { ...style.attrs, ...span.attrs } : span.attrs,
    })),
  }));
}
export const isCanvasStrokeStyle = (value: unknown): value is CanvasStrokeStyle => {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.color !== undefined && typeof candidate.color !== 'string') return false;
  if (candidate.bgColor !== undefined && typeof candidate.bgColor !== 'string') return false;
  if (candidate.href !== undefined && typeof candidate.href !== 'string') return false;
  if (
    candidate.attrs !== undefined &&
    (!candidate.attrs || typeof candidate.attrs !== 'object' || Array.isArray(candidate.attrs))
  )
    return false;
  return true;
};

export const literalRows = (
  content: string,
  style: CanvasStrokeStyle,
  fallbackColor: string
): readonly RichTextRow[] => {
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.some((line) => /\p{Cc}/u.test(line)))
    throw new CanvasWriteError(
      'invalid_input',
      'Content must be plain Unicode text; tabs and control characters are unsupported.'
    );
  return lines.flatMap((text, y) =>
    text
      ? [
          {
            y,
            spans: [
              {
                x: 0,
                text,
                width: getTextCellWidth(text),
                color: style.color ?? fallbackColor,
                ...(style.bgColor ? { bgColor: style.bgColor } : {}),
                ...(style.attrs ? { attrs: style.attrs } : {}),
                ...(style.href ? { href: style.href } : {}),
              },
            ],
          },
        ]
      : []
  );
};

export function fillRows(
  surface: CanvasSurfaceReader,
  origin: Point,
  size: readonly [number, number],
  style: CanvasStrokeStyle
): RichTextRow[] {
  const rows: RichTextRow[] = [];
  for (const row of surface.rows({ x: origin.x, y: origin.y, width: size[0]!, height: size[1]! })) {
    const spans = row.spans.flatMap((span) => {
      let x = span.x;
      return span.cells.flatMap((cell) => {
        const cellX = x;
        x += getTextCellWidth(cell.char);
        if (/^\s+$/u.test(cell.char)) return [];
        return [
          {
            x: cellX - origin.x,
            text: cell.char,
            width: getTextCellWidth(cell.char),
            color: style.color ?? cell.color,
            ...(style.color === undefined && {
              foregroundRef: cell.foregroundRef,
              foregroundMode: cell.foregroundMode,
            }),
            bgColor: style.bgColor ?? cell.bgColor,
            ...(style.bgColor === undefined && { backgroundRef: cell.backgroundRef }),
            attrs: style.attrs ?? cell.attrs,
            href: style.href ?? cell.href,
          },
        ];
      });
    });
    if (spans.length > 0) rows.push({ y: row.y - origin.y, spans });
  }

  return rows;
}
