import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = path.resolve(process.argv[2] ?? '.');
const packages = ['docs-ui', 'cell-ui', 'keyboard', 'fonts', 'font-maple', 'font-fusion', 'font-xiaolai', 'cell-core', 'protocol', 'rendering'];
const stage = await mkdtemp(path.join(tmpdir(), 'chardesk-docs-package-'));
try {
  const manifest = await readJson('packages/docs-template/package.json');
  const app = await readJson('apps/docs/package.json');
  const packageNames = new Set(packages.map(name => `@chardesk/${name}`));
  const extras = Object.fromEntries(Object.entries(app.dependencies).filter(([name]) =>
    !packageNames.has(name) && !['@chardesk/ui', 'fumadocs-core', 'fumadocs-mdx', 'fumadocs-ui', 'lucide-react'].includes(name)));
  manifest.dependencies = { ...extras, ...manifest.dependencies };
  await cp(path.join(root, 'apps/docs/reader'), path.join(stage, 'reader'), { recursive: true });
  for (const file of ['cli.mjs', 'README.md']) {
    await cp(path.join(root, 'packages/docs-template', file), path.join(stage, file));
  }
  for (const file of ['react-router.config.ts', 'vite.config.ts']) {
    const config = await readFile(path.join(root, 'packages/docs-template', file), 'utf8');
    await writeFile(path.join(stage, file), config.replaceAll('../../apps/docs/', './'));
  }
  await mkdir(path.join(stage, 'assets/logo'), { recursive: true });
  for (const file of ['mark.tsx', 'icon.svg']) await cp(path.join(root, 'assets/logo', file), path.join(stage, 'assets/logo', file));
  await cp(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));
  await mkdir(path.join(stage, 'vendor'));
  for (const name of packages) {
    const source = path.join(root, 'packages', name);
    const target = path.join(stage, 'vendor', name);
    const dependency = await readJson(`packages/${name}/package.json`);
    await mkdir(target);
    if (name === 'cell-ui' || name === 'keyboard') {
      for (const [key, entry] of Object.entries(dependency.exports)) {
        if (entry.import.startsWith('./dist/')) {
          const stem = entry.import.replace('./dist/', './src/').replace(/\.js$/u, '');
          const ts = `${stem}.ts`;
          dependency.exports[key] = await readFile(path.join(source, ts)).then(() => ts, () => `${stem}.tsx`);
        }
      }
    }
    const files = [...new Set(
      [...Object.values(dependency.exports).map(entry => typeof entry === 'string' ? entry : entry.import),
        ...(dependency.files ?? []), 'LICENSE', 'LICENSE.xterm']
        .map(file => file.replace(/^\.\//u, '').split('/')[0])
        .filter(file => !['dist', 'README.md'].includes(file) || (file === 'dist' && !['cell-ui', 'keyboard'].includes(name))),
    )];
    for (const file of files) {
      await cp(path.join(source, file), path.join(target, file), {
        recursive: true,
        filter: entry => !/\.(?:test|dom\.test)\.[jt]sx?$/u.test(entry),
      }).catch(error => {
        if (error.code !== 'ENOENT' || !file.startsWith('LICENSE')) throw error;
      });
    }
    if (['font-fusion', 'font-xiaolai'].includes(name)) await cp(path.join(source, 'assets'), path.join(target, 'assets'), { recursive: true });
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ name: dependency.name, type: dependency.type, exports: dependency.exports }));
    for (const [dep, version] of Object.entries(dependency.dependencies ?? {})) {
      if (packageNames.has(dep)) continue;
      if (manifest.dependencies[dep] && manifest.dependencies[dep] !== version) throw new Error(`Conflicting versions for ${dep}`);
      manifest.dependencies[dep] = version;
    }
  }
  const { packages: locked } = await readJson('package-lock.json');
  for (const dep of Object.keys(manifest.dependencies)) {
    const version = locked[`node_modules/${dep}`]?.version;
    if (!version) throw new Error(`No locked docs dependency: ${dep}`);
    manifest.dependencies[dep] = version;
  }
  await writeFile(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await mkdir(out, { recursive: true });
  execFileSync('npm', ['pack', '--quiet', '--ignore-scripts', '--pack-destination', out], { cwd: stage, stdio: 'inherit' });
} finally {
  await rm(stage, { recursive: true, force: true });
}

async function readJson(file) {
  return JSON.parse(await readFile(path.join(root, file), 'utf8'));
}
