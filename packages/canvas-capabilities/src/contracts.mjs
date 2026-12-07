const cellStyle = { type: 'object', properties: {
  color: { type: 'string', description: 'Foreground CSS color.' },
  bgColor: { type: 'string', description: 'Background CSS color.' },
  href: { type: 'string' },
  attrs: { type: 'object', properties: Object.fromEntries(
    ['bold','italic','underline','strike','inverse'].map(key => [key,{type:'boolean'}])
  ), additionalProperties: false },
}, additionalProperties: false };

export const canvasSearchContextPadding = Object.freeze({ x: 100, y: 40 });
export const canvasReadFormats = Object.freeze(['markdown', 'text', 'image']);
export const canvasReadLevels = Object.freeze(['exact', 'overview', 'projection', 'density']);
export const canvasReadIncludes = Object.freeze(['semantics', 'storedStyle', 'appearance']);
export const canvasScriptRegions = Object.freeze({
  canvas_read: ['viewport'],
  canvas_search: ['viewport'],
  canvas_fill: ['at', 'size'],
  canvas_erase: ['at', 'size'],
});

const baseToolContracts = [
  {
    name: 'canvas_code', title: 'Run Canvas code', readOnly: false,
    description: 'Run bounded JavaScript against one Canvas page. Use script or local scriptRef. Preview is the default and reads its own draft edits; apply commits projection edits as one undoable operation. Results identify the scriptHash; mutation receipts include impact and persistence (saved, pending, failed, unavailable). Pending means the projection was applied and durability is still being retried. Return a JSON-compatible value. Failed method calls throw with error.code. The sandbox has no DOM, network, filesystem, or arbitrary MCP access.',
    inputSchema: { type: 'object', properties: {
      script: { type: 'string', minLength: 1, maxLength: 32768 },
      scriptRef: { type: 'string', minLength: 1, description: 'Local UTF-8 JavaScript file path. Mutually exclusive with script; same 32768-character script limit. Use the same file after edits.' },
      canvasId: { type: 'string', minLength: 1 },
      pageId: { type: 'string', minLength: 1, description: 'Pin the script to a Slide page.' },
      mode: { type: 'string', enum: ['preview', 'apply'], default: 'preview' },
      timeoutMs: { type: 'integer', minimum: 50, maximum: 10000, default: 2000 },
    }, oneOf: [{ required: ['script'] }, { required: ['scriptRef'] }], additionalProperties: false },
  },
  {
    name: 'canvas_erase', title: 'Erase Canvas region', readOnly: false,
    description: 'Erase whole logical Cells, including characters, backgrounds, text attributes and links. Styled spaces count as Cells. A wide glyph is one logical Cell and is removed as a whole even if the requested region intersects only its trailing column; returned bounds cover the actual footprint. Checkpoint-capable hosts report changed and return operationId only for an undoable committed change.',
    inputSchema: { type: 'object', properties: {
      at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }, canvasId: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
    }, required: ['at', 'size'], additionalProperties: false },
  },
  {
    name: 'canvas_fill', title: 'Style Canvas region', readOnly: false,
    description: 'Apply one style to existing characters in a rectangular Projection region without changing their characters. Results report styled Cell counts/bounds and an operationId when the edit can be undone with canvas_undo.',
    inputSchema: { type: 'object', properties: {
      at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }, canvasId: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }, style: cellStyle,
    }, required: ['at', 'size', 'style'], additionalProperties: false },
  },
  {
    name: 'canvas_undo', title: 'Undo Canvas operation', readOnly: false,
    description: 'Undo one latest Canvas mutation returned by a canvas_* tool or Canvas Code. Pass the returned operationId. Undo is scoped to the selected Canvas/page and is rejected when a later edit has already been made.',
    inputSchema: { type: 'object', properties: {
      operationId: { type: 'string', minLength: 1 }, canvasId: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1 },
    }, required: ['operationId'], additionalProperties: false },
  },
  {
    name: 'canvas_manage', title: 'Manage Canvases', readOnly: false,
    description: 'Manage Scene and Slide page lifecycle. Supports Scene list/create/duplicate/rename/archive and Slide page list/create/rename/duplicate/delete/reorder. Each Slide page has a stable pageId and name.',
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'create', 'duplicate', 'rename', 'archive', 'list_pages', 'create_page', 'rename_page', 'duplicate_page', 'delete_page', 'reorder_page'] },
      canvasId: { type: 'string', minLength: 1, description: 'Optional short persistent Canvas ID.' }, includeArchived: { type: 'boolean', default: false, description: 'Include archived Canvases in list results.' }, name: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1 }, afterPageId: { type: 'string', minLength: 1 }, index: { type: 'integer', minimum: 0 },
      mode: { type: 'string', enum: ['freeform', 'slide'] },
    }, required: ['action'], additionalProperties: false },
  },
  {
    name: 'canvas_read', title: 'Read Canvas', readOnly: true,
    description: 'Use exact to read Cells or overview to navigate. Pass viewport [x,y,width,height] for a region, or scope:"canvas" for an overview of all content on the page. With neither, read the current 100×40 exact window, widening once for an intersecting Markdown block, up to 300 columns. Overview returns absolute regions for follow-up exact reads. Use nextViewport to continue below or zoom in. When clipped.right is true, read rightViewport to recover the cut content. Omit canvasId for the active Canvas; use pageId for a Slide.',
    inputSchema: { type: 'object', properties: {
      canvasId: { type: 'string', minLength: 1, description: 'Optional persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      viewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
      scope: { type: 'string', enum: ['canvas'], description: 'Whole-page content overview. Use without viewport or bounds.' },
      format: { type: 'string', enum: canvasReadFormats, default: 'markdown' },
      level: { type: 'string', enum: canvasReadLevels, description: 'Prefer exact or overview. Auto-selected when omitted. Projection and density are legacy levels.' },
      include: { type: 'array', items: { enum: canvasReadIncludes }, maxItems: 3, default: [], description: 'Optional Cell spans with semantic attributes, stored styles, or current display colors.' },
      detail: { type: 'string', enum: ['low', 'high', 'original', 'auto'], default: 'auto', description: 'Image resolution. Defaults to auto.' },
    }, additionalProperties: false },
    outputSchema: {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          properties: {
            viewport: { type: ['array', 'null'], items: { type: 'integer' }, minItems: 4, maxItems: 4 },
            version: { type: ['string', 'null'] },
            format: { enum: canvasReadFormats },
            content: { type: 'string' },
            level: { enum: canvasReadLevels, description: 'Exact content or a navigation overview. Legacy requests keep their requested level.' },
            scope: { const: 'canvas' },
            sampleSize: { type: 'integer', minimum: 2, description: 'Side length of each overview tile in original Cells.' },
            regions: { type: 'array', maxItems: 9, items: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 }, description: 'Absolute viewports containing content for exact follow-up reads.' },
            nextViewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: 'Viewport for the next read. On errors, retry with this smaller range.' },
            clipped: {
              type: 'object',
              properties: { right: { const: true } },
              required: ['right'],
              description: 'Present when visible Cells continue across the right edge of an exact read.',
            },
            rightViewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: 'An overlapping exact viewport that continues to the right.' },
            markdownBlock: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
                clipped: { type: 'object', properties: {
                  left: { type: 'boolean' }, right: { type: 'boolean' },
                  above: { type: 'boolean' }, below: { type: 'boolean' },
                }, required: ['left', 'right', 'above', 'below'] },
              },
              required: ['id', 'bounds', 'clipped'],
              description: 'Selected Markdown block, its full bounds, and edges outside this read.',
            },
            spans: {
              type: 'array',
              items: { type: 'object', properties: {
                x: { type: 'integer' }, y: { type: 'integer' },
                width: { type: 'integer', minimum: 1 }, attributes: { type: 'object' },
              }, required: ['x', 'y', 'width', 'attributes'] },
            },
            image: {
              type: 'object',
              properties: {
                mimeType: { const: 'image/png' }, width: { type: 'integer', minimum: 1 },
                height: { type: 'integer', minimum: 1 }, scale: { type: 'number', exclusiveMinimum: 0 },
              },
              required: ['mimeType', 'width', 'height', 'scale'],
            },
          },
          required: ['viewport', 'version', 'format', 'content', 'level'],
        },
        {
          type: 'object',
          properties: {
            ok: { const: false }, code: { type: 'string' }, message: { type: 'string' },
            nextViewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: 'Viewport for the next read. On errors, retry with this smaller range.' },
          },
          required: ['ok', 'code', 'message'],
        },
      ],
    },
  },
  {
    name: 'canvas_search', title: 'Search Canvas text', readOnly: true,
    description: 'Search rendered Scene text at Cell precision. Pass pageId for a specific Slide page. Literal and case-sensitive matching is the default; regex, ignoreCase, viewport, and continuation are supported. Optional context adds bounded surrounding text to matches and requires read access.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', minLength: 1, maxLength: 4096 },
      canvasId: { type: 'string', minLength: 1, description: 'Optional short persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      regex: { type: 'boolean', default: false }, ignoreCase: { type: 'boolean', default: false },
      viewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
      after: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      context: { type: 'object', properties: {
        paddingX: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.x },
        paddingY: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.y },
      }, required: ['paddingX', 'paddingY'], additionalProperties: false },
    }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'canvas_write', title: 'Write Canvas text', readOnly: false,
    description: 'Write text or formatted material at [x,y] in the Projection layer. Pass pageId for a specific Slide page. Provide content or a local sourceRef. Format defaults to raw and also accepts markdown, ansi, and auto. The optional style supplies defaults for new Cells. Patch is the default and skips unstyled whitespace. Replace writes material whitespace within its footprint. Results report affected Cells and persistence. Checkpoint-capable hosts also report changed and an operationId for undo. Use canvas_fill to style existing characters.',
    inputSchema: { type: 'object', properties: {
      at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      canvasId: { type: 'string', minLength: 1, description: 'Optional short persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      content: { type: 'string', description: 'Inline text or material. Mutually exclusive with sourceRef.' },
      sourceRef: { type: 'string', minLength: 1, description: 'Local UTF-8 text file. Mutually exclusive with content.' },
      format: { type: 'string', enum: ['auto', 'raw', 'ansi', 'markdown'], default: 'raw' },
      writeMode: { type: 'string', enum: ['replace', 'patch'], default: 'patch' },
      style: cellStyle,
    }, required: ['at'], additionalProperties: false },
  },
];

const scriptResults = {
  canvas_read: '{ viewport: Bounds | null; scope?: "canvas"; sampleSize?: number; regions?: Bounds[]; nextViewport?: Bounds; clipped?: { right: true }; rightViewport?: Bounds; markdownBlock?: { id: string; bounds: Bounds; clipped: { left: boolean; right: boolean; above: boolean; below: boolean } }; level: "exact" | "overview" | "projection" | "density"; content: string; version: string | null; rows(): string[]; columns(): CellSlot[][]; cells(): Cell[] }',
  canvas_search: '{ matches: { origin: Point; bounds: Bounds; content: string; context?: { viewport: Bounds; content: string } }[]; next: Point | null; contextTruncated?: boolean }',
  canvas_write: '{ bounds: Bounds | null; writtenCells: number }',
  canvas_fill: '{ bounds: Bounds | null; styledCells: number }',
  canvas_erase: '{ bounds: Bounds | null; erasedCells: number }',
};

function scriptType(schema) {
  if (schema.enum) return schema.enum.map(value => JSON.stringify(value)).join(' | ');
  if (schema.type === 'object') return scriptObject(schema.properties, schema.required);
  if (schema.type === 'integer') return 'number';
  if (schema.type === 'array') {
    if (schema.items?.enum) return `(${scriptType(schema.items)})[]`;
    return schema.minItems === 4 ? 'Bounds' : 'Point';
  }
  return schema.type;
}

function scriptObject(properties, required = []) {
  return '{ ' + Object.entries(properties).map(([name, schema]) =>
    `${name}${required.includes(name) ? '' : '?'}: ${scriptType(schema)}`
  ).join('; ') + ' }';
}

const scriptSignatures = Object.entries(scriptResults).map(([name, result]) => {
  const { properties, required = [] } = baseToolContracts.find(tool => tool.name === name).inputSchema;
  const region = canvasScriptRegions[name] ?? [];
  const params = Object.fromEntries(Object.entries(properties).filter(([key]) =>
    key !== 'sourceRef' && !region.includes(key)
  ));
  const mandatory = required.filter(key => !region.includes(key));
  if (region.length) {
    params.bounds = { type: 'array', minItems: 4 };
    if (region.some(key => required.includes(key))) mandatory.push('bounds');
  }
  if ('content' in params) mandatory.push('content');
  return `canvas.${name.slice('canvas_'.length)}(input: ${scriptObject(params, mandatory)}): Promise<${result}>`;
});

export const localToolContracts = baseToolContracts.map(tool => tool.name === 'canvas_code' ? {
  ...tool,
  description: [
    tool.description,
    'Methods take ordinary objects. Point = [x, y]; Bounds = [x, y, width, height]; Cell has x, y, width, char and optional semantics, storedStyle, and appearance. CellSlot has kind cell, continuation (with anchor), or empty. Methods return at least the fields below.',
    ...scriptSignatures,
    'canvas.withOrigin([x,y]) returns read, search, write, fill, and erase using that numeric origin. Only position inputs shift. Sizes, output coordinates, and search after remain in their existing form. Pass returned ranges to the base canvas methods.',
    'Exact reads support up to 300×40 Cells. Use rightViewport for content cut at the right edge and nextViewport to continue below or zoom in. Rows preserve spaces; join with "\\n" and use raw/replace to copy them. Manage, undo, and clipboard are also available under canvas.',
  ].join('\n'),
} : tool);

export const tools = localToolContracts.map(({ readOnly, ...tool }) => ({
  ...tool,
  annotations: { readOnlyHint: readOnly },
}));

export const toolNames = new Set(tools.map(({ name }) => name));

export const permissionFor = (name, input) => name === 'canvas_read' || name === 'clipboard_read' ? 'read'
  : name === 'canvas_search' ? 'search'
    : name === 'canvas_manage' && ['list', 'list_pages'].includes(input?.action) ? 'inspect' : 'write';

export const permissionsFor = (name, input) => name === 'canvas_search' && input?.context !== undefined
  ? ['search', 'read']
  : [permissionFor(name, input)];
