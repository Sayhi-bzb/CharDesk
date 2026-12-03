import { useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { loadManual } from '../content.server';

import DocumentationPage from '../documentation-page';
export async function loader({ params }: LoaderFunctionArgs) {
  const { site, pages, navigation } = await loadManual();
  const slug = (params['*'] ?? '').replace(/\/$/, '') || site.home;
  const page = pages.find(entry => entry.slug === slug);
  if (!page) throw new Response('Not found', { status: 404 });
  const { title, language, origin, base, brand, headerLabel, repository, footer } = site;
  return { page, navigation, site: { title, language, origin, base, brand, headerLabel, repository, footer } };
}
export default function Article() {
  const data = useLoaderData<typeof loader>();
  const { page, site } = data;
  const canonical = `${site.origin}${page.url}`;
  const schema = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article',
    headline: page.title, description: page.description, url: canonical, inLanguage: site.language,
    publisher: { '@type': 'Organization', name: site.brand?.label ?? site.title, url: site.brand?.url ?? site.origin },
  }).replaceAll('<', '\\u003c');
  return <div className="manual-document">
    <title>{`${page.title} · ${site.title}`}</title><meta name="description" content={page.description} />
    <meta name="robots" content="index, follow" /><link rel="canonical" href={canonical} />
    <meta property="og:title" content={`${page.title} · ${site.title}`} /><meta property="og:description" content={page.description} />
    <meta property="og:url" content={canonical} /><meta property="og:type" content="article" />
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: schema }} />
    <DocumentationPage data={data} />
  </div>;
}
