import { prepareSnapshotFonts } from './snapshotFonts.ts';
import { readFileSync, constants } from 'node:fs';
import { cp, copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(resolve(directory, 'tsconfig.json'), 'utf8')) as {
  compilerOptions: { baseUrl: string; paths: Record<string, string[]> };
};
const root = resolve(directory, config.compilerOptions.baseUrl);
const command = process.argv[2] ?? 'start';
await mkdir(resolve(directory, 'dist'), { recursive: true });
await copyFile(
  resolve(root, 'packages/terminal/src/tachyonfx.wasm'),
  resolve(directory, 'dist/tachyonfx.wasm')
);
await copyFile(
  resolve(root, 'packages/chargraph/src/codex-layout.wasm'),
  resolve(directory, 'dist/codex-layout.wasm')
);
await cp(
  resolve(root, 'apps/canvas/public/data/characters'),
  resolve(directory, 'dist/characters'),
  { recursive: true, mode: constants.COPYFILE_FICLONE }
);
await prepareSnapshotFonts(root, resolve(directory, 'dist/snapshot-fonts'));
const tests = [...new Bun.Glob('src/*.test.ts').scanSync({ cwd: directory })];
const fixtures = [...new Bun.Glob('src/fixtures/*.ts').scanSync({ cwd: directory })];
let entrypoints = ['src/main.ts'];
if (command === 'test') entrypoints = [...tests, ...fixtures];
else if (command === 'audit') entrypoints = ['src/fixtures/architectureAudit.ts'];
const result = await Bun.build({
  entrypoints: [
    ...entrypoints.map((path) => resolve(directory, path)),
    resolve(root, 'packages/chargraph/src/layout/elk-worker.ts'),
    resolve(root, 'packages/local-runtime/src/document-worker.ts'),
  ],
  target: 'bun',
  outdir: resolve(directory, 'dist'),
  naming: '[name].[ext]',
  external: [
    '@opentui/core',
    '@opentui/core/*',
    'bun:test',
    'quickjs-emscripten',
    'yjs',
    '@napi-rs/canvas',
    '@napi-rs/clipboard',
    '@teddyzhu/clipboard',
  ],
  plugins: [
    {
      name: 'chardesk-demo-sources',
      setup(build) {
        build.onResolve({ filter: /^(@chardesk\/|@\/)/ }, ({ path }) => {
          const candidate =
            config.compilerOptions.paths[path]?.[0] ??
            Object.entries(config.compilerOptions.paths).flatMap(([key, values]) => {
              const prefix = key.endsWith('*') ? key.slice(0, -1) : null;
              return prefix && path.startsWith(prefix)
                ? [values[0]!.replace('*', path.slice(prefix.length))]
                : [];
            })[0];
          if (!candidate) return;
          return { path: Bun.resolveSync(resolve(root, candidate), root) };
        });
      },
    },
  ],
});
if (!result.success) throw new AggregateError(result.logs, 'Demo build failed');
if (command !== 'build') {
  const script = command === 'audit' ? 'architectureAudit.js' : 'main.js';
  const executable =
    command === 'test'
      ? [
          'test',
          ...result.outputs
            .filter((output) => output.path.endsWith('.test.js'))
            .map((output) => output.path),
          ...process.argv.slice(3),
        ]
      : [resolve(directory, 'dist', script), ...process.argv.slice(3)];
  const child = Bun.spawn([process.execPath, ...executable], {
    cwd: directory,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const forward = () => child.kill('SIGTERM');
  process.on('SIGTERM', forward);
  try {
    process.exitCode = await child.exited;
  } finally {
    process.off('SIGTERM', forward);
  }
}
