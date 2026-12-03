import { reactRouter } from '@react-router/dev/vite';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { readSite } from '../../apps/docs/reader/site.mjs';

export default defineConfig(async () => {
  const config = process.env.DOCS_SITE_CONFIG;
  if (!config) return {};
  const site = await readSite(config);
  const aliases = readdirSync('vendor').flatMap(directory => {
    const folder = path.resolve('vendor', directory);
    const manifest = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8'));
    return Object.entries(manifest.exports).map(([key, target]) => {
      const moduleName = key === '.' ? manifest.name : manifest.name + key.slice(1);
      const source = typeof target === 'string' ? target : (target as { import: string }).import;
      return { find: new RegExp(`^${moduleName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?=\\?|$)`, 'u'), replacement: path.join(folder, source) };
    });
  });
  return {
    plugins: [reactRouter(), {
      name: 'docs-content',
      configureServer(server) { server.watcher.add(site.content); },
      handleHotUpdate({ file, server }) {
        if (!file.startsWith(`${site.content}${path.sep}`)) return;
        server.ws.send({ type: 'full-reload' });
        return [];
      },
    }],
    base: `${site.base}/`,
    publicDir: site.publicDirectory ?? false,
    resolve: { alias: aliases, dedupe: ['react', 'react-dom'] },
    ssr: { noExternal: [/^@chardesk\//u] },
  };
});
