import type { AgentToolDefinition } from './types.ts';

import {
  browserToolContracts, canvasCellCounts, canvasPersistenceReceipt, canvasWriteFormats,
  cellBoundsSchema, canvasFailureSchema,
} from './contracts.mjs';

const browserContracts = new Map(browserToolContracts.map((tool) => [tool.name, tool]));
const getBrowserContract = (name: string) => {
  const contract = browserContracts.get(name);
  if (!contract) throw new Error(`Missing browser Canvas contract for ${name}`);
  return contract;
};
const canonicalizeTool = <T extends { name: string }>(tool: T): T => {
  const contract = getBrowserContract(tool.name);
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
export const CANVAS_HISTORY_TOOL_NAME = 'canvas_history';
export const CANVAS_SEARCH_TOOL_NAME = 'canvas_search';
export const CANVAS_MANAGE_TOOL_NAME = 'canvas_manage';
export const CANVAS_CODE_TOOL_NAME = 'canvas_code';

const CANVAS_READ_TOOL_RAW = {
  ...getBrowserContract(CANVAS_READ_TOOL_NAME),
  name: CANVAS_READ_TOOL_NAME,
} satisfies Omit<AgentToolDefinition, 'execute'>;

const CANVAS_MUTATION_IMPACT = {
  type: 'object',
  properties: {
    overwrittenCells: { type: 'integer', minimum: 0, description: canvasCellCounts.affected },
    overwrittenBounds: {
      anyOf: [
        cellBoundsSchema,
        { type: 'null' },
      ],
    },
    clearedCells: { type: 'integer', minimum: 0, description: canvasCellCounts.affected },
    clearedBounds: {
      anyOf: [
        cellBoundsSchema,
        { type: 'null' },
      ],
    },
    styledCells: { type: 'integer', minimum: 0, description: canvasCellCounts.styled },
    styledBounds: {
      anyOf: [
        cellBoundsSchema,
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
      format: { enum: canvasWriteFormats, default: 'text' },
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
          version: { type: 'string' },
          bounds: {
            anyOf: [
              { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
              { type: 'null' },
            ],
          },
          writtenCells: { type: 'integer', minimum: 0, description: canvasCellCounts.written },
          ...canvasPersistenceReceipt,
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'writtenCells', 'impact'],
        additionalProperties: false,
      },
      canvasFailureSchema,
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
          version: { type: 'string' },
          bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
          erasedCells: { type: 'integer', minimum: 0, description: canvasCellCounts.affected },
          ...canvasPersistenceReceipt,
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'erasedCells', 'impact'],
        additionalProperties: false,
      },
      canvasFailureSchema,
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
          version: { type: 'string' },
          bounds: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 },
          styledCells: { type: 'integer', minimum: 0, description: canvasCellCounts.styled },
          ...canvasPersistenceReceipt,
          operationId: { type: 'string' },
          changed: { type: 'boolean', description: 'Whether the checkpoint committed a document mutation.' },
          impact: CANVAS_MUTATION_IMPACT,
        },
        required: ['bounds', 'styledCells', 'impact'],
        additionalProperties: false,
      },
      canvasFailureSchema,
    ],
  },
} satisfies Omit<AgentToolDefinition, 'execute'>;

export const CANVAS_CODE_TOOL = getBrowserContract(CANVAS_CODE_TOOL_NAME);

export const CANVAS_SEARCH_TOOL = getBrowserContract(CANVAS_SEARCH_TOOL_NAME);
export const CANVAS_MANAGE_TOOL = getBrowserContract(CANVAS_MANAGE_TOOL_NAME);
export const CANVAS_READ_TOOL = canonicalizeTool(CANVAS_READ_TOOL_RAW);
export const CANVAS_WRITE_TOOL = canonicalizeTool(CANVAS_WRITE_TOOL_RAW);
export const CANVAS_ERASE_TOOL = canonicalizeTool(CANVAS_ERASE_TOOL_RAW);
export const CANVAS_FILL_TOOL = canonicalizeTool(CANVAS_FILL_TOOL_RAW);
export const CANVAS_HISTORY_TOOL = getBrowserContract(CANVAS_HISTORY_TOOL_NAME);
