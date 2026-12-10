const cellStyle = { type: 'object', properties: {
  color: { type: 'string', description: 'Foreground CSS color.' },
  bgColor: { type: 'string', description: 'Background CSS color.' },
  href: { type: 'string' },
  attrs: { type: 'object', properties: Object.fromEntries(
    ['bold','italic','underline','strike','inverse'].map(key => [key,{type:'boolean'}])
  ), additionalProperties: false },
}, additionalProperties: false };

const cellCoordinate = { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER };
const cellDimension = { ...cellCoordinate, minimum: 1 };
const cellTuple = (prefixItems, items = cellCoordinate) => ({
  type: 'array', prefixItems, items, minItems: prefixItems.length, maxItems: prefixItems.length,
});
export const cellPointSchema = cellTuple([cellCoordinate, cellCoordinate]);
export const cellSizeSchema = cellTuple([cellDimension, cellDimension], cellDimension);
export const cellBoundsSchema = cellTuple([...cellPointSchema.prefixItems, ...cellSizeSchema.prefixItems]);
export const canvasRecoveryProperties = {
  canvasId: { type: 'string' },
  pageId: { type: 'string' },
  documentId: { type: 'string' },
  requestId: { type: 'string' },
  recoveredCanvasId: { type: 'string' },
  baseVersion: { type: 'string' },
  currentVersion: { type: 'string' },
  nextViewport: cellBoundsSchema,
  fields: { type: 'array', items: { type: 'string' }, description: 'JSON Pointers to input fields involved in the error.' },
};
export const canvasFailureSchema = {
  type: 'object',
  properties: {
    ok: { const: false }, code: { type: 'string' }, message: { type: 'string' },
    effects: { type: 'array', items: { type: 'string' } }, ...canvasRecoveryProperties,
  },
  required: ['ok', 'code', 'message'],
  additionalProperties: false,
};
export const canvasFailure = (code, message, details) => ({ ...details, ok: false, code, message });
export function canvasRequestIdentity(input) {
  const identity = {};
  for (const key of ['canvasId', 'pageId', 'requestId']) {
    if (typeof input?.[key] === 'string' && input[key]) identity[key] = input[key];
  }
  return identity;
}
const boundsInput = { ...cellBoundsSchema, description: 'Cell bounds [x,y,width,height]. Coordinates can be negative. Width and height must be positive. The right and bottom edges must be safe integers.' };
const legacyViewport = { ...boundsInput, description: 'Legacy alias for bounds.' };
export const canvasSummarySchema = {
  type: 'object',
  properties: {
    canvasId: { type: 'string' }, name: { type: 'string' }, mode: { enum: ['freeform', 'slide'] },
    active: { type: 'boolean' }, archived: { type: 'boolean' }, editable: { type: 'boolean' },
  },
  required: ['canvasId', 'name', 'mode', 'active', 'archived', 'editable'],
  additionalProperties: false,
};
export const canvasCellCounts = Object.freeze({
  written: 'Number of Cell positions written, including each occupied column of a wide character.',
  styled: 'Number of Cell positions styled, including each occupied column of a wide character.',
  affected: 'Number of logical Cells affected. A wide character counts once.',
});
const viewportExclusion = { not: { required: ['bounds', 'viewport'] } };
const baseVersionInput = { type: 'string', minLength: 1, description: 'Expected content version from a read, search, or preview, usually a v- reference. A mismatch prevents the edit.' };
const versionOutput = { type: ['string', 'null'], description: 'Content version reference scoped to the returned Canvas.' };
const mutationRegion = {
  oneOf: [
    { required: ['bounds'], not: { anyOf: [{ required: ['at'] }, { required: ['size'] }] } },
    { required: ['at', 'size'], not: { required: ['bounds'] } },
  ],
};

const inlineOrReference = (inline, reference) => [{ required: [inline] }, { required: [reference] }];
const nonblankName = { type: 'string', minLength: 1, pattern: '\\S' };
const canvasActions = [
  ['list', [], ['includeArchived']],
  ['create', [], ['name', 'mode']],
  ['duplicate', [], ['name']],
  ['rename', ['name']],
  ['archive', []],
];
const manageActions = [...canvasActions,
  ['list_pages', []],
  ['create_page', [], ['name', 'afterPageId']],
  ['rename_page', ['pageId', 'name']],
  ['duplicate_page', ['pageId']],
  ['delete_page', ['pageId']],
  ['reorder_page', ['pageId', 'index']],
];
const historyActions = [
  ['undo', ['operationId'], ['pageId']],
  ['list', [], ['agentId', 'before', 'limit']],
  ['show', ['version'], ['bounds', 'viewport', 'offset', 'limit']],
  ['revert', ['version'], ['mode']],
];

function actionInputs(properties, actions) {
  return actions.map(([action, required, optional = []]) => ({
    properties: {
      action: { const: action },
      ...Object.fromEntries(Object.keys(properties).filter(key =>
        key !== 'action' && key !== 'canvasId' && !required.includes(key) && !optional.includes(key)
      ).map(key => [key, false])),
    },
    required: ['action', ...required],
  }));
}

const manageProperties = {
  action: { type: 'string', enum: manageActions.map(([action]) => action) },
  canvasId: { type: 'string', minLength: 1, description: 'Optional Canvas ID. Defaults to the active Canvas where applicable.' },
  includeArchived: { type: 'boolean', description: 'Optional for list. Archived Canvases are omitted by default.' },
  name: nonblankName,
  pageId: { type: 'string', minLength: 1, description: 'Slide page reference from list_pages.' },
  afterPageId: { type: 'string', minLength: 1, description: 'Insert after this Slide page reference.' },
  index: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  mode: { type: 'string', enum: ['freeform', 'slide'], description: 'Canvas type when creating a Canvas.' },
};
const listingActions = manageActions.filter(([action]) => action === 'list' || action === 'list_pages');
const listingProperties = {
  action: { type: 'string', enum: listingActions.map(([action]) => action) },
  canvasId: manageProperties.canvasId,
  includeArchived: manageProperties.includeArchived,
};
export const canvasManageListingSchema = {
  type: 'object', properties: listingProperties, required: ['action'],
  oneOf: actionInputs(listingProperties, listingActions), additionalProperties: false,
};

export const canvasSearchContextPadding = Object.freeze({ x: 100, y: 40 });
export const canvasReadFormats = Object.freeze(['markdown', 'text', 'image']);
export const canvasWriteFormats = Object.freeze(['text', 'markdown', 'ansi']);
export const canvasReadLevels = Object.freeze(['exact', 'overview']);
export const canvasReadIncludes = Object.freeze(['semantics', 'storedStyle', 'appearance']);
export const canvasReadDefaults = Object.freeze({ format: 'markdown', include: Object.freeze([]), detail: 'auto' });
export const canvasScriptRegions = Object.freeze({
  canvas_read: ['viewport'],
  canvas_search: ['viewport'],
  canvas_fill: ['at', 'size'],
  canvas_erase: ['at', 'size'],
  canvas_history: ['viewport'],
});

export const canvasPersistenceReceipt = {
  persisted: { type: 'boolean' },
  persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
  persistedVersion: { type: 'string', description: 'When storage confirms a different version from version, this field identifies it. If persistence is saved and this field is absent, version identifies the saved content.' },
  persistenceError: { type: 'string' },
};

const canvasCodeOutputSchema = {
  type: 'object',
  oneOf: [
    {
      type: 'object',
      properties: {
        mode: { enum: ['preview', 'apply'] },
        scriptHash: { type: 'string' },
        result: {},
        canvasId: { type: 'string', description: 'Actual Canvas used by the preview or commit.' },
        pageId: { type: 'string' },
        operationId: { type: 'string', description: 'Present when the committed operation is still undoable.' },
        changed: { type: 'boolean', description: 'Whether the script changed the draft or committed content.' },
        bounds: { anyOf: [cellBoundsSchema, { type: 'null' }], description: 'Bounds of the draft or committed Cell changes.' },
        version: { type: 'string' },
        ...canvasPersistenceReceipt,
        operations: { type: 'integer', minimum: 0 },
        writes: { type: 'integer', minimum: 0 },
        durationMs: { type: 'number', minimum: 0 },
        truncated: { type: 'boolean' },
      },
      required: ['mode', 'result', 'changed', 'bounds', 'version', 'operations', 'writes', 'durationMs', 'truncated'],
      if: { properties: { mode: { const: 'apply' } } },
      then: { required: ['persistence'] },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        ...canvasFailureSchema.properties,
        phase: { type: 'string' },
        retryable: { type: 'boolean' },
        fallbackTools: { type: 'array', items: { type: 'string' } },
        scriptHash: { type: 'string' },
        operations: { type: 'integer' },
        writes: { type: 'integer' },
        mutationState: { enum: ['none', 'preview', 'inspect'] },
        pendingHostCalls: { type: 'integer' },
        executionUnknown: { type: 'boolean' },
        error: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            message: { type: 'string' },
            code: { type: 'string' },
            ...canvasRecoveryProperties,
            frames: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  line: { type: 'integer', minimum: 1 },
                  column: { type: 'integer', minimum: 1 },
                },
                required: ['line'],
                additionalProperties: false,
              },
            },
          },
          required: ['name', 'message', 'frames'],
          additionalProperties: false,
        },
      },
      required: ['ok', 'code', 'message'],
      additionalProperties: false,
    },
  ],
};

const canvasListResult = {
  type: 'object',
  properties: {
    currentCanvasId: { type: ['string', 'null'] },
    currentCanvas: { anyOf: [canvasSummarySchema, { type: 'null' }] },
    canvases: { type: 'array', items: canvasSummarySchema },
  },
  required: ['currentCanvasId', 'currentCanvas', 'canvases'],
  additionalProperties: false,
};
const canvasLifecycleResult = {
  type: 'object',
  properties: {
    canvasId: { type: 'string' },
    name: { type: 'string' },
    mode: { enum: ['freeform', 'slide'] },
    active: { type: 'boolean' },
    archived: { type: 'boolean' },
    ...canvasPersistenceReceipt,
  },
  required: ['canvasId'],
  anyOf: [{ required: ['name'] }, { required: ['archived'] }],
  additionalProperties: false,
};
const slidePageResult = {
  type: 'object',
  properties: {
    pageId: { type: 'string' }, name: { type: 'string' },
    index: { type: 'integer', minimum: 0 }, size: cellSizeSchema, active: { type: 'boolean' },
  },
  required: ['pageId', 'name', 'index', 'size', 'active'],
  additionalProperties: false,
};
const slideListResult = {
  type: 'object',
  properties: { canvasId: { type: 'string' }, pages: { type: 'array', items: slidePageResult } },
  required: ['canvasId', 'pages'],
  additionalProperties: false,
};
export const canvasManageListingOutputSchema = {
  type: 'object', oneOf: [canvasListResult, slideListResult, canvasFailureSchema],
};
const canvasManageOutputSchema = {
  type: 'object',
  oneOf: [
    canvasListResult, canvasLifecycleResult, slideListResult,
    {
      ...slidePageResult,
      properties: { canvasId: { type: 'string' }, ...slidePageResult.properties, ...canvasPersistenceReceipt },
      required: ['canvasId', ...slidePageResult.required],
    },
    {
      type: 'object',
      properties: {
        canvasId: { type: 'string' }, pageId: { type: 'string' }, deleted: { const: true },
        ...canvasPersistenceReceipt,
      },
      required: ['canvasId', 'pageId', 'deleted'],
      additionalProperties: false,
    },
    canvasFailureSchema,
  ],
};

const canvasUndoOutputSchema = {
  type: 'object',
  oneOf: [
    {
      type: 'object',
      properties: {
        ok: { const: true }, canvasId: { type: 'string' }, pageId: { type: 'string' },
        version: { type: 'string' }, operationId: { type: 'string' }, undone: { const: true },
        ...canvasPersistenceReceipt,
      },
      required: ['operationId', 'undone'],
      additionalProperties: false,
    },
    {
      ...canvasFailureSchema,
      properties: { ...canvasFailureSchema.properties, version: { type: 'string' } },
    },
  ],
};

const baseToolContracts = [
  {
    name: 'canvas_code', title: 'Run Canvas code', readOnly: false,
    description: 'Run bounded JavaScript on one Canvas target. Use script or local scriptRef. Preview reads its own draft edits and is the default. Apply commits Cell edits together. The receipt reports changed, bounds, and version. Set diagnostics to true to include scriptHash. Apply also reports persistence (saved, pending, failed, unavailable) and returns operationId while the commit is undoable. Pending means the edit has committed and storage has yet to confirm it. Return a JSON-compatible value. Nested capability failures throw with error.code. The sandbox has no DOM, network, filesystem, or arbitrary MCP access.',
    inputSchema: { type: 'object', properties: {
      script: { type: 'string', minLength: 1, maxLength: 32768 },
      scriptRef: { type: 'string', minLength: 1, description: 'Local UTF-8 JavaScript file path. Mutually exclusive with script; same 32768-character script limit. Use the same file after edits.' },
      canvasId: { type: 'string', minLength: 1 },
      pageId: { type: 'string', minLength: 1, description: 'Pin the script to a Slide page.' },
      mode: { type: 'string', enum: ['preview', 'apply'], default: 'preview', description: 'Execution mode.' },
      timeoutMs: { type: 'integer', minimum: 50, maximum: 10000, default: 2000 },
      diagnostics: { type: 'boolean', description: 'Include the script hash in the receipt.' },
      baseVersion: baseVersionInput,
    }, oneOf: inlineOrReference('script', 'scriptRef'), additionalProperties: false },
    outputSchema: canvasCodeOutputSchema,
  },
  {
    name: 'canvas_erase', title: 'Erase Canvas Cells', readOnly: false,
    description: 'Erase Cells inside bounds, including characters, backgrounds, text attributes and links. Styled spaces count as Cells. A wide glyph is erased as a whole even when bounds intersect only its trailing column. erasedCells counts each logical Cell once. Use impact.clearedBounds for the actual footprint, persistence to check saving, and operationId to undo a retained edit.',
    inputSchema: { type: 'object', properties: {
      bounds: boundsInput,
      at: cellPointSchema, canvasId: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      size: cellSizeSchema,
      baseVersion: baseVersionInput,
    }, ...mutationRegion, additionalProperties: false },
  },
  {
    name: 'canvas_fill', title: 'Style existing Cells', readOnly: false,
    description: 'Apply one style to existing Cells inside bounds. Characters stay intact. styledCells counts each styled position, including each occupied column of a wide character. Use impact.styledBounds for the actual footprint, persistence to check saving, and operationId to undo a retained edit.',
    inputSchema: { type: 'object', properties: {
      bounds: boundsInput,
      at: cellPointSchema, canvasId: { type: 'string', minLength: 1 }, pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      size: cellSizeSchema, style: cellStyle,
      baseVersion: baseVersionInput,
    }, required: ['style'], ...mutationRegion, additionalProperties: false },
  },
  {
    name: 'canvas_manage', title: 'Manage Canvases', readOnly: false,
    description: 'List, create, duplicate, rename, or archive a Canvas. list_pages can read any addressed Slide Canvas. Creating, renaming, duplicating, deleting, or reordering a page requires the active Slide Canvas. create_page and duplicate_page return the new pageId. A Slide Canvas must keep at least one page.',
    inputSchema: { type: 'object', properties: manageProperties, required: ['action'],
      oneOf: actionInputs(manageProperties, manageActions), additionalProperties: false },
    outputSchema: canvasManageOutputSchema,
  },
  {
    name: 'canvas_read', title: 'Read Canvas', readOnly: true,
    description: 'Use exact to read Cells or overview to navigate. Pass bounds [x,y,width,height] for a region. Use scope:"canvas" for an overview of all content at the selected target. With neither bounds nor scope, read the current 100×40 exact window, widening once for an intersecting Markdown block, up to 300 columns. The overview returns regions as suggested read bounds. Pass nextViewport or rightViewport as bounds to continue a read.',
    inputSchema: { type: 'object', properties: {
      canvasId: { type: 'string', minLength: 1, description: 'Optional persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      bounds: boundsInput,
      viewport: legacyViewport,
      scope: { type: 'string', enum: ['canvas'], description: 'Content overview of the Freeform Canvas or selected Slide page. Omit bounds and viewport.' },
      format: { type: 'string', enum: canvasReadFormats, default: canvasReadDefaults.format },
      level: { type: 'string', enum: canvasReadLevels, description: 'Exact content or a navigation overview. Auto-selected when omitted.' },
      include: { type: 'array', items: { enum: canvasReadIncludes }, maxItems: canvasReadIncludes.length, default: canvasReadDefaults.include, description: 'Optional Cell spans with semantic attributes, stored styles, or current display colors.' },
      detail: { type: 'string', enum: ['low', 'high', 'original', 'auto'], default: canvasReadDefaults.detail, description: 'Resolution for format image. Defaults to auto.' },
    }, allOf: [viewportExclusion, {
      not: { required: ['scope'], anyOf: [{ required: ['bounds'] }, { required: ['viewport'] }] },
    }, {
      if: { required: ['scope'] }, then: { properties: { level: { const: 'overview' } } },
    }, {
      if: { required: ['level'], properties: { level: { const: 'overview' } } },
      then: { anyOf: [{ required: ['scope'] }, { required: ['bounds'] }, { required: ['viewport'] }] },
    }], additionalProperties: false },
    outputSchema: {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          properties: {
            viewport: { anyOf: [cellBoundsSchema, { type: 'null' }] },
            canvasId: { type: 'string' }, pageId: { type: 'string' },
            version: versionOutput,
            format: { enum: canvasReadFormats },
            content: { type: 'string' },
            level: { enum: canvasReadLevels, description: 'Exact content or a navigation overview.' },
            scope: { const: 'canvas' },
            sampleSize: { type: 'integer', minimum: 2, description: 'Side length of each overview tile in original Cells.' },
            regions: { type: 'array', maxItems: 9, items: cellBoundsSchema, description: 'Absolute viewports containing content for exact follow-up reads.' },
            nextViewport: { ...cellBoundsSchema, description: 'Viewport for the next read. On errors, retry with this smaller range.' },
            clipped: {
              type: 'object',
              properties: { right: { const: true } },
              required: ['right'],
              description: 'Present when visible Cells continue across the right edge of an exact read.',
            },
            rightViewport: { ...cellBoundsSchema, description: 'An overlapping exact viewport that continues to the right.' },
            markdownBlock: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                bounds: cellBoundsSchema,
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
        canvasFailureSchema,
      ],
    },
  },
  {
    name: 'canvas_search', title: 'Search Canvas text', readOnly: true,
    description: 'Search Canvas text at Cell precision. The result includes the actual target and its content version. Pass that version as baseVersion when editing the result. Pass bounds for a specific region. Matching defaults to literal and case-sensitive. Use regex, ignoreCase, or after as needed. Optional context includes nearby text and requires read access.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', minLength: 1, maxLength: 4096 },
      canvasId: { type: 'string', minLength: 1, description: 'Optional short persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      regex: { type: 'boolean', default: false }, ignoreCase: { type: 'boolean', default: false },
      bounds: boundsInput,
      viewport: legacyViewport,
      after: cellPointSchema,
      context: { type: 'object', properties: {
        paddingX: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.x },
        paddingY: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.y },
      }, required: ['paddingX', 'paddingY'], additionalProperties: false },
    }, required: ['query'], ...viewportExclusion, additionalProperties: false },
    outputSchema: {
      type: 'object', oneOf: [
        { type: 'object', properties: {
          canvasId: { type: 'string' }, pageId: { type: 'string' }, version: versionOutput,
          matches: { type: 'array', maxItems: 20, items: { type: 'object', properties: {
            origin: cellPointSchema, bounds: cellBoundsSchema, content: { type: 'string' },
            context: { type: 'object', properties: { viewport: cellBoundsSchema, content: { type: 'string' } },
              required: ['viewport', 'content'], additionalProperties: false },
          }, required: ['origin', 'bounds', 'content'], additionalProperties: false } },
          next: { anyOf: [cellPointSchema, { type: 'null' }] }, contextTruncated: { type: 'boolean' },
        }, required: ['matches', 'next'], additionalProperties: false },
        canvasFailureSchema,
      ],
    },
  },
  {
    name: 'canvas_write', title: 'Write Canvas text', readOnly: false,
    description: 'Write text or formatted material to Canvas Cells starting at [x,y]. Provide content or a local sourceRef. Format defaults to text and also accepts markdown or ansi. Style supplies defaults for new Cells. Patch skips unstyled whitespace by default. Replace writes material whitespace within its footprint. writtenCells counts each written position, including each occupied column of a wide character. Use persistence to check saving and operationId to undo a retained edit. Use canvas_fill to style existing Cells.',
    inputSchema: { type: 'object', properties: {
      at: cellPointSchema,
      canvasId: { type: 'string', minLength: 1, description: 'Optional short persistent Canvas ID.' },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      content: { type: 'string', description: 'Inline text or material. Mutually exclusive with sourceRef.' },
      sourceRef: { type: 'string', minLength: 1, description: 'Local UTF-8 text file. Mutually exclusive with content.' },
      format: { type: 'string', enum: canvasWriteFormats, default: 'text' },
      writeMode: { type: 'string', enum: ['replace', 'patch'], default: 'patch' },
      style: cellStyle,
      baseVersion: baseVersionInput,
    }, required: ['at'], oneOf: inlineOrReference('content', 'sourceRef'), additionalProperties: false },
  },
];

const scriptResults = {
  canvas_read: '{ viewport: Bounds | null; scope?: "canvas"; sampleSize?: number; regions?: Bounds[]; nextViewport?: Bounds; clipped?: { right: true }; rightViewport?: Bounds; markdownBlock?: { id: string; bounds: Bounds; clipped: { left: boolean; right: boolean; above: boolean; below: boolean } }; level: "exact" | "overview"; content: string; version: string | null; rows(): string[]; columns(): CellSlot[][]; cells(): Cell[] }',
  canvas_search: '{ canvasId?: string; pageId?: string; version: string | null; matches: { origin: Point; bounds: Bounds; content: string; context?: { viewport: Bounds; content: string } }[]; next: Point | null; contextTruncated?: boolean }',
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

const scriptSignatures = (slides) => Object.entries(scriptResults).map(([name, result]) => {
  const { properties, required = [] } = baseToolContracts.find(tool => tool.name === name).inputSchema;
  const region = canvasScriptRegions[name] ?? [];
  const params = Object.fromEntries(Object.entries(properties).filter(([key]) =>
    key !== 'sourceRef' && key !== 'baseVersion' && (slides || key !== 'pageId') && !region.includes(key)
  ));
  const mandatory = required.filter(key => !region.includes(key));
  if (region.length === 2) mandatory.push('bounds');
  if ('content' in params) mandatory.push('content');
  const resultType = slides ? result : result.replace(' pageId?: string;', '');
  return `canvas.${name.slice('canvas_'.length)}(input: ${scriptObject(params, mandatory)}): Promise<${resultType}>`;
});

const undoDescription = 'Use action "undo" with the operationId returned by the latest mutation on the selected Canvas or page. A later edit prevents undo.';
const historyTool = {
  name: 'canvas_history', title: 'Canvas history', readOnly: false,
  description: undoDescription + ' List saved versions or show the Cells changed by a version. A show result with cellsStatus="requires_bounds" needs a follow-up with bounds. With cellsStatus="available", cells can be empty and next is null when there are no further results. Pass version to canvas_read to read a saved version. Preview a revert before applying it. Apply requires the baseVersion from preview and refuses overlapping later edits.',
  inputSchema: { type: 'object', properties: {
    action: { type: 'string', enum: historyActions.map(([action]) => action) },
    canvasId: { type: 'string', minLength: 1 },
    pageId: { type: 'string', minLength: 1 },
    operationId: { type: 'string', minLength: 1, description: 'Operation reference returned by the mutation receipt.' },
    version: { type: 'string', minLength: 1 },
    agentId: { type: 'string', minLength: 1 },
    before: { type: 'integer', minimum: 1 },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    bounds: boundsInput,
    viewport: legacyViewport,
    mode: { enum: ['preview', 'apply'], description: 'Execution mode for revert.' },
  }, required: ['action'], ...viewportExclusion, additionalProperties: false },
};
historyTool.inputSchema.oneOf = actionInputs(historyTool.inputSchema.properties, historyActions);

const { canvasId, pageId, operationId } = historyTool.inputSchema.properties;
const browserHistoryTool = {
  ...historyTool,
  description: undoDescription,
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['undo'] }, canvasId, pageId, operationId },
    required: ['action', 'operationId'],
    additionalProperties: false,
  },
  outputSchema: canvasUndoOutputSchema,
};

const describeCanvasCode = (description, slides) => [
  description,
  'Methods take ordinary objects. Point = [x, y]; Bounds = [x, y, width, height]; Cell has x, y, width, char and optional semantics, storedStyle, and appearance. CellSlot has kind cell, continuation (with anchor), or empty. Methods return at least the fields below.',
  ...scriptSignatures(slides),
  'canvas.withOrigin([x,y]) sets a local coordinate origin for read, search, write, fill, and erase. Only position inputs shift. Width and height stay the same. Output coordinates and search after use absolute coordinates. Pass returned bounds to the base canvas methods.',
  'Exact reads support up to 300×40 Cells. Use rightViewport for content cut at the right edge and nextViewport to continue below or zoom in. Rows preserve spaces. Join with "\\n" and use text/replace to copy them.',
  'Use canvas.manage for listing only. Run lifecycle changes through the standalone canvas_manage tool. canvas.undo requires its own apply call with no other writes. Clipboard access depends on the host.',
].join('\n');

const bridgeToolContracts = [...baseToolContracts, browserHistoryTool].map(tool => tool.name === 'canvas_code' ? {
  ...tool,
  description: describeCanvasCode(tool.description, true),
} : tool);

export const browserToolContracts = bridgeToolContracts.map(tool => {
  if (tool.name !== 'canvas_write' && tool.name !== 'canvas_code') return tool;
  const { sourceRef, scriptRef, ...properties } = tool.inputSchema.properties;
  const { oneOf, required = [], ...inputSchema } = tool.inputSchema;
  const inline = tool.name === 'canvas_write' ? 'content' : 'script';
  return { ...tool, description: tool.description.replace(' or a local sourceRef', '').replace(' or local scriptRef', ''),
    inputSchema: { ...inputSchema, properties, required: [...required, inline] } };
});

const historicalRead = (tool) => ({
  ...tool,
  inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties,
    version: { type: 'string', minLength: 1, description: 'Read a saved historical version of a local Freeform Canvas.' },
  } },
});

export const executionToolContracts = [
  ...browserToolContracts.filter(tool => tool.name !== 'canvas_history').map(tool => tool.name === 'canvas_read' ? historicalRead(tool) : tool),
  historyTool,
];

const localMutationFields = {
  baseVersion: baseVersionInput,
  requestId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$', description: 'Stable retry ID for one mutation.' },
};
const applyMode = { required: ['mode'], properties: { mode: { const: 'apply' } } };

export const localToolContracts = [...baseToolContracts, historyTool].map(contract => {
  const { pageId, ...freeformProperties } = contract.inputSchema.properties;
  const tool = { ...contract, inputSchema: { ...contract.inputSchema, properties: freeformProperties } };
  if (tool.name === 'canvas_read') return historicalRead(tool);
  if (tool.name === 'canvas_manage') {
    const actions = canvasActions.map(entry => entry[0] === 'duplicate' ? ['duplicate', []] : entry);
    const { afterPageId, index, ...common } = tool.inputSchema.properties;
    const properties = { ...common, action: { type: 'string', enum: actions.map(([action]) => action) },
      mode: { ...common.mode, enum: ['freeform'] } };
    return { ...tool, description: 'List, create, duplicate, rename, or archive local Freeform Canvases.',
      inputSchema: { ...tool.inputSchema, properties, oneOf: actionInputs(properties, actions) },
      outputSchema: { type: 'object', oneOf: [canvasListResult, canvasLifecycleResult, canvasFailureSchema] } };
  }
  if (tool.name === 'canvas_history') {
    const properties = { ...tool.inputSchema.properties, ...localMutationFields };
    const actions = historyActions.map(entry => entry[0] === 'revert'
      ? ['revert', ['version'], ['mode', 'baseVersion', 'requestId']]
      : entry[0] === 'undo' ? ['undo', ['operationId'], ['baseVersion', 'requestId']] : entry);
    return {
      ...tool,
      description: tool.description + ' Undo requires a running local session. Undo and revert apply accept requestId.',
      inputSchema: { ...tool.inputSchema, properties, oneOf: actionInputs(properties, actions),
      allOf: [{
        if: { required: ['action', 'mode'], properties: { action: { const: 'revert' }, mode: { const: 'apply' } } },
        then: { required: ['baseVersion'] },
      }, {
        if: { properties: { action: { const: 'revert' } }, required: ['action', 'requestId'] },
        then: { required: ['mode'], properties: { mode: { const: 'apply' } } },
      }] },
      outputSchema: { type: 'object', anyOf: [
        canvasUndoOutputSchema,
        ...['entries', 'cellsStatus', 'canRevert', 'changed'].map(key => ({ required: [key] })),
      ] },
    };
  }
  if (!['canvas_write', 'canvas_fill', 'canvas_erase', 'canvas_code'].includes(tool.name)) return tool;
  const description = tool.name === 'canvas_code'
    ? describeCanvasCode(tool.description + ' Undo requires a running local session.', false)
    : tool.description;
  return { ...tool, inputSchema: { ...tool.inputSchema,
    properties: { ...tool.inputSchema.properties, ...localMutationFields },
    ...(tool.name === 'canvas_code' ? { allOf: [{ if: { required: ['requestId'] }, then: applyMode }] } : {}),
  }, description };
});

const annotate = ({ readOnly, ...tool }) => ({
  ...tool,
  annotations: { readOnlyHint: readOnly },
});
export const tools = localToolContracts.map(annotate);
export const browserTools = bridgeToolContracts.map(annotate);

export const toolNames = new Set(tools.map(({ name }) => name));
const browserToolNames = new Set(browserTools.map(({ name }) => name));
export const supportsBrowserToolCall = (name, input) =>
  browserToolNames.has(name) && (name !== 'canvas_history' || input?.action === 'undo');
export const isCanvasHistoryMutation = (input) =>
  input?.action === 'undo' || (input?.action === 'revert' && input?.mode === 'apply');

export const permissionFor = (name, input) => name === 'canvas_read' || name === 'clipboard_read' ? 'read'
  : name === 'canvas_search' ? 'search'
    : name === 'canvas_history' && !isCanvasHistoryMutation(input) ? 'read'
    : name === 'canvas_manage' && ['list', 'list_pages'].includes(input?.action) ? 'inspect' : 'write';

export const permissionsFor = (name, input) => name === 'canvas_search' && input?.context !== undefined
  ? ['search', 'read']
  : [permissionFor(name, input)];
