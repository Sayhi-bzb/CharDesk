import { chmod, copyFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

await rm(new URL('../dist', import.meta.url), { recursive: true, force: true });
execFileSync(process.execPath, [new URL('./build-local.ts', import.meta.url).pathname], {
  stdio: 'inherit',
  env: { ...process.env, CHARDESK_RELEASE_BUILD: '1' },
});
await chmod(new URL('../dist/cli.js', import.meta.url), 0o755);
await Promise.all(
  ['LICENSE.beautiful-mermaid', 'LICENSE.marked-terminal', 'UPSTREAM.md'].map((name) =>
    copyFile(
      new URL(`../../chargraph/${name}`, import.meta.url),
      new URL(`../dist/${name}`, import.meta.url)
    )
  )
);
