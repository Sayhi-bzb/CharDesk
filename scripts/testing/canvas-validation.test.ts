import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { buildCanvasValidation } from '../../packages/canvas-capabilities/build-validation';

it('runs the generated Canvas read validator with identifiers and historical versions', () => {
  const inputs = [
    { canvasId: '畫布', pageId: '首頁', viewport: [-4, -2, 8, 3] },
    { version: 'saved' },
    { version: '' },
    { pageId: '' },
    { scope: 'canvas', level: 'exact' },
  ];
  const output = execFileSync(process.execPath, ['--input-type=module'], {
    encoding: 'utf8',
    input: [
      buildCanvasValidation(),
      `const inputs = ${JSON.stringify(inputs)};`,
      "process.stdout.write(JSON.stringify(inputs.map(input => validateCanvasToolInput('canvas_read', input))));",
    ].join('\n'),
  });
  expect(JSON.parse(output)).toEqual([true, true, false, false, false]);
});
