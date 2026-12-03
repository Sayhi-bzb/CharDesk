import { readSite } from '../site.mjs';

export async function loader() {
  const { origin, base } = await readSite();
  return new Response(`User-agent: *\nAllow: /\nSitemap: ${origin}${base}/sitemap.xml\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
