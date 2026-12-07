import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import { toString } from 'mdast-util-to-string';
import type { Root, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import { parse as parseYaml } from 'yaml';
import { pageUrl, readSite } from './site.mjs';

type Site = Awaited<ReturnType<typeof readSite>>;
type Navigation = { groups: { title: string; pages: string[] }[]; aliases?: Record<string, string[]> };
type Section = { title: string; url: string; text: string };
type Page = {
  slug: string; path: string; url: string; title: string; description: string; markdown: string;
  sections: Section[]; parts: { id?: string; markdown: string }[]; text: string; aliases: string[];
};

const markdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);

function visit(node: Root | RootContent, apply: (node: Root | RootContent) => void) {
  apply(node);
  if ('children' in node) for (const child of node.children) visit(child, apply);
}

function localLink(raw: string, site: Site, filename: string, urls: Map<string, string>, references: { url: string; file: string }[]) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(raw)) {
    return /^(?:https?:|mailto:|tel:|\/\/)/iu.test(raw) ? raw : '';
  }
  const [, relative = '', suffix = ''] = raw.match(/^([^?#]*)(.*)$/u) ?? [];
  if (!relative) {
    if (suffix.startsWith('#')) references.push({ url: urls.get(filename) + suffix, file: filename });
    return raw;
  }
  if (relative.startsWith('/')) {
    const url = site.base && (relative === site.base || relative.startsWith(`${site.base}/`)) ? raw : site.base + raw;
    references.push({ url, file: filename });
    return url;
  }
  const resolved = path.resolve(path.dirname(filename), decodeURIComponent(relative));
  const document = urls.get(resolved);
  if (document) {
    references.push({ url: document + suffix, file: filename });
    return document + suffix;
  }
  const fromRepository = path.relative(site.repositoryRoot, resolved);
  if (site.repositoryFiles && fromRepository !== '..' && !fromRepository.startsWith(`..${path.sep}`)) {
    return new URL(fromRepository.split(path.sep).map(encodeURIComponent).join('/') + suffix, site.repositoryFiles).href;
  }
  if (/\.mdx?$/iu.test(relative)) throw new Error(`Unknown Markdown link ${raw} in ${filename}`);
  return raw;
}

export async function loadManual() {
  const site = await readSite();
  const files: string[] = [];
  for await (const file of glob('**/*.{md,mdx}', { cwd: site.content })) files.push(file);
  files.sort();
  const records = files.map(file => {
    const slug = file.replace(/\.mdx?$/u, '').replace(/\/index$/u, '');
    const filename = path.resolve(site.content, file);
    return { file, filename, slug, url: pageUrl(site, slug) };
  });
  if (new Set(records.map(record => record.url)).size !== records.length) throw new Error('Duplicate documentation URL.');
  if (!records.some(record => record.slug === site.home)) throw new Error(`Docs homepage not found: ${site.home}`);
  const navigation: Navigation = site.navigation
    ? JSON.parse(await readFile(site.navigation, 'utf8'))
    : { groups: [{ title: site.headerLabel, pages: [site.home, ...records.filter(record => record.slug !== site.home).map(record => record.slug)] }] };
  const urls = new Map(records.map(record => [record.filename, record.url]));
  const references: { url: string; file: string }[] = [];
  const pages: Page[] = await Promise.all(records.map(async ({ file, filename, slug, url }) => {
    const raw = await readFile(filename, 'utf8');
    const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
    const metadata = frontmatter ? parseYaml(frontmatter[1]) ?? {} : {};
    const markdown = raw.slice(frontmatter?.[0].length ?? 0).trim();
    const tree = markdownParser.parse(markdown);
    const first = tree.children[0];
    const heading = first?.type === 'heading' && first.depth === 1 ? tree.children.shift() : undefined;
    const title = String(metadata.title ?? (heading ? toString(heading) : slug.split('/').at(-1)));
    const description = typeof metadata.description === 'string' ? metadata.description : '';
    const slugger = new GithubSlugger();
    const sections: Section[] = [];
    const blocks: { heading?: Section; children: RootContent[] }[] = [{ children: [] }];
    const definitions = tree.children.filter(node => node.type === 'definition');
    for (const node of tree.children) {
      visit(node, item => {
        if (item.type === 'link' || item.type === 'definition') item.url = localLink(item.url, site, filename, urls, references);
        if (item.type === 'image' && /^(?:[a-z][a-z\d+.-]*:)/iu.test(item.url) && !/^https?:/iu.test(item.url)) item.url = '';
      });
      if (node.type === 'heading') {
        const title = toString(node);
        const id = slugger.slug(title) || slugger.slug('section');
        const section = { title, url: `#${id}`, text: '' };
        sections.push(section);
        blocks.push({ heading: section, children: [] });
      }
      blocks.at(-1)!.children.push(node);
    }
    const parts = blocks.map(block => {
      const children = [...block.children, ...definitions.filter(node => !block.children.includes(node))];
      if (block.heading) block.heading.text = block.children.map(node => toString(node, { includeHtml: false })).join(' ');
      return { id: block.heading?.url.slice(1), markdown: markdownParser.stringify({ type: 'root', children }) };
    });
    return { slug, path: file, url, title, description, markdown, sections, parts, text: blocks[0].children.map(node => toString(node, { includeHtml: false })).join(' '),
      aliases: navigation.aliases?.[slug] ?? [] };
  }));
  const byUrl = new Map(pages.map(page => [page.url, page]));
  const bySlug = new Map(pages.map(page => [page.slug, page]));
  const listed = new Set(navigation.groups.flatMap(group => group.pages));
  const unlisted = pages.filter(page => !listed.has(page.slug));
  if (unlisted.length) {
    navigation.groups.push({ title: site.headerLabel, pages: unlisted.map(page => page.slug) });
  }
  const groups = navigation.groups.map(group => ({ title: group.title, pages: group.pages.map(slug => {
    const page = bySlug.get(slug);
    if (!page) throw new Error(`Unknown navigation page: ${slug}`);
    return { title: page.title, url: page.url, slug };
  }) }));
  for (const reference of references) {
    const address = new URL(reference.url, site.origin);
    const dest = byUrl.get(address.pathname);
    if (!dest && !address.hash && path.posix.extname(address.pathname)) continue;
    if (!dest || (address.hash && !dest.sections.some(section => section.url === decodeURIComponent(address.hash)))) {
      throw new Error(`Broken docs link ${reference.url} in ${reference.file}`);
    }
  }
  return { site, pages, navigation: groups };
}

export async function manualEntries() {
  return (await loadManual()).pages.map(({ slug, path, url, title, description, markdown, sections, text, aliases }) =>
    ({ slug, path, url, title, description, markdown, sections, text, aliases }));
}
