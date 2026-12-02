import { localToolContracts } from './contracts.mjs';
import type { AgentToolDefinition, AgentToolExecutionContext } from './types.ts';
import { validateCanvasToolInput } from './validation.ts';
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
      context?.signal?.throwIfAborted();
      if (!input || typeof input !== 'object' || Array.isArray(input))
        return { ok: false, code: 'invalid_input', message: 'Expected an object.' };
      const contract = localToolContracts.find((tool) => tool.name === name);
      if (!contract)
        return { ok: false, code: 'invalid_input', message: 'Unknown Canvas operation.' };
      if (!validateCanvasToolInput(name, input))
        return {
          ok: false,
          code: 'invalid_input',
          message: 'Parameters do not match the Canvas operation contract.',
        };
      if (!tools.has(name))
        return { ok: false, code: 'unsupported_capability', message: `Unavailable: ${name}` };
      return tools.get(name)!.execute(input, context);
    },
  };
}
