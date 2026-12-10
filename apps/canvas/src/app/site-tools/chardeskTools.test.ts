// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createGridSurfaceReader, type CanvasRuntime } from '@/domains/canvas/public';
import materials from '../../../../../.agents/skills/chardesk/references/materials.md?raw';
import { createChardeskMaterialsTool, MATERIALS_READ_TOOL_NAME } from './materialsTools';
import {
  CANVAS_MANAGE_TOOL_NAME,
  CANVAS_READ_TOOL_NAME,
  CANVAS_WRITE_TOOL_NAME,
  CANVAS_SEARCH_TOOL_NAME,
  CANVAS_ERASE_TOOL_NAME,
  CANVAS_FILL_TOOL_NAME,
  CANVAS_HISTORY_TOOL_NAME,

} from './canvasTools';
import { CANVAS_CODE_TOOL_NAME } from './canvasCode';
import { createChardeskAgentToolGroups, createChardeskAgentTools } from './chardeskTools';
import { createTextRenderingRuntime } from '@/domains/document/public';
import { browserToolContracts } from '@chardesk/canvas-capabilities/contracts';
import { validateCanvasToolInput } from '@chardesk/canvas-capabilities/index';
import {
  CANVAS_CODE_TOOL,
  CANVAS_ERASE_TOOL,
  CANVAS_FILL_TOOL,
  CANVAS_HISTORY_TOOL,
  CANVAS_MANAGE_TOOL,
  CANVAS_READ_TOOL,

  CANVAS_SEARCH_TOOL,
  CANVAS_WRITE_TOOL,
} from './canvasToolDefinitions';
const runtime = createTextRenderingRuntime();
const rendering = {
  render: runtime.renderCompact,
  getProfile: runtime.getProfile,
  getContext: () => ({ themeMode: 'light' as const }),
};

const canvas = {
  documents: {} as CanvasRuntime['documents'],
  commands: {
    text: { writeAt: () => null, writeRowsAt: () => null },
    sessions: {
      promoteEphemeral: () => null,
      create: () => ({ id: 'canvas-b', name: 'New', mode: 'freeform' as const }),
      rename: () => {},
      archive: () => true,
    },
  },
  ready: Promise.resolve(),
  getState: () => ({ activeCanvasId: 'canvas-a' }) as ReturnType<CanvasRuntime['getState']>,
  materializeSession: async () => ({
    id: 'canvas-a',
    name: 'Example',
    mode: 'freeform' as const,
    surface: createGridSurfaceReader(new Map()),
    slideDeck: null,
  }),
};

describe('CharDesk agent tools', () => {
  it('preserves read aliases and distinguishes region errors from schema errors', async () => {
    const read = createChardeskAgentTools({ canvas, rendering }).find(tool => tool.name === 'canvas_read')!;
    const region = [-5, -2, 3, 1];
    const result = await read.execute({ bounds: region, format: 'text' });
    expect(result).toMatchObject({ format: 'text', viewport: region });
    expect(result).toEqual(await read.execute({ viewport: region, format: 'text' }));
    expect(await read.execute({ bounds: region, viewport: region })).toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('Use bounds'),
    });
    expect(await read.execute({ scope: 'canvas', level: 'exact' })).toMatchObject({
      code: 'invalid_input',
      message: 'Parameters do not match the Canvas operation contract.',
    });
  });

  it('uses the browser MCP contracts for browser-hosted Canvas tools', () => {
    const browserTools = [
      CANVAS_CODE_TOOL,
      CANVAS_ERASE_TOOL,
      CANVAS_FILL_TOOL,
      CANVAS_HISTORY_TOOL,
      CANVAS_MANAGE_TOOL,
      CANVAS_READ_TOOL,
      CANVAS_SEARCH_TOOL,
      CANVAS_WRITE_TOOL,
    ];
    const contracts = new Map(browserToolContracts.map((tool) => [tool.name, tool]));
    for (const tool of browserTools) {
      const contract = contracts.get(tool.name);
      expect(contract).toBeDefined();
      expect(tool.title).toBe(contract?.title);
      expect(tool.description).toBe(contract?.description);
      expect(tool.readOnly).toBe(contract?.readOnly);
      expect(tool.inputSchema).toEqual(contract?.inputSchema);
      if (tool.name === CANVAS_READ_TOOL.name) expect(CANVAS_READ_TOOL.outputSchema).toEqual(contract?.outputSchema);
    }
    expect(validateCanvasToolInput('canvas_read', { bounds: [-5, -2, 3, 1] })).toBe(true);
    expect(validateCanvasToolInput('canvas_read', { bounds: [-5, -2, 0, 1] })).toBe(false);
    expect(validateCanvasToolInput('canvas_read', { bounds: [Number.MAX_SAFE_INTEGER + 1, 0, 1, 1] })).toBe(false);
    expect(validateCanvasToolInput('canvas_fill', { at: [-5, -2], size: [-1, 1], style: {} })).toBe(false);
    expect(validateCanvasToolInput('canvas_write', { at: [0, 0] })).toBe(false);
    expect(validateCanvasToolInput('canvas_write', { at: [0, 0], sourceRef: 'fixture.md' })).toBe(false);
    expect(validateCanvasToolInput('canvas_write', { at: [0, 0], content: '' })).toBe(true);
    expect(validateCanvasToolInput('canvas_read', { scope: 'canvas', level: 'exact' })).toBe(false);
    expect(validateCanvasToolInput('canvas_read', { level: 'overview' })).toBe(false);
    expect(validateCanvasToolInput('canvas_read', { scope: 'canvas' })).toBe(true);
    expect(validateCanvasToolInput('canvas_manage', { action: 'list', name: 'Ignored' })).toBe(false);
    expect(validateCanvasToolInput('canvas_manage', { action: 'rename_page', pageId: 'p' })).toBe(false);
    expect(validateCanvasToolInput('canvas_manage', { action: 'reorder_page', pageId: 'p', index: 0 })).toBe(true);
  });

  it('groups read, search, and write as spatial Canvas capabilities', () => {
    const dependencies = { canvas, rendering };
    const groups = createChardeskAgentToolGroups(dependencies);
    expect(groups.materials.map(({ name }) => name)).toEqual([MATERIALS_READ_TOOL_NAME]);
    expect(groups.canvas.map(({ name }) => name)).toEqual([
      CANVAS_MANAGE_TOOL_NAME,
      CANVAS_READ_TOOL_NAME,
      CANVAS_SEARCH_TOOL_NAME,
      CANVAS_WRITE_TOOL_NAME,
      CANVAS_ERASE_TOOL_NAME,
      CANVAS_FILL_TOOL_NAME,

      CANVAS_HISTORY_TOOL_NAME,
      CANVAS_CODE_TOOL_NAME,
    ]);
    const names = createChardeskAgentTools(dependencies).map(({ name }) => name);
    expect(names).toEqual([
      MATERIALS_READ_TOOL_NAME,
      CANVAS_MANAGE_TOOL_NAME,
      CANVAS_READ_TOOL_NAME,
      CANVAS_SEARCH_TOOL_NAME,
      CANVAS_WRITE_TOOL_NAME,
      CANVAS_ERASE_TOOL_NAME,
      CANVAS_FILL_TOOL_NAME,

      CANVAS_HISTORY_TOOL_NAME,
      CANVAS_CODE_TOOL_NAME,
    ]);
    expect(new Set(names).size).toBe(9);
  });

  it('composes read-only pages without a Blackboard runtime', async () => {
    const groups = createChardeskAgentToolGroups({ canvas, rendering, readOnly: true });
    const tools = createChardeskAgentTools({ canvas, rendering, readOnly: true });
    expect(tools.map(({ name }) => name)).toEqual([
      MATERIALS_READ_TOOL_NAME,
      CANVAS_MANAGE_TOOL_NAME,
      CANVAS_READ_TOOL_NAME,
      CANVAS_SEARCH_TOOL_NAME,
    ]);
    expect(tools.every(({ readOnly }) => readOnly)).toBe(true);
    expect(await groups.canvas[1].execute({})).toMatchObject({
      viewport: null,
      level: 'exact',
    });
    expect(await groups.canvas[2].execute({ query: 'Hello' })).toMatchObject({
      matches: [],
      next: null,
    });
  });

  it('exposes the canonical visual materials as read-only Markdown', async () => {
    const tool = createChardeskMaterialsTool();

    expect(tool).toMatchObject({
      name: MATERIALS_READ_TOOL_NAME,
      title: 'Read CharDesk materials',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    expect(await tool.execute({})).toEqual({
      format: 'text/markdown',
      content: materials,
    });
  });
});

it('applies the canonical input contract before entering host mutation commands', async () => {
  const write = createChardeskAgentTools({ canvas, rendering }).find(
    (tool) => tool.name === CANVAS_WRITE_TOOL_NAME
  )!;
  expect(await write.execute({ at: [0, 0], content: 'text', unexpected: true })).toMatchObject({
    ok: false,
    code: 'invalid_input',
  });
});
