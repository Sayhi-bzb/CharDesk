import { isCanvasReadViewport } from '@chardesk/editor-core/viewport';
import { canvasFailure, canvasScriptRegions } from './contracts.mjs';

export const invalidCanvasBounds = (name: string, input: Record<string, unknown>) =>
  canvasFailure('invalid_input',
    'Use bounds [x,y,width,height] or legacy region fields alone. Width and height must be positive, and coordinates and edges must be safe integers.',
    { fields: ['bounds', ...(canvasScriptRegions[name] ?? [])].filter(key => input[key] !== undefined).map(key => `/${key}`) });

export function normalizeCanvasRegionInput(name: string, input: Record<string, unknown>): Record<string, unknown> | null {
  const legacy = canvasScriptRegions[name];
  if (!legacy) return input;
  if (input.bounds === undefined) {
    if (legacy.length === 1 && input.viewport !== undefined && !isCanvasReadViewport(input.viewport)) return null;
    if (legacy.length === 2 && Array.isArray(input.at) && input.at.length === 2 &&
        Array.isArray(input.size) && input.size.length === 2 && !isCanvasReadViewport([...input.at, ...input.size])) return null;
    return input;
  }
  const { bounds, ...rest } = input;
  if (!isCanvasReadViewport(bounds) || legacy.some(key => rest[key] !== undefined)) return null;
  if (legacy.length === 1) return { ...rest, viewport: bounds };
  const [x, y, width, height] = bounds;
  return { ...rest, at: [x, y], size: [width, height] };
}
