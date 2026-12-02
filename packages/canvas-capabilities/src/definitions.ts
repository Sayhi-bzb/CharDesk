import type { AgentToolDefinition } from './types.ts';

import { canvasSearchContextPadding, localToolContracts } from './contracts.mjs';

const localContracts = new Map(localToolContracts.map((tool) => [tool.name, tool]));
const getLocalContract = (name: string) => {
  const contract = localContracts.get(name);
  if (!contract) throw new Error(`Missing local MCP contract for ${name}`);
  return contract;
};
const canonicalizeTool = <T extends { name: string }>(tool: T): T => {
  const contract = getLocalContract(tool.name);
  return {
    ...tool,
    title: contract.title,
    description: contract.description,
    readOnly: contract.readOnly,
    inputSchema: contract.inputSchema,
  } as T;
};

export const CANVAS_READ_TOOL_NAME = 'canvas_read';
export const CANVAS_WRITE_TOOL_NAME = 'canvas_write';
export const CANVAS_ERASE_TOOL_NAME = 'canvas_erase';
export const CANVAS_FILL_TOOL_NAME = 'canvas_fill';
export const CANVAS_UNDO_TOOL_NAME = 'canvas_undo';
export const CANVAS_SEARCH_TOOL_NAME = 'canvas_search';
export const CANVAS_MANAGE_TOOL_NAME = 'canvas_manage';
export const CANVAS_CODE_TOOL_NAME = 'canvas_code';

const CANVAS_SEARCH_TOOL_RAW = {
  name: CANVAS_SEARCH_TOOL_NAME,
  title: 'Search Canvas text',
  description:
    'Search rendered Scene text at original Cell precision, with optional nearby text.',
  readOnly: true,
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        minLength: 1,
        maxLength: 4096,
        description:
          'Literal text or RE2 patterns. Actual LF separates up to 64 aligned template rows; each row must contain non-whitespace text. No other control characters.',
      },
      canvasId: {
        type: 'string',
        minLength: 1,
        description:
          'Optional short persistent Canvas ID from manage(list). Omit to use the active Canvas.',
      },
      pageId: {
        type: 'string',
        minLength: 1,
        description: 'Optional stable Slide page ID. Omit for the active page or Freeform.',
      },
      regex: {
        type: 'boolean',
        default: false,
        description:
          'Interpret each template row as an RE2 pattern, not a JavaScript regex literal.',
      },
      ignoreCase: {
        type: 'boolean',
        default: false,
        description: 'Case-insensitive matching in both literal and regex modes.',
      },
      viewport: {
        type: 'array',
        items: { type: 'integer' },
        minItems: 4,
        maxItems: 4,
        description: 'Optional [x,y,width,height] in original Cells; positive sizes.',
      },
      after: {
        type: 'array',
        items: { type: 'integer' },
        minItems: 2,
        maxItems: 2,
        description:
          "Previous response's next [x,y]. Reuse all matching options on the same Canvas.",
      },
      context: {
        type: 'object',
        properties: {
          paddingX: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.x },
          paddingY: { type: 'integer', minimum: 0, maximum: canvasSearchContextPadding.y },
        },
        required: ['paddingX', 'paddingY'],
        additionalProperties: false,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          matches: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              properties: {
                origin: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
                bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
                content: { type: 'string' },
                context: {
                  type: 'object',
                  properties: {
                    viewport: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
                    content: { type: 'string' },
                  },
                  required: ['viewport', 'content'],
                  additionalProperties: false,
                },
              },
              required: ['origin', 'bounds', 'content'],
              additionalProperties: false,
            },
          },
          next: {
            anyOf: [
              { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
              { type: 'null' },
            ],
          },
          contextTruncated: { type: 'boolean' },
        },
        required: ['matches', 'next'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          ok: { const: false },
          code: {
            enum: [
              'invalid_input',
              'canvas_not_active',
              'canvas_not_found',
              'canvas_not_ready',
              'permission_denied',
              'search_failed',
              'search_limit',
            ],
          },
          message: { type: 'string' },
        },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_MANAGE_TOOL_RAW = {
  name: CANVAS_MANAGE_TOOL_NAME,
  title: 'Manage Canvases',
  description:
    'Manage Scene and Slide page lifecycle. Supports Scene list/create/duplicate/rename/archive and Slide page list/create/rename/duplicate/delete/reorder. Each Slide page has a stable pageId and name.',
  readOnly: false,
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        enum: [
          'list',
          'create',
          'duplicate',
          'rename',
          'archive',
          'list_pages',
          'create_page',
          'rename_page',
          'duplicate_page',
          'delete_page',
          'reorder_page',
        ],
      },
      canvasId: {
        type: 'string',
        minLength: 1,
        description: 'Optional short persistent Canvas ID from manage(list).',
      },
      includeArchived: {
        type: 'boolean',
        default: false,
        description: 'Include archived Canvases in list results. Defaults to false.',
      },
      name: { type: 'string', minLength: 1 },
      pageId: {
        type: 'string',
        minLength: 1,
        description: 'Stable Slide page ID. Omit for Freeform Canvases.',
      },
      afterPageId: { type: 'string', minLength: 1 },
      index: { type: 'integer', minimum: 0 },
      mode: { enum: ['freeform', 'slide'] },
    },
    required: ['action'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          currentCanvasId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          currentCanvas: {
            anyOf: [
              {
                type: 'object',
                properties: {
                  canvasId: { type: 'string' },
                  name: { type: 'string' },
                  mode: { enum: ['freeform', 'slide'] },
                  active: { type: 'boolean' },
                  archived: { type: 'boolean' },
                  editable: { type: 'boolean' },
                },
                required: ['canvasId', 'name', 'mode', 'active', 'archived', 'editable'],
                additionalProperties: false,
              },
              { type: 'null' },
            ],
          },
          canvases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                canvasId: { type: 'string' },
                name: { type: 'string' },
                mode: { enum: ['freeform', 'slide'] },
                active: { type: 'boolean' },
                archived: { type: 'boolean' },
                editable: { type: 'boolean' },
              },
              required: ['canvasId', 'name', 'mode', 'active', 'archived', 'editable'],
              additionalProperties: false,
            },
          },
        },
        required: ['currentCanvasId', 'currentCanvas', 'canvases'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                pageId: { type: 'string' },
                name: { type: 'string' },
                index: { type: 'integer' },
                size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
                active: { type: 'boolean' },
              },
              required: ['pageId', 'name', 'index', 'size', 'active'],
              additionalProperties: false,
            },
          },
        },
        required: ['pages'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          name: { type: 'string' },
          mode: { enum: ['freeform', 'slide'] },
          active: { type: 'boolean' },
          archived: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          name: { type: 'string' },
          index: { type: 'integer' },
          size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
          active: { type: 'boolean' },
          deleted: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { ok: { const: false }, code: { type: 'string' }, message: { type: 'string' } },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_READ_TOOL_RAW = {
  ...localToolContracts.find(tool => tool.name === CANVAS_READ_TOOL_NAME)!,
  name: CANVAS_READ_TOOL_NAME,
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_MUTATION_IMPACT = {
  type: 'object',
  properties: {
    overwrittenCells: { type: 'integer', minimum: 0 },
    overwrittenBounds: {
      anyOf: [
        { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
        { type: 'null' },
      ],
    },
    clearedCells: { type: 'integer', minimum: 0 },
    clearedBounds: {
      anyOf: [
        { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
        { type: 'null' },
      ],
    },
    styledCells: { type: 'integer', minimum: 0 },
    styledBounds: {
      anyOf: [
        { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
        { type: 'null' },
      ],
    },
  },
  required: [
    'overwrittenCells',
    'overwrittenBounds',
    'clearedCells',
    'clearedBounds',
    'styledCells',
    'styledBounds',
  ],
  additionalProperties: false,
};

const CANVAS_WRITE_TOOL_RAW = {
  name: CANVAS_WRITE_TOOL_NAME,
  title: 'Write Canvas stroke',
  description:
    'Write literal Unicode or formatted material at [x,y] in the Projection layer.',
  readOnly: false,
  inputSchema: {
    type: 'object',
    properties: {
      canvasId: {
        type: 'string',
        minLength: 1,
        description:
          'Optional short persistent Canvas ID from manage(list). Omit to use the active Canvas.',
      },
      pageId: {
        type: 'string',
        minLength: 1,
        description: 'Optional stable Slide page ID. Omit for the active page or Freeform.',
      },
      at: {
        type: 'array',
        items: { type: 'integer' },
        minItems: 2,
        maxItems: 2,
        description: '[x,y] in original Cell coordinates; signed safe integers.',
      },
      content: {
        type: 'string',
        description: 'Inline text or material.',
      },
      format: { enum: ['auto', 'raw', 'ansi', 'markdown'], default: 'raw' },
      writeMode: { enum: ['patch', 'replace'], default: 'patch' },
      style: {
        type: 'object',
        properties: {
          color: { type: 'string' },
          bgColor: { type: 'string' },
          href: { type: 'string' },
          attrs: {
            type: 'object',
            properties: {
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              underline: { type: 'boolean' },
              strike: { type: 'boolean' },
              inverse: { type: 'boolean' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
    required: ['at', 'content'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          bounds: {
            anyOf: [
              { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
              { type: 'null' },
            ],
          },
          writtenCells: { type: 'integer', minimum: 0 },
          persisted: { type: 'boolean' },
          persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
          persistenceError: { type: 'string' },
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'writtenCells', 'impact'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          ok: { const: false },
          code: {
            enum: [
              'invalid_input',
              'canvas_not_active',
              'canvas_not_found',
              'canvas_not_ready',
              'permission_denied',
              'source_backed_canvas',
              'out_of_bounds',
              'write_failed',
            ],
          },
          message: { type: 'string' },
        },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_REGION_STYLE = {
  type: 'object',
  properties: {
    color: { type: 'string' },
    bgColor: { type: 'string' },
    href: { type: 'string' },
    attrs: {
      type: 'object',
      properties: {
        bold: { type: 'boolean' },
        italic: { type: 'boolean' },
        underline: { type: 'boolean' },
        strike: { type: 'boolean' },
        inverse: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const CANVAS_ERASE_TOOL_RAW = {
  name: CANVAS_ERASE_TOOL_NAME,
  title: 'Erase Canvas region',
  description:
    'Erase entire logical Cells, including styled spaces and wide-glyph owners; returned bounds cover their complete footprints.',
  readOnly: false,
  inputSchema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string', minLength: 1 },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
    },
    required: ['at', 'size'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
          erasedCells: { type: 'integer', minimum: 0 },
          persisted: { type: 'boolean' },
          persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
          persistenceError: { type: 'string' },
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'erasedCells', 'impact'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { ok: { const: false }, code: { type: 'string' }, message: { type: 'string' } },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_FILL_TOOL_RAW = {
  name: CANVAS_FILL_TOOL_NAME,
  title: 'Style Canvas region',
  description:
    'Apply one style to existing characters in a rectangular Projection region without changing their characters. Empty cells remain empty.',
  readOnly: false,
  inputSchema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string', minLength: 1 },
      pageId: { type: 'string', minLength: 1, description: 'Optional stable Slide page ID.' },
      at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      style: CANVAS_REGION_STYLE,
    },
    required: ['at', 'size', 'style'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
          styledCells: { type: 'integer', minimum: 0 },
          persisted: { type: 'boolean' },
          persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
          persistenceError: { type: 'string' },
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'styledCells', 'impact'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { ok: { const: false }, code: { type: 'string' }, message: { type: 'string' } },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_UNDO_TOOL_RAW = {
  name: CANVAS_UNDO_TOOL_NAME,
  title: 'Undo Canvas operation',
  description:
    'Undo one latest Canvas mutation returned by a canvas_* tool or Canvas Code. Pass the returned operationId. Undo is scoped to the selected Canvas/page and is rejected when a later edit has already been made.',
  readOnly: false,
  inputSchema: {
    type: 'object',
    properties: {
      operationId: { type: 'string', minLength: 1 },
      canvasId: { type: 'string', minLength: 1 },
      pageId: { type: 'string', minLength: 1 },
    },
    required: ['operationId'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
          pageId: { type: 'string' },
          operationId: { type: 'string' },
          undone: { const: true },
          persisted: { type: 'boolean' },
          persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
          persistenceError: { type: 'string' },
        },
        required: ['operationId', 'undone'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          ok: { const: false },
          code: {
            enum: [
              'invalid_input',
              'canvas_not_active',
              'canvas_not_found',
              'undo_unavailable',
              'operation_not_undoable',
              'undo_failed',
            ],
          },
          message: { type: 'string' },
        },
        required: ['ok', 'code', 'message'],
        additionalProperties: false,
      },
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

export const CANVAS_CODE_TOOL = {
  ...getLocalContract(CANVAS_CODE_TOOL_NAME),
  outputSchema: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: {
          mode: { enum: ['preview', 'apply'] },
          scriptHash: { type: 'string' },
          result: {},
          canvasId: { type: 'string', description: 'ID of the saved Canvas when applying an edit creates a local copy of the target.' },
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the script changed the draft or committed content.' },
          bounds: { anyOf: [{ type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 }, { type: 'null' }] },
          version: { type: 'string' },
          persistedVersion: { type: 'string' },
          persisted: { type: 'boolean' },
          persistenceError: { type: 'string' },
          operations: { type: 'integer', minimum: 0 },
          writes: { type: 'integer', minimum: 0 },
          persistence: { enum: ['saved', 'pending', 'failed', 'unavailable'] },
          durationMs: { type: 'number', minimum: 0 },
          truncated: { type: 'boolean' },
        },
        required: ['mode', 'result', 'operations', 'writes', 'durationMs', 'truncated'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          ok: { const: false },
          code: { type: 'string' },
          phase: { type: 'string' },
          retryable: { type: 'boolean' },
          message: { type: 'string' },
          fallbackTools: { type: 'array', items: { type: 'string' } },
          scriptHash: { type: 'string' },
          operations: { type: 'integer' },
          writes: { type: 'integer' },
          mutationState: { enum: ['none', 'preview', 'inspect'] },
          pendingHostCalls: { type: 'integer' },
          executionUnknown: { type: 'boolean' },
          baseVersion: { type: 'string' },
          currentVersion: { type: 'string' },
          documentId: { type: 'string' },
          error: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              message: { type: 'string' },
              code: { type: 'string' },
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
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

export const CANVAS_SEARCH_TOOL = canonicalizeTool(CANVAS_SEARCH_TOOL_RAW);
export const CANVAS_MANAGE_TOOL = canonicalizeTool(CANVAS_MANAGE_TOOL_RAW);
export const CANVAS_READ_TOOL = canonicalizeTool(CANVAS_READ_TOOL_RAW);
export const CANVAS_WRITE_TOOL = canonicalizeTool(CANVAS_WRITE_TOOL_RAW);
export const CANVAS_ERASE_TOOL = canonicalizeTool(CANVAS_ERASE_TOOL_RAW);
export const CANVAS_FILL_TOOL = canonicalizeTool(CANVAS_FILL_TOOL_RAW);
export const CANVAS_UNDO_TOOL = canonicalizeTool(CANVAS_UNDO_TOOL_RAW);
