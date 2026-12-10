import { createCanvasCapabilities } from '@chardesk/canvas-capabilities/index';
import { canvasFailure } from '@chardesk/canvas-capabilities/contracts';
import { ToolReferenceScopeError } from '@chardesk/canvas-capabilities/toolReferences';
import type { AgentToolDefinition } from './contracts';
import type { CanvasRuntime } from '@/domains/canvas/public';
import {
  createCanvasReadTool,
  createCanvasWriteTool,
  createCanvasEraseTool,
  createCanvasFillTool,
  createCanvasHistoryTool,
  createCanvasSearchTool,
  createCanvasManageTool,
} from './canvasTools';
import { createTransactionalCanvasCodeTool } from './canvasCode';
import { createChardeskMaterialsTool } from './materialsTools';
import type { CanvasToolRendering } from './canvasRendering';
import { presentBrowserToolReferences, resolveBrowserToolReferences } from './toolReferenceStore';

type ChardeskAgentToolDependencies = Readonly<{
  canvas: Parameters<typeof createCanvasManageTool>[0] &
    Parameters<typeof createCanvasReadTool>[0] &
    Parameters<typeof createCanvasWriteTool>[0] &
    Parameters<typeof createCanvasEraseTool>[0] &
    Parameters<typeof createCanvasFillTool>[0] &
    Parameters<typeof createCanvasHistoryTool>[0] &
    Pick<CanvasRuntime, 'materializeSession' | 'documents'> & {
      commands: {
        history?: {
          beginCheckpoint: (
            operationId?: string,
            canvasId?: string,
            pageId?: string
          ) => { commit: () => void; cancel: () => void };
          undoOperation?: (operationId: string, canvasId?: string, pageId?: string) => boolean;
        };
      };
    };
  readOnly?: boolean;
  rendering: CanvasToolRendering;
}>;

export const createChardeskAgentToolGroups = (
  dependencies: ChardeskAgentToolDependencies
): Readonly<Record<'materials' | 'canvas', readonly AgentToolDefinition[]>> => ({
  materials: [createChardeskMaterialsTool()],
  canvas: [
    createCanvasManageTool(dependencies.canvas, dependencies.readOnly),
    createCanvasReadTool(dependencies.canvas, dependencies.rendering),
    createCanvasSearchTool(dependencies.canvas),
    ...(dependencies.readOnly
      ? []
      : [
          createCanvasWriteTool(dependencies.canvas, dependencies.rendering),
          createCanvasEraseTool(dependencies.canvas),
          createCanvasFillTool(dependencies.canvas),
          createCanvasHistoryTool(dependencies.canvas),
          createTransactionalCanvasCodeTool(dependencies.canvas, dependencies.rendering, createCanvasManageTool(dependencies.canvas)),
        ]),
  ],
});

export const createChardeskAgentTools = (
  dependencies: ChardeskAgentToolDependencies
): readonly AgentToolDefinition[] => {
  const groups = createChardeskAgentToolGroups(dependencies);
  const capabilities = createCanvasCapabilities({ tools: groups.canvas });
  return [
    ...groups.materials,
    ...groups.canvas.map((tool) => ({
      ...tool,
      execute: async (
        input: Record<string, unknown>,
        context?: Parameters<typeof capabilities.execute>[2]
      ) => {
        if (!input || typeof input !== 'object' || Array.isArray(input))
          return capabilities.execute(tool.name, input, context);
        await dependencies.canvas.ready;
        const active = dependencies.canvas.getState().activeCanvasId;
        const supplied = input.canvasId;
        const target = typeof supplied === 'string' ? supplied : active;
        const broadcast = tool.name === 'canvas_manage' && (input.action === 'list' || input.action === 'create');
        const bound = !broadcast && supplied === undefined && target ? { ...input, canvasId: target } : input;
        let resolved = bound;
        try {
          if (target) resolved = await resolveBrowserToolReferences(target, bound);
        } catch (error) {
          if (error instanceof ToolReferenceScopeError) return canvasFailure(error.code, error.message);
          throw error;
        }
        const result = await capabilities.execute(tool.name, resolved, context);
        const resultCanvas = result && typeof result === 'object' && 'canvasId' in result ? result.canvasId : undefined;
        const scope = typeof resultCanvas === 'string' ? resultCanvas : target;
        return presentBrowserToolReferences(scope ?? '', tool.name, result, input.diagnostics === true);
      },
    })),
  ];
};
