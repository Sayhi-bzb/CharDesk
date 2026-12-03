#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const packageDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { positionals: [command, ...extra], values } = parseArgs({
  allowPositionals: true,
  options: { config: { type: 'string', default: 'docs.config.json' }, out: { type: 'string', default: 'dist' },
    port: { type: 'string', default: '5174' }, help: { type: 'boolean', short: 'h' } },
});

async function run() {
  if (!command || values.help) {
    console.log('Usage: chardesk-docs <dev|build> [--config docs.config.json] [--out dist] [--port 5174]');
    return;
  }
  if (extra.length || !['dev', 'build'].includes(command)) throw new Error('Choose dev or build.');
  const config = path.resolve(values.config);
  const output = path.resolve(values.out);
  const existing = command === 'build' && await stat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && !await stat(path.join(output, '.chardesk-docs')).catch(() => false)) {
    throw new Error(`Choose an empty output destination: ${output}`);
  }
  const working = await mkdtemp(path.join(tmpdir(), 'chardesk-docs-'));
  try {
    await Promise.all(['reader', 'vendor', 'assets', 'react-router.config.ts', 'vite.config.ts'].map(entry =>
      cp(path.join(packageDir, entry), path.join(working, entry), { recursive: true })));
    const manifest = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
    await writeFile(path.join(working, 'package.json'), JSON.stringify(manifest));
    const modules = path.join(working, 'node_modules');
    await mkdir(modules);
    await Promise.all(Object.keys(manifest.dependencies).map(async name => {
      const base = require.resolve.paths(name)?.map(directory => path.join(directory, name)) ?? [];
      for (const candidate of base) {
        if (!await stat(path.join(candidate, 'package.json')).catch(() => false)) continue;
        const destination = path.join(modules, name);
        await mkdir(path.dirname(destination), { recursive: true });
        await symlink(candidate, destination, 'junction');
        return;
      }
      throw new Error(`Missing docs dependency: ${name}`);
    }));
    const routerManifestPath = require.resolve('@react-router/dev/package.json');
    const routerManifest = JSON.parse(await readFile(routerManifestPath, 'utf8'));
    const router = path.resolve(path.dirname(routerManifestPath), routerManifest.bin['react-router']);
    const args = command === 'dev' ? ['dev', '--host', '127.0.0.1', '--port', values.port, '--strictPort'] : ['build'];
    const child = spawn(process.execPath, [router, ...args], {
      cwd: working, stdio: 'inherit', env: { ...process.env, DOCS_SITE_CONFIG: config },
    });
    await new Promise((resolve, reject) => {
      const stop = () => child.kill();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      child.once('error', reject);
      child.once('close', (code, signal) => {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        if (code === 0 || (command === 'dev' && signal)) resolve();
        else reject(new Error(`Docs ${command} failed (${code ?? signal}).`));
      });
    });
    if (command === 'build') {
      await mkdir(path.dirname(output), { recursive: true });
      const staging = await mkdtemp(path.join(path.dirname(output), '.docs-dist-'));
      try {
        const { readSite } = await import(path.join(packageDir, 'reader/site.mjs'));
        const site = await readSite(config);
        const client = path.join(working, 'build/client');
        const prerendered = path.join(client, site.base);
        await cp(client, staging, { recursive: true, filter: entry => !site.base || entry !== prerendered });
        if (site.base) await cp(prerendered, staging, { recursive: true });
        const escape = value => value.replace(/[&"<]/gu, char => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;' })[char]);
        await writeFile(path.join(staging, '404.html'), `<!doctype html><html lang="${escape(site.language)}"><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Page not found</title><main><h1>Page not found</h1><a href="${escape(site.base)}/">Back to the documentation</a></main></html>\n`);
        await writeFile(path.join(staging, '.chardesk-docs'), '');
        if (existing) await rename(output, path.join(staging, '.previous'));
        try { await rename(staging, output); }
        catch (error) {
          if (existing) await rename(path.join(staging, '.previous'), output);
          throw error;
        }
        if (existing) await rm(path.join(output, '.previous'), { recursive: true });
        console.log(`Built documentation in ${output}`);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
  } finally {
    await rm(working, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
