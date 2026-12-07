import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {{label: string, url: string}} SiteLink
 * @typedef {{title: string, language: string, siteUrl: string, content: string, home: string, navigation?: string, publicDirectory?: string, icon?: string, appearanceKey?: string, brand?: SiteLink, headerLabel?: string, repository?: string, repositoryFiles?: string, footer?: SiteLink[]}} SiteConfig
 */
export async function readSite(file = process.env.DOCS_SITE_CONFIG ?? 'docs.config.json') {
  const root = path.dirname(path.resolve(file));
  /** @type {SiteConfig} */
  const config = JSON.parse(await readFile(file, 'utf8'));
  for (const key of ['title', 'language', 'siteUrl', 'content', 'home']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error(`Missing docs configuration field: ${key}`);
  }
  const url = new URL(config.siteUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.search || url.hash) throw new Error('siteUrl must be an HTTP(S) URL without a query or fragment.');
  const base = url.pathname.replace(/\/+$/u, '');
  return {
    title: config.title,
    language: config.language,
    origin: url.origin,
    base,
    home: config.home,
    content: path.resolve(root, config.content),
    navigation: config.navigation && path.resolve(root, config.navigation),
    publicDirectory: config.publicDirectory && path.resolve(root, config.publicDirectory),
    icon: config.icon && `${base}/${config.icon}`,
    appearanceKey: config.appearanceKey ?? `docs:${url.origin}${base}`,
    brand: config.brand,
    headerLabel: config.headerLabel ?? config.title,
    repository: config.repository,
    repositoryFiles: config.repositoryFiles && new URL(config.repositoryFiles),
    repositoryRoot: path.resolve(root, config.repositoryRoot ?? "."),
    footer: config.footer ?? [],
  };
}

/** @param {{home: string, base: string}} site @param {string} slug */
export function pageUrl(site, slug) {
  return slug === site.home ? `${site.base}/` : `${site.base}/${slug.split('/').map(encodeURIComponent).join('/')}/`;
}
