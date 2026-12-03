import { loadManual } from '../content.server';

export async function loader() {
  const { site, pages } = await loadManual();
  const urls = pages.map(page => `<url><loc>${site.origin}${page.url.replaceAll('&', '&amp;')}</loc></url>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
}
