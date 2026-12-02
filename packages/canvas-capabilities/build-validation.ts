import { createRequire } from 'node:module';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';
import { localToolContracts } from './src/contracts.mjs';

const require = createRequire(import.meta.url);

export function buildCanvasValidation() {
  const ajv = new Ajv({ strict: false, code: { source: true, esm: true } });
  for (const { name, inputSchema } of localToolContracts) ajv.addSchema(inputSchema, name);
  const names = localToolContracts.map(({ name }) => name);
  const compiled = standaloneCode(ajv, Object.fromEntries(names.map((name) => [name, name])));
  const code = compiled.replaceAll('require("ajv/dist/runtime/ucs2length").default', 'ucs2length');
  if (/\brequire\(/.test(code)) throw new Error('Canvas validation uses an unsupported Ajv helper.');
  return [
    `import ucs2length from ${JSON.stringify(require.resolve('ajv/dist/runtime/ucs2length.js'))};`,
    code,
    `const validators = new Map(Object.entries({ ${names.join(', ')} }));`,
    'export const validateCanvasToolInput = (name, input) => validators.get(name)?.(input);',
  ].join('\n');
}
