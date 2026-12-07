import { loadManual } from '../content.server';

export async function loader() {
  const { site, pages } = await loadManual();
  return new Response(`# ${site.title}\n\n` + pages.map(page =>
    `- [${page.title}](${site.origin}${page.url}): ${page.description}`).join('\n'), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
