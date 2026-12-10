import { canvasFailure, localToolContracts } from './contracts.mjs';
import type { AgentToolDefinition, AgentToolExecutionContext } from './types.ts';
import { inputContractFailure } from './inputContractFailure.ts';
import { invalidCanvasBounds, normalizeCanvasRegionInput } from './regionInput.ts';
export type { AgentToolDefinition } from './types.ts';
export { validateCanvasToolInput } from './validation.ts';
export type CapabilityHost = { tools: readonly AgentToolDefinition[] };
export function createCanvasCapabilities(host: CapabilityHost) {
  const tools = new Map(host.tools.map((tool) => [tool.name, tool]));
  return {
    tools: host.tools,
    async execute(
      name: string,
      input: Record<string, unknown>,
      context?: AgentToolExecutionContext
    ) {
      if (context?.signal?.aborted) return canvasFailure('request_cancelled', 'Canvas request cancelled before execution.');
      if (!input || typeof input !== 'object' || Array.isArray(input))
        return { ok: false, code: 'invalid_input', message: 'Expected an object.' };
      const contract = localToolContracts.find((tool) => tool.name === name);
      if (!contract)
        return { ok: false, code: 'invalid_input', message: 'Unknown Canvas operation.' };
      const normalized = normalizeCanvasRegionInput(name, input);
      if (!normalized) return invalidCanvasBounds(name, input);
      const invalid = inputContractFailure(name, normalized);
      if (invalid) return invalid;
      if (!tools.has(name))
        return { ok: false, code: 'unsupported_capability', message: `Unavailable: ${name}` };
      return tools.get(name)!.execute(normalized, context);
    },
  };
}
