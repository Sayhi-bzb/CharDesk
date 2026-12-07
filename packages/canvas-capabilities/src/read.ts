import type { CanvasSurfaceReader } from '@chardesk/cell-plane';
import { projectArtifactColors, type ArtifactColorPalette } from '@chardesk/cell-plane/artifact-style';
import { captureMarkdownCells, markdownCellSemantics, exportMarkdownRegion, type MarkdownGridCell } from '@chardesk/editor-core/markdownExport';
import { resolveCharDeskCanvasCellVisual } from '@chardesk/rendering/canvas';
import { isCanvasReadViewport, readCanvasViewport, type CanvasReadViewport, type CanvasReadImageDetail } from './readViewport';
import { CANVAS_READ_IMAGE_LIMITS, captureCanvasReadImage, type CanvasReadImageRenderer } from './readImage';
import { canvasReadFormats, canvasReadIncludes, canvasReadLevels } from './contracts.mjs';
import { CANVAS_EXACT_READ_LIMIT, exactViewportSuggestion, resolveExactCanvasRead, selectCanvasReadLevel, type CanvasReadLevel, type CanvasReadOrigin } from './readWindow';
import type { AgentToolContentBlock } from './types';
import { readCanvasTextRegion } from './textRegion';

export type CanvasReadRequest = Readonly<{
  canvasId?: string;
  pageId?: string;
  viewport?: CanvasReadViewport;
  scope?: 'canvas';
  level?: CanvasReadLevel;
  format: (typeof canvasReadFormats)[number];
  include: readonly (typeof canvasReadIncludes)[number][];
  detail: CanvasReadImageDetail;
}>;
export const INVALID_CANVAS_READ = Object.freeze({
  ok: false,
  code: 'invalid_input',
  message: 'Use viewport [x,y,width,height] for an exact read or an overview, or scope:"canvas" for a whole-page overview. Pass only one of scope and viewport.',
});

const isChoice = <T extends string>(value: unknown, choices: readonly T[]): value is T =>
  choices.some((choice) => choice === value);

export function parseCanvasReadRequest(input: Record<string, unknown>): CanvasReadRequest | null {
  const { canvasId, pageId, viewport, scope, level, format = 'markdown', include = [], detail = 'auto' } = input;
  if (
    Object.keys(input).some(key => !['canvasId', 'pageId', 'viewport', 'scope', 'level', 'format', 'include', 'detail'].includes(key)) ||
    (canvasId !== undefined && (typeof canvasId !== 'string' || !canvasId)) ||
    (pageId !== undefined && (typeof pageId !== 'string' || !pageId)) ||
    (viewport !== undefined && !isCanvasReadViewport(viewport)) ||
    (scope !== undefined && (scope !== 'canvas' || viewport !== undefined || (level !== undefined && level !== 'overview'))) ||
    (level === 'overview' && scope === undefined && viewport === undefined) ||
    (level !== undefined && !isChoice(level, canvasReadLevels)) ||
    !isChoice(format, canvasReadFormats) ||
    !Array.isArray(include) || include.length > canvasReadIncludes.length ||
    !include.every(item => isChoice(item, canvasReadIncludes)) ||
    !isChoice(detail, ['low', 'high', 'original', 'auto'])
  ) return null;
  return { canvasId, pageId, viewport, scope, level, format, include: [...new Set(include)], detail };
}

export type CanvasReadAppearance = Readonly<{
  theme: 'light' | 'dark';
  palette: ArtifactColorPalette;
}>;
function attributes(
  cell: MarkdownGridCell,
  include: CanvasReadRequest['include'],
  palette: ArtifactColorPalette,
  display: CanvasSurfaceReader
) {
  const { x, y, width, char, ...stored } = cell;
  const displayed = include.includes('appearance') && (display.getCell({ x, y }) ?? cell);
  const visual = displayed && resolveCharDeskCanvasCellVisual(
    { text: char, width: width === 2 ? 2 : 1, fontRoute: 'text', ...projectArtifactColors(displayed, palette.resolveColor), attrs: displayed.attrs },
    palette
  );
  return {
    ...(include.includes('semantics') ? { semantics: markdownCellSemantics(cell) } : {}),
    ...(include.includes('storedStyle') ? { storedStyle: stored } : {}),
    ...(visual ? { appearance: { foreground: visual.color, background: visual.bgColor ?? palette.background } } : {}),
  };
}

function readSpans(cells: readonly MarkdownGridCell[], include: CanvasReadRequest['include'], palette: ArtifactColorPalette, display: CanvasSurfaceReader) {
  const spans: Array<{ x: number; y: number; width: number; attributes: ReturnType<typeof attributes> }> = [];
  for (const cell of cells) {
    const data = attributes(cell, include, palette, display);
    if (Object.values(data).every(value => Object.keys(value).length === 0)) continue;
    const previous = spans.at(-1);
    if (previous && previous.y === cell.y && previous.x + previous.width === cell.x &&
      JSON.stringify(previous.attributes) === JSON.stringify(data)) previous.width += cell.width;
    else spans.push({ x: cell.x, y: cell.y, width: cell.width, attributes: data });
  }
  return spans;
}

const base64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

const readLimit = (message: string, nextViewport?: CanvasReadViewport) =>
  ({ ok: false as const, code: 'read_limit' as const, message, nextViewport });
const responseBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export async function readCanvasSurface(
  surface: CanvasSurfaceReader,
  request: CanvasReadRequest,
  host: CanvasReadAppearance & {
    target?: { canvasId?: string; pageId?: string };
    version?: string;
    display?: CanvasSurfaceReader;
    origin?: CanvasReadOrigin;
    markdownBlocks?: readonly import('@chardesk/editor-core/markdownBlocks').MarkdownBlock[];
    renderImage: CanvasReadImageRenderer;
  },
  codeSnapshot = false
) {
  const { format, include, detail } = request;
  const display = host.display ?? surface;
  const automaticLevel = selectCanvasReadLevel(request.viewport);
  const level = request.level ?? (request.scope === 'canvas' ? 'overview' : automaticLevel);
  if (level === 'exact' && automaticLevel !== 'exact' && request.viewport) {
    return readLimit(`Exact reads support at most ${CANVAS_EXACT_READ_LIMIT.width}×${CANVAS_EXACT_READ_LIMIT.height} Cells. Read a smaller viewport.`, exactViewportSuggestion(request.viewport));
  }
  const exactWindow = level === 'exact'
    ? resolveExactCanvasRead(surface, request.viewport, host.origin, host.markdownBlocks) : undefined;
  const projection = level === 'exact' ? undefined : readCanvasViewport(surface, request.viewport, {
    includeStyles: false, includeSamplingDetails: false, overviewMode: level,
  });
  const exact = exactWindow?.viewport ?? null;
  const viewport = exact ?? projection?.viewport ?? null;
  const regions = level === 'overview' ? projection?.regions ?? [] : undefined;
  const nextViewport = regions ? regions[0]
    : exactWindow?.nextViewport ?? (projection?.viewport ? exactViewportSuggestion(projection.viewport) : undefined);
  const capture = !!exact && (codeSnapshot || format === 'markdown' || include.length > 0);
  const cells = exact && capture ? captureMarkdownCells(surface, exact) : [];
  const rows = exact && (codeSnapshot || format !== 'image')
    ? readCanvasTextRegion(surface, { x: exact[0], y: exact[1], width: exact[2], height: exact[3] }, { includeWhitespace: true }).text.map(row => row.join(''))
    : [];
  const markdown = exact && format === 'markdown'
    ? exportMarkdownRegion(surface, exact, host.markdownBlocks, { captured: { rows, cells } })
    : undefined;
  const content = format === 'image' ? '' : projection?.content ?? markdown?.content ?? rows.join('\n');
  const contentBlocks: AgentToolContentBlock[] = [];
  if (format !== 'image') {
    const context = viewport ? `viewport=[${viewport.join(',')}] · ${level}` : 'Empty Canvas';
    contentBlocks.push({ type: 'text', text: format === 'markdown' && level === 'exact' ? content : [context, content].filter(Boolean).join('\n') });
    if (markdown?.spatial) contentBlocks.push({ type: 'note', text: 'Spatial layout is present. Read text or image for coordinates and placement.' });
  }
  const selectedBlock = exactWindow?.markdownBlock;
  const clippedEdges = selectedBlock && Object.entries(selectedBlock.clipped)
    .filter(([, clipped]) => clipped).map(([edge]) => edge);
  if (format !== 'image' && selectedBlock && clippedEdges?.length) contentBlocks.push({
    type: 'note',
    text: `Markdown block [${selectedBlock.bounds.join(',')}] extends ${clippedEdges.join(', ')} beyond this viewport.`,
  });
  if (format !== 'image' && regions?.length) contentBlocks.push({
    type: 'note',
    text: `Exact read viewports: ${regions.map(region => `[${region.join(',')}]`).join(' ')}`,
  });
  if (format !== 'image' && nextViewport && !regions) contentBlocks.push({
    type: 'note',
    text: `${level === 'exact' ? 'Continue below' : 'Read at the exact level'} with viewport=[${nextViewport.join(',')}].`,
  });
  const rightViewport = exactWindow?.rightViewport;
  if (exactWindow?.clipped?.right) contentBlocks.push({
    type: 'note',
    text: `… Content continues to the right.${rightViewport ? ` Read with viewport=[${rightViewport.join(',')}].` : ''}`,
  });
  const spans = include.length && exact ? readSpans(cells, include, host.palette, display) : undefined;
  const snapshot = codeSnapshot && level === 'exact' ? { rows, cells: cells.map(cell => ({
    x: cell.x, y: cell.y, width: cell.width, char: cell.char, ...attributes(cell, include, host.palette, display),
  })) } : undefined;
  let image: { mimeType: 'image/png'; width: number; height: number; scale: number } | undefined;
  if (format === 'image' && viewport) {
    const plan = captureCanvasReadImage(display, viewport, detail, host.palette);
    try {
      const bytes = await host.renderImage(plan);
      if (bytes && bytes.length > 0 && bytes.length <= CANVAS_READ_IMAGE_LIMITS.bytes) {
        image = { mimeType: 'image/png', width: plan.width, height: plan.height, scale: plan.scale };
        contentBlocks.push({ type: 'image', ...image, data: base64(bytes) });
      }
    } catch { /* empty */ }
  }
  if (format === 'image' && !image) contentBlocks.push({ type: 'note', text: 'Image unavailable. Try a smaller viewport or use text.' });
  const metadata = {
    ...host.target, viewport, version: host.version ?? null, format, level,
    ...(request.scope ? { scope: request.scope } : {}),
    ...(regions ? { ...(projection?.viewport ? { sampleSize: projection.sampleSize } : {}), regions } : {}),
    ...(nextViewport ? { nextViewport } : {}),
    ...(exactWindow?.clipped ? { clipped: exactWindow.clipped } : {}),
    ...(rightViewport ? { rightViewport } : {}),
    ...(selectedBlock ? { markdownBlock: selectedBlock } : {}),
    ...(projection && format === 'image' ? { navigation: projection.content } : {}),
    ...(markdown ? { markdownProjection: true, spatial: markdown.spatial } : {}),
    ...(spans ? { spans } : {}),
    ...(image ? { image } : {}),
    content,
  };
  const response = { ...metadata, contentBlocks, ...(snapshot ? { snapshot } : {}) };
  if (image && responseBytes(response) > CANVAS_READ_IMAGE_LIMITS.responseBytes) {
    const limited = { ...response, contentBlocks: [{ type: 'note', text: 'Image exceeds response budget. Try a smaller viewport or lower detail.' }] as AgentToolContentBlock[] };
    delete limited.image;
    if (responseBytes(limited) <= CANVAS_READ_IMAGE_LIMITS.responseBytes) return limited;
  } else if (image || responseBytes(response) <= (codeSnapshot ? 1024 : 384) * 1024) {
    return response;
  }
  const smaller: CanvasReadViewport | undefined = exact ? [
    exact[0], exact[1], exact[3] > 1 ? exact[2] : Math.max(1, Math.floor(exact[2] / 2)),
    Math.max(1, Math.floor(exact[3] / 2)),
  ] : nextViewport;
  return readLimit('Read exceeds the response budget. Choose a smaller viewport or request fewer attributes.', smaller);
}
