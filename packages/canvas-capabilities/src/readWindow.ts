import { getGridCellWidth, type CanvasSurfaceReader } from '@chardesk/cell-plane';
import { intersectsMarkdownBounds, liveMarkdownBlocks, type MarkdownBlock } from '@chardesk/editor-core/markdownBlocks';
import { CANVAS_READ_CAMERA, isCanvasReadViewport, type CanvasReadViewport } from '@chardesk/editor-core/viewport';
import type { canvasReadLevels } from './contracts.mjs';
import { isCanvasCellOccupied } from './textRegion';

export type CanvasReadLevel = (typeof canvasReadLevels)[number];
export type CanvasReadOrigin = Readonly<{ x: number; y: number }>;
type ExactCanvasReadWindow = {
  viewport: CanvasReadViewport | null;
  nextViewport?: CanvasReadViewport;
  clipped?: { right: true };
  rightViewport?: CanvasReadViewport;
  markdownBlock?: {
    id: string;
    bounds: CanvasReadViewport;
    clipped: { left: boolean; right: boolean; above: boolean; below: boolean };
  };
};
export const CANVAS_EXACT_READ_LIMIT = { width: 300, height: CANVAS_READ_CAMERA.height } as const;

const rectangle = ([x, y, width, height]: CanvasReadViewport) => ({ x, y, width, height });
const tuple = ({ x, y, width, height }: ReturnType<typeof rectangle>): CanvasReadViewport =>
  [x, y, width, height];
const safeOrigin = ({ x, y }: CanvasReadOrigin): CanvasReadOrigin => ({
  x: Math.min(x, Number.MAX_SAFE_INTEGER - CANVAS_READ_CAMERA.width),
  y: Math.min(y, Number.MAX_SAFE_INTEGER - CANVAS_READ_CAMERA.height),
});

export function selectCanvasReadLevel(viewport?: CanvasReadViewport): CanvasReadLevel {
  if (!viewport || (viewport[2] <= CANVAS_EXACT_READ_LIMIT.width && viewport[3] <= CANVAS_EXACT_READ_LIMIT.height))
    return 'exact';
  return 'overview';
}

export const exactViewportSuggestion = ([x, y, width, height]: CanvasReadViewport): CanvasReadViewport =>
  [x, y, Math.min(width, CANVAS_READ_CAMERA.width), Math.min(height, CANVAS_READ_CAMERA.height)];

function cutsRightEdge(surface: CanvasSurfaceReader, viewport: CanvasReadViewport) {
  const [x, y, width, height] = viewport;
  const right = x + width;
  for (let row = y; row < y + height; row++) {
    const last = surface.get({ x: right - 1, y: row });
    if (last && isCanvasCellOccupied(last) && getGridCellWidth(last) === 2) return true;
    const firstOutside = surface.get({ x: right, y: row });
    if (!firstOutside || !isCanvasCellOccupied(firstOutside)) continue;
    if (last && isCanvasCellOccupied(last)) return true;
    if (!last && Number.isSafeInteger(right - 2)) {
      const wide = surface.get({ x: right - 2, y: row });
      if (wide && isCanvasCellOccupied(wide) && getGridCellWidth(wide) === 2) return true;
    }
  }
  return false;
}

export function resolveExactCanvasRead(
  surface: CanvasSurfaceReader,
  requested?: CanvasReadViewport,
  origin?: CanvasReadOrigin,
  markdownBlocks: readonly MarkdownBlock[] = [],
): ExactCanvasReadWindow {
  const content = surface.getContentBounds();
  if (!requested && !content) return { viewport: null };
  const point = safeOrigin(origin && [origin.x, origin.y].every(Number.isSafeInteger)
    ? origin : content ?? { x: 0, y: 0 });
  const initial = requested ?? [point.x, point.y, CANVAS_READ_CAMERA.width, CANVAS_READ_CAMERA.height] as const;
  const region = rectangle(initial);
  const overlap = (block: MarkdownBlock) => {
    const { x, y, width, height } = block.bounds;
    return (Math.min(x + width, region.x + region.width) - Math.max(x, region.x))
      * (Math.min(y + height, region.y + region.height) - Math.max(y, region.y));
  };
  const coversOrigin = ({ bounds }: MarkdownBlock) =>
    bounds.x <= region.x && bounds.x + bounds.width > region.x &&
    bounds.y <= region.y && bounds.y + bounds.height > region.y;
  const candidates = markdownBlocks.filter(block => intersectsMarkdownBounds(block.bounds, region))
    .sort((a, b) => Number(coversOrigin(b)) - Number(coversOrigin(a)) || overlap(b) - overlap(a) ||
      a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x ||
      (a.id < b.id ? -1 : Number(a.id > b.id)));
  const block = candidates.find(candidate => liveMarkdownBlocks([candidate], surface).length > 0);

  let viewport = initial;
  if (block && !requested) {
    const right = region.x + region.width;
    const left = Math.max(Math.min(region.x, block.bounds.x), right - CANVAS_EXACT_READ_LIMIT.width);
    const end = Math.min(Math.max(right, block.bounds.x + block.bounds.width), left + CANVAS_EXACT_READ_LIMIT.width);
    viewport = [left, region.y, end - left, region.height];
  }

  const [x, y, width, height] = viewport;
  const bottom = y + height;
  const clipped = block ? {
    left: block.bounds.x < x,
    right: block.bounds.x + block.bounds.width > x + width,
    above: block.bounds.y < y,
    below: block.bounds.y + block.bounds.height > bottom,
  } : undefined;
  const continuation = clipped?.below ? block?.bounds : content;
  const next = continuation && continuation.x < x + width && continuation.x + continuation.width > x &&
    continuation.y + continuation.height > bottom
      ? [x, bottom, width, Math.min(height, continuation.y + continuation.height - bottom)] as const
      : undefined;
  const right = x + width;
  const contentRight = content ? content.x + content.width : right;
  const rightClipped = contentRight > right && cutsRightEdge(surface, viewport);
  const extendedRight = Math.min(contentRight, right + CANVAS_READ_CAMERA.width, Number.MAX_SAFE_INTEGER);
  const nextLeft = Math.max(x, extendedRight - CANVAS_EXACT_READ_LIMIT.width);
  const rightViewport = [nextLeft, y, extendedRight - nextLeft, height] as const;
  return {
    viewport,
    ...(block && clipped ? { markdownBlock: { id: block.id, bounds: tuple(block.bounds), clipped } } : {}),
    ...(next && isCanvasReadViewport(next) ? { nextViewport: next } : {}),
    ...(rightClipped ? {
      clipped: { right: true },
      ...(extendedRight > right && isCanvasReadViewport(rightViewport) ? { rightViewport } : {}),
    } : {}),
  };
}
