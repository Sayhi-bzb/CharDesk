import { createRequire } from 'node:module';
import Ajv from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import { executionToolContracts } from './src/contracts.mjs';

const require = createRequire(import.meta.url);

export function buildCanvasValidation() {
  const ajv = new Ajv({ strict: false, code: { source: true, esm: true } });
  for (const { name, inputSchema } of executionToolContracts) ajv.addSchema(inputSchema, name);
  const names = executionToolContracts.map(({ name }) => name);
  const compiled = standaloneCode(ajv, Object.fromEntries(names.map((name) => [name, name])));
  const code = compiled.replaceAll('require("ajv/dist/runtime/ucs2length").default', 'ucs2length');
  if (/\brequire\(/.test(code)) throw new Error('Canvas validation uses an unsupported Ajv helper.');
  return [
    `import ucs2lengthModule from ${JSON.stringify(require.resolve('ajv/dist/runtime/ucs2length.js'))};`,
    'const ucs2length = ucs2lengthModule.default ?? ucs2lengthModule;',
    code,
    `const validators = new Map(Object.entries({ ${names.join(', ')} }));`,
    'export const getCanvasToolValidator = (name) => validators.get(name);',
    'export const validateCanvasToolInput = (name, input) => validators.get(name)?.(input);',
  ].join('\n');
}
