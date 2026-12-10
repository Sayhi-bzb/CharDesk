import { canvasFailure, executionToolContracts } from './contracts.mjs';
import { getCanvasToolValidator } from './validation.ts';

export const inputContractFailure = (name: string, input: Record<string, unknown>) => {
  const action = input.action;
  const validate = getCanvasToolValidator(name);
  if (!validate || validate(input)) return;
  const errors = validate.errors ?? [];
  const alternatives = executionToolContracts.find(tool => tool.name === name)?.inputSchema.oneOf;
  const actionBranch = typeof action === 'string' && Array.isArray(alternatives)
    ? alternatives.findIndex(branch => branch.properties?.action?.const === action)
    : -1;
  const fields = new Set<string>();
  for (const { keyword, schemaPath, instancePath, params } of errors) {
    if (actionBranch >= 0 && schemaPath.startsWith('#/oneOf/') && !schemaPath.startsWith(`#/oneOf/${actionBranch}/`)) continue;
    const property = keyword === 'required' ? params.missingProperty
      : keyword === 'additionalProperties' ? params.additionalProperty : undefined;
    if (typeof property === 'string') {
      fields.add(`${instancePath}/${property.replaceAll('~', '~0').replaceAll('/', '~1')}`);
    } else if (instancePath) fields.add(instancePath);
  }
  return canvasFailure('invalid_input', 'Parameters do not match the Canvas operation contract.',
    fields.size ? { fields: [...fields] } : undefined);
};
