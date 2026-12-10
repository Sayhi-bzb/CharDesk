import { describe, expect, it, vi } from 'vitest';
import { createGridSurfaceReader, type GridCell } from '@chardesk/cell-plane';
import { buildClipboardPayload } from '@chardesk/editor-core/clipboard/payload';
import { makeMarkdownBlock } from '@chardesk/editor-core/markdownBlocks';
import { parseCanvasReadRequest, readCanvasSurface } from '@chardesk/canvas-capabilities/read';
import { CANVAS_READ_IMAGE_LIMITS, captureCanvasReadImage } from '@chardesk/canvas-capabilities/readImage';

const palette = { color: '#eeeeee', background: '#111111' };
const source = () => createGridSurfaceReader(new Map<string, GridCell>([
  ['-2,-1', { char: '🦀', color: '#000000', bgColor: '#123456', attrs: { bold: true }, foregroundRef: 'role:strong' }],
  ['0,-1', { char: '界', color: '#ff0000' }],
]));
const request = (input: Record<string, unknown>) => parseCanvasReadRequest(input)!;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const host = { theme: 'dark' as const, palette, renderImage: async () => png, version: 'v1' };
const successfulRead = async (...args: Parameters<typeof readCanvasSurface>) => {
  const result = await readCanvasSurface(...args);
  if ('ok' in result) throw new Error(result.message);
  return result;
};

const readSuccessful = async (...args: Parameters<typeof readCanvasSurface>) => {
  const result = await readCanvasSurface(...args);
  if ('ok' in result) throw new Error(result.message);
  return result;
};

describe('shared Canvas read pipeline', () => {
  it('validates the new inputs without coercion', () => {
    expect(parseCanvasReadRequest({})).toMatchObject({ format: 'markdown', include: [], detail: 'auto' });
    expect(parseCanvasReadRequest({
      viewport: [-2, 1, 4, 3], include: ['storedStyle', 'semantics', 'storedStyle'], detail: 'original',
    })).toMatchObject({
      viewport: [-2, 1, 4, 3], include: ['storedStyle', 'semantics'], detail: 'original',
    });
    for (const input of [
      { format: ['text'] }, { level: 'overview' }, { detail: ['low'] }, { include: [null] }, { include: 'appearance' },
      { viewport: [Number.MAX_SAFE_INTEGER, 0, 1, 1] }, { representation: 'rows' }, { unknown: true },
      { bounds: [-2, 1, 4, 3] }, { version: 'local-only' }, { canvasId: '' }, { pageId: '' },
      { scope: 'viewport' }, { scope: 'canvas', level: 'exact' }, { scope: 'canvas', viewport: [0, 0, 2, 2] },
    ]) expect(parseCanvasReadRequest(input)).toBeNull();
  });

  it('widens once for a verified block and continues down with the same columns', async () => {
    const grid = new Map<string, GridCell>([
      ['20,2', { char: 'A', color: '#111111' }],
      ['138,2', { char: '🦀', color: '#111111' }],
      ['135,50', { char: '下', color: '#111111' }],
      ['141,0', { char: 'B', color: '#111111' }],
      ['130,0', { char: 'C', color: '#111111' }],
      ['209,0', { char: 'D', color: '#111111' }],
    ]);
    const surface = createGridSurfaceReader(grid);
    const first = makeMarkdownBlock({ bounds: { x: 20, y: 2, width: 120, height: 60 }, source: 'FULL SOURCE' }, 'a', surface)!;
    const second = makeMarkdownBlock({ bounds: { x: 130, y: 0, width: 80, height: 1 }, source: 'OTHER BLOCK' }, 'b', surface)!;
    const options = { ...host, origin: { x: 0, y: 0 }, markdownBlocks: [first, second] };
    const initial = await readSuccessful(surface, request({}), options, true);
    expect(initial).toMatchObject({
      level: 'exact', viewport: [0, 0, 140, 40], nextViewport: [0, 40, 140, 22],
      markdownBlock: { id: 'a', clipped: { left: false, right: false, above: false, below: true } },
      snapshot: { cells: expect.arrayContaining([{ x: 138, y: 2, width: 2, char: '🦀' }]) },
    });
    expect(initial).not.toHaveProperty('sampleSize');
    expect(initial).not.toHaveProperty('mode');
    expect(initial).not.toMatchObject({ content: expect.stringContaining('FULL SOURCE') });
    expect(initial).not.toMatchObject({ content: expect.stringContaining('OTHER BLOCK') });
    const next = await readCanvasSurface(surface, request({ viewport: initial.nextViewport, format: 'text' }), options);
    expect(next).toMatchObject({ level: 'exact', viewport: [0, 40, 140, 22], content: expect.stringContaining('下') });
    expect(next).not.toHaveProperty('nextViewport');
    expect(await readCanvasSurface(surface, request({ viewport: [138, 2, 2, 1], format: 'text' }), options))
      .toMatchObject({ viewport: [138, 2, 2, 1], content: '🦀', markdownBlock: { clipped: { left: true, below: true } } });
    grid.set('138,2', { char: 'X', color: '#111111' });
    expect(await readCanvasSurface(surface, request({}), options)).toMatchObject({ viewport: [0, 0, 100, 40] });
  });

  it('caps expansion, widens left when needed, and preserves legacy overview levels', async () => {
    const grid = new Map<string, GridCell>([
      ['-110,0', { char: 'L', color: '#111111' }],
      ['20,0', { char: 'A', color: '#111111' }],
      ['400,0', { char: 'R', color: '#111111' }],
    ]);
    const surface = createGridSurfaceReader(grid);
    const block = makeMarkdownBlock({ bounds: { x: -110, y: 0, width: 511, height: 1 }, source: 'WIDE' }, 'wide', surface)!;
    const options = { ...host, origin: { x: 0, y: 0 }, markdownBlocks: [block] };
    expect(await readCanvasSurface(surface, request({}), options))
      .toMatchObject({ level: 'exact', viewport: [-110, 0, 300, 40], markdownBlock: { clipped: { left: false, right: true } } });
    expect(await readCanvasSurface(surface, request({ viewport: [0, 0, 301, 40], level: 'exact' }), options))
      .toMatchObject({ ok: false, code: 'read_limit', nextViewport: [0, 0, 100, 40] });
    for (const level of ['projection', 'density']) {
      const view = await readCanvasSurface(surface, request({ level, viewport: [0, 0, 20, 1] }), options);
      expect(view).toMatchObject({ level, viewport: [0, 0, 20, 1], nextViewport: [0, 0, 20, 1] });
      expect(view).not.toMatchObject({ content: expect.stringContaining('sampleSize') });
    }
  });

  it('switches overview rendering by scale and gives an absolute viewport for a sparse corner', async () => {
    const surface = createGridSurfaceReader(new Map<string, GridCell>([
      ['-20,-10', { char: 'A', color: '#111111' }],
      ['-19,-10', { char: 'B', color: '#111111' }],
      ['680,240', { char: '🦀', color: '#111111' }],
    ]));
    const overview = await successfulRead(surface, request({ scope: 'canvas', level: 'overview' }), host);
    expect(overview).toMatchObject({
      level: 'overview', scope: 'canvas', viewport: [-20, -10, 702, 251], sampleSize: 8,
      regions: [[-20, -10, 100, 40], [582, 201, 100, 40]], nextViewport: [-20, -10, 100, 40],
      content: expect.stringContaining('░'),
    });
    const corner = overview.regions![1];
    expect(await successfulRead(surface, request({ viewport: corner, level: 'exact', format: 'text' }), host))
      .toMatchObject({ viewport: corner, content: expect.stringContaining('🦀') });
    expect(await successfulRead(surface, request({ viewport: [-20, -10, 4, 2], level: 'overview' }), host))
      .toMatchObject({ level: 'overview', sampleSize: 2, content: expect.stringContaining('▀') });
    const empty = await successfulRead(createGridSurfaceReader(new Map()), request({ scope: 'canvas' }), host);
    expect(empty).toMatchObject({ level: 'overview', viewport: null, regions: [], content: '' });
    expect(empty).not.toHaveProperty('nextViewport');
  });

  it('returns a smaller retry window when exact style data exceeds the response budget', async () => {
    const grid = new Map<string, GridCell>();
    for (let y = 0; y < 40; y++) for (let x = 0; x < 300; x++)
      grid.set(`${x},${y}`, { char: 'x', color: '#111111', href: `https://example.test/${'a'.repeat(72)}${x % 2}` });
    expect(await readCanvasSurface(
      createGridSurfaceReader(grid),
      request({ viewport: [0, 0, 300, 40], format: 'text', include: ['storedStyle'] }),
      host,
    )).toMatchObject({ ok: false, code: 'read_limit', nextViewport: [0, 0, 300, 20] });
  });

  it('returns exact whitespace and retains the anchors of partial wide cells in the Code snapshot', async () => {
    const viewport = [-1, -1, 2, 2];
    const result = await readCanvasSurface(source(), request({ viewport, format: 'text' }), host, true);
    expect(result).toMatchObject({
      viewport, version: 'v1', level: 'exact', content: '  \n  ',
      snapshot: { rows: ['  ', '  '], cells: [
        { x: -2, y: -1, char: '🦀', width: 2 }, { x: 0, y: -1, char: '界', width: 2 },
      ] },
    });
    expect(await readCanvasSurface(source(), request({ viewport: [0, 0, 1, 41] }), host))
      .toMatchObject({ level: 'overview', regions: [] });
  });

  it('reports a cut right edge separately from the exact cells and offers an overlapping read', async () => {
    const grid = new Map<string, GridCell>();
    const sourceText = 'DB_LAG_MS=180 REF=D4P9';
    [...sourceText].forEach((char, offset) => grid.set(`${40 + offset},4`, { char, color: '#111111' }));
    grid.set('42,6', { char: 'B', color: '#111111' });
    const surface = createGridSurfaceReader(grid);

    const first = await successfulRead(surface, request({ viewport: [0, 4, 60, 1], format: 'text' }), host, true);
    expect(first).toMatchObject({
      content: `${' '.repeat(40)}DB_LAG_MS=180 REF=D4`,
      clipped: { right: true },
      rightViewport: [0, 4, 62, 1],
      nextViewport: [0, 5, 60, 1],
      contentBlocks: expect.arrayContaining([{ type: 'note', text: expect.stringContaining('… Content continues to the right.') }]),
    });
    expect(first.snapshot?.rows).toEqual([first.content]);
    const continued = await successfulRead(surface, request({ viewport: first.rightViewport, format: 'text' }), host);
    expect(continued.content).toBe(`${' '.repeat(40)}${sourceText}`);
    expect(continued.version).toBe(first.version);
    expect(continued.clipped).toBeUndefined();
    expect(continued.rightViewport).toBeUndefined();
    expect(continued.contentBlocks.every((block) => !('text' in block) || !block.text.includes('…'))).toBe(true);
  });

  it('detects a split wide glyph and keeps the continuation within the exact read limit', async () => {
    const grid = new Map<string, GridCell>([
      ['299,0', { char: '🦀', color: '#111111' }],
      ['399,0', { char: 'X', color: '#111111' }],
    ]);
    const surface = createGridSurfaceReader(grid);
    const first = await successfulRead(surface, request({ viewport: [0, 0, 300, 1], format: 'text' }), host);
    expect(first).toMatchObject({ clipped: { right: true }, rightViewport: [100, 0, 300, 1] });
    expect(first.content).toBe(' '.repeat(300));
    const continued = await successfulRead(surface, request({ viewport: first.rightViewport, format: 'text' }), host);
    expect(continued.content).toContain('🦀');
    expect(continued.clipped).toBeUndefined();
  });

  it('leaves a complete edge unmarked when unrelated Cells are outside the viewport', async () => {
    const surface = createGridSurfaceReader(new Map<string, GridCell>([
      ['4,0', { char: 'A', color: '#111111' }],
      ['7,0', { char: 'B', color: '#111111' }],
      ['5,1', { char: 'C', color: '#111111' }],
    ]));
    const result = await successfulRead(surface, request({ viewport: [0, 0, 5, 2], format: 'text' }), host);
    expect(result.clipped).toBeUndefined();
    expect(result.rightViewport).toBeUndefined();
  });

  it('projects semantic Markdown with appearance and stored style available independently', async () => {
    const surface = source();
    const renderImage = vi.fn(host.renderImage);
    const defaults = await successfulRead(surface, request({}), { ...host, renderImage });
    expect(defaults.contentBlocks).toEqual([{ type: 'text', text: '**🦀**界' }]);
    expect(defaults).not.toHaveProperty('spans');
    const read = async (color: string) => successfulRead(
      surface, request({ include: ['appearance', 'semantics', 'storedStyle'] }),
      { ...host, palette: { ...palette, resolveColor: (ref) => ref === 'role:strong' ? color : undefined } }
    );
    const light = await read('#551122');
    const dark = await read('#ffaaaa');
    expect(light.content).toBe(dark.content);
    expect(light).toMatchObject({ spans: [
      { x: -2, width: 2, attributes: {
        semantics: { bold: true }, storedStyle: { color: '#000000', foregroundRef: 'role:strong' },
        appearance: { foreground: '#551122', background: '#123456' },
      } },
      { x: 0, width: 2 },
    ] });
    expect(dark).toMatchObject({ spans: [{ attributes: { appearance: { foreground: '#ffaaaa' } } }, {}] });
    expect(renderImage).not.toHaveBeenCalled();
  });

  it('shares clipped inline semantics and exact spatial fallback with the clipboard', async () => {
    const viewport = [0, 0, 2, 2] as const;
    const selection = [{ start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }];
    const grid = new Map<string, GridCell>([
      ['0,0', { char: 'a', color: '#000000' }],
      ['1,0', { char: 'b', color: '#000000', attrs: { bold: true } }],
      ['2,0', { char: 'c', color: '#000000', attrs: { bold: true } }],
      ['0,1', { char: 'd', color: '#000000' }],
      ['1,1', { char: 'e', color: '#000000' }],
    ]);
    const check = async (expected: string) => {
      const surface = createGridSurfaceReader(grid);
      expect(buildClipboardPayload(surface, selection, null, '#000000', 'markdown')).toEqual({ plain: expected, rich: null });
      expect((await successfulRead(surface, request({ viewport }), host)).content).toBe(expected);
    };
    await check('a**b**\nde');
    grid.set('0,1', { char: '│', color: '#000000' });
    grid.delete('1,1');
    await check('```text\nab\n│ \n```');
  });

  it('captures the resolved palette and visual cells before asynchronous image rendering', async () => {
    const surface = source();
    let resume!: (bytes: Uint8Array) => void;
    const renderImage = vi.fn(() => new Promise<Uint8Array>(resolve => { resume = resolve; }));
    const pending = readCanvasSurface(surface, request({ viewport: [-1, -1, 3, 1], format: 'image', detail: 'low' }), {
      ...host, renderImage, palette: { ...palette, resolveColor: () => '#ffaaaa' },
    }, true);
    delete surface.get({ x: -2, y: -1 })!.attrs!.bold;
    resume(png);
    expect(renderImage).toHaveBeenCalledWith(expect.objectContaining({
      width: 27, height: 20, entries: expect.arrayContaining([
        expect.objectContaining({ x: -9, cell: expect.objectContaining({ color: '#ffaaaa', attrs: { bold: true }, width: 2 }) }),
      ]),
    }));
    expect(await pending).toMatchObject({
      image: { mimeType: 'image/png', width: 27, height: 20, scale: 1 },
      contentBlocks: [{ type: 'image' }], snapshot: { rows: [' 界'] },
    });
  });

  it('caps large sparse rasters and falls back with an actionable note', async () => {
    const surface = source();
    const plan = captureCanvasReadImage(surface, [-100, -100, 1_000_000_000, 1_000_000_000], 'original', palette);
    expect(plan.width).toBeLessThanOrEqual(CANVAS_READ_IMAGE_LIMITS.edge);
    expect(plan.height).toBeLessThanOrEqual(CANVAS_READ_IMAGE_LIMITS.edge);
    expect(plan.width * plan.height).toBeLessThanOrEqual(CANVAS_READ_IMAGE_LIMITS.pixels);
    expect(plan.entries).toHaveLength(2);
    for (const renderImage of [
      async () => null,
      async () => { throw new Error('Host unavailable'); },
      async () => new Uint8Array(CANVAS_READ_IMAGE_LIMITS.bytes + 1),
    ]) {
      const result = await successfulRead(surface, request({ format: 'image' }), { ...host, renderImage });
      expect(result).not.toHaveProperty('image');
      expect(result.contentBlocks).toMatchObject([{ type: 'note', text: expect.stringContaining('Image unavailable') }]);
    }
    const renderImage = vi.fn(host.renderImage);
    const empty = await successfulRead(createGridSurfaceReader(new Map()), request({ format: 'image' }), { ...host, renderImage });
    expect(empty.viewport).toBeNull();
    expect(renderImage).not.toHaveBeenCalled();
  });
});
