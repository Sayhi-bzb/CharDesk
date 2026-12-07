import type { Config } from '@react-router/dev/config';
import { glob } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createGetUrl, getSlugs } from 'fumadocs-core/source';
import { manualProject } from './reader/project';

const publicBase = '/docs';
const docsUrl = createGetUrl(publicBase);

const engineering: Config = {
  appDirectory: 'app',
  buildDirectory: 'engineering-build',
  basename: '/docs/',
  ssr: false,
  async prerender({ getStaticPaths }) {
    const paths = new Set([...getStaticPaths(), '/api/search', '/llms.txt', '/llms-full.txt', '/agent-routes.json']);
    for await (const entry of glob('**/*.mdx', { cwd: 'content/docs' })) {
      const slugs = getSlugs(entry);
      paths.add(docsUrl(slugs).slice(publicBase.length) || '/');
      if (slugs[0] === 'development') paths.add(`/llms.mdx/${slugs.join('/')}/content.md`);
    }
    return [...paths];
  },
};

export default process.env.DOCS_BUILD_TARGET === 'engineering' ? engineering : await manualProject(process.env.DOCS_SITE_CONFIG ?? fileURLToPath(new URL('./docs.config.json', import.meta.url)));
