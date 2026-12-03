import type { Config } from '@react-router/dev/config';
import { glob } from 'node:fs/promises';
import { readSite } from './site.mjs';

export async function manualProject(config?: string): Promise<Config> {
  const site = await readSite(config);
  return {
    appDirectory: 'reader',
    basename: `${site.base}/`,
    ssr: false,
    async prerender({ getStaticPaths }) {
      const paths = new Set([...getStaticPaths(), '/api/search', '/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml']);
      for await (const entry of glob('**/*.{md,mdx}', { cwd: site.content })) {
        const slug = entry.replace(/\.mdx?$/u, '').replace(/\/index$/u, '');
        paths.add(slug === site.home ? '/' : `/${slug.split('/').map(encodeURIComponent).join('/')}/`);
      }
      return [...paths];
    },
  };
}
