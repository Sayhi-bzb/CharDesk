import { fileURLToPath } from 'node:url';
import { manualProject } from '../../apps/docs/reader/project';

export default await manualProject(process.env.DOCS_SITE_CONFIG ?? fileURLToPath(new URL('../../apps/docs/docs.config.json', import.meta.url)));
