import { Links, Meta, Outlet, Scripts, ScrollRestoration, isRouteErrorResponse, useNavigate, useRouteError, useRouteLoaderData } from 'react-router';
import { useCallback, type ReactNode } from 'react';
import { DocumentationAppearance } from '@chardesk/docs-ui/appearance';
import { DocumentationLinks, openBrowserLink } from '@chardesk/docs-ui/links';
import { readSite } from './site.mjs';
import './styles.css';
import '@chardesk/fonts/fonts.css';
import '@chardesk/font-maple/fonts.css';

export async function loader() {
  const { title, language, base, icon, appearanceKey } = await readSite();
  return { title, language, base, icon, appearanceKey };
}

export function Layout({ children }: { children: ReactNode }) {
  const site = useRouteLoaderData<typeof loader>('root');
  const appearanceKey = site?.appearanceKey ?? "docs";
  return <html lang={site?.language ?? 'en'}><head>
    <meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
    {site?.icon && <link rel="icon" href={site.icon} />}
    <Meta /><Links />
  </head><body><a className="skip-link" href="#manual-content">Skip to content</a>
    <DocumentationAppearance storagePrefix={appearanceKey}>{children}</DocumentationAppearance><ScrollRestoration /><Scripts />
  </body></html>;
}
export default function App() {
  const navigate = useNavigate();
  const base = useRouteLoaderData<typeof loader>('root')?.base ?? "";
  const openLink = useCallback((href: string, target?: '_blank') => {
    const url = new URL(href, window.location.href);
    if (target !== '_blank' && url.origin === window.location.origin && (!base || url.pathname.startsWith(`${base}/`))) {
      void navigate(`${url.pathname.slice(base.length)}${url.search}${url.hash}`);
    } else openBrowserLink(href, target);
  }, [navigate, base]);
  return <DocumentationLinks onNavigate={openLink}><Outlet /></DocumentationLinks>;
}
export function ErrorBoundary() {
  const error = useRouteError();
  const site = useRouteLoaderData<typeof loader>('root');
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return <main className="manual-error" id="manual-content">
    <title>{`${missing ? 'Page not found' : 'Manual unavailable'} · ${site?.title ?? "Documentation"}`}</title>
    <meta name="robots" content="noindex, nofollow" />
    <h1>{missing ? 'Page not found' : 'Manual unavailable'}</h1>
    <p>{missing ? 'There is no guide at this address.' : 'Reload to try again, or return to the home page.'}</p>
    <a href={`${site?.base ?? ""}/`}>Back to the manual</a>
  </main>;
}
