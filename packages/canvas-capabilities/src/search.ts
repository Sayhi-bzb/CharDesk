import type { CanvasSurfaceReader } from '@chardesk/cell-plane';
import {
  searchCanvasSurface,
  type CanvasSearchMatch,
  type CanvasSearchOptions,
} from '@chardesk/editor-core/search';
import { CANVAS_READ_CAMERA, isCanvasReadViewport, type CanvasReadViewport } from '@chardesk/editor-core/viewport';
import { canvasSearchContextPadding } from './contracts.mjs';
import { readCanvasTextRegion } from './textRegion';

export type CanvasSearchContext = Readonly<{ paddingX: number; paddingY: number }>;
type SearchContextMatch = CanvasSearchMatch & {
  context?: { viewport: CanvasReadViewport; content: string };
};

const MAX_CONTEXT_WINDOWS = 3;
const MAX_CONTEXT_BYTES = 12 * 1024;

export function isCanvasSearchContext(value: unknown): value is CanvasSearchContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { paddingX, paddingY } = value as Record<string, unknown>;
  return Object.keys(value).length === 2 &&
    typeof paddingX === 'number' && Number.isSafeInteger(paddingX) && paddingX >= 0 && paddingX <= canvasSearchContextPadding.x &&
    typeof paddingY === 'number' && Number.isSafeInteger(paddingY) && paddingY >= 0 && paddingY <= canvasSearchContextPadding.y;
}

function contextAxis(origin: number, size: number, padding: number, limit: number, min: number, max: number) {
  const desiredStart = origin - padding;
  const desiredEnd = origin + size + padding;
  const start = Math.max(desiredStart, min, Math.min(origin, origin + size - limit));
  const end = Math.min(desiredEnd, max, start + limit);
  return { start, size: end - start, clipped: start !== desiredStart || end !== desiredEnd };
}

export function searchCanvasWithContext(
  surface: CanvasSurfaceReader,
  query: string,
  options: CanvasSearchOptions & { context?: CanvasSearchContext },
) {
  const result = searchCanvasSurface(surface, query, options);
  if (!options.context) return result;

  const { paddingX, paddingY } = options.context;
  const min = Number.MIN_SAFE_INTEGER;
  const max = Number.MAX_SAFE_INTEGER;
  const [left, top, width, height] = options.viewport ?? [min, min, 0, 0];
  const right = options.viewport ? left + width : max;
  const bottom = options.viewport ? top + height : max;
  const encoder = new TextEncoder();
  let remainingBytes = MAX_CONTEXT_BYTES;
  let contextTruncated = result.matches.length > MAX_CONTEXT_WINDOWS;
  const matches = result.matches.map((match, index): SearchContextMatch => {
    if (index >= MAX_CONTEXT_WINDOWS) return match;
    const [x, y, w, h] = match.bounds;
    const horizontal = contextAxis(x, w, paddingX, CANVAS_READ_CAMERA.width, left, right);
    const vertical = contextAxis(y, h, paddingY, CANVAS_READ_CAMERA.height, top, bottom);
    const viewport = [horizontal.start, vertical.start, horizontal.size, vertical.size] as const;
    if (!isCanvasReadViewport(viewport)) {
      contextTruncated = true;
      return match;
    }
    const { text } = readCanvasTextRegion(surface, {
      x: viewport[0], y: viewport[1], width: viewport[2], height: viewport[3],
    });
    const content = text.map((line) => line.join('').replace(/ +$/u, '')).join('\n');
    const bytes = content.length > remainingBytes ? Infinity : encoder.encode(content).length;
    if (bytes > remainingBytes) {
      contextTruncated = true;
      return match;
    }
    remainingBytes -= bytes;
    if (horizontal.clipped || vertical.clipped) contextTruncated = true;
    return { ...match, context: { viewport, content } };
  });
  return { ...result, matches, contextTruncated };
}
