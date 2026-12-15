import { expect, test, type Locator, type Page } from '@playwright/test';
import { clickCellTarget, ownerCells, readCellProbe } from '@chardesk/docs-ui/testing';

const ready = (page: Page) => expect(page.locator('[data-cell-probe="manual-article"] canvas').first()).toBeVisible();
const searchText = (page: Page) => page.locator('[data-cell-probe="manual-search"]').evaluate(node => (node as HTMLElement & { __chardeskCellProbeV5?: { text: string } }).__chardeskCellProbeV5?.text ?? '');
async function openSearch(page: Page) {
  await ready(page);
  await clickCellTarget(page.getByRole('button', { name: 'Search the manual', exact: true }));
  await expect(page.getByRole('textbox', { name: 'Search the manual' })).toBeVisible();
}

async function clickSearchResult(result: Locator) {
  const page = result.page();
  const surface = page.locator('[data-cell-probe="manual-search"]');
  const id = await result.getAttribute('data-cell-semantic-id');
  if (!id) throw new Error('Search result has no Cell owner.');
  await page.locator('canvas[data-cell-overlay-root="manual-search-dialog"]').hover();
  await expect.poll(async () => {
    if (ownerCells(await readCellProbe(surface), id).length) return true;
    await page.mouse.wheel(0, 160);
    return false;
  }, { intervals: [100] }).toBe(true);
  await clickCellTarget(result);
}

test('the default page uses the portal header, navigation, contents and Cell article', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('Getting started · CharDesk Manual');
  for (const probe of ['gallery-header', 'gallery-nav-manual-0', 'gallery-toc', 'manual-article']) {
    await expect(page.locator(`[data-cell-probe="${probe}"] canvas`).first()).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Cell view', exact: true })).toHaveCount(0);
  await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font', 'fusion-mono');
});

test('product entry points are visible in navigation', async ({ page }) => {
  await page.goto('/'); await ready(page);
  const entries = [
    ['Web Canvas', '/canvas/'], ['Terminal canvas', '/terminal/'],
    ['Skill', '/agents/skill/'], ['Local MCP', '/agents/connect/'],
    ['WebMCP', '/agents/webmcp/'], ['CLI', '/cli/'],
  ] as const;
  const navigation = page.getByRole('navigation', { name: 'Manual', exact: true });
  for (const [name, href] of entries) {
    await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
});

for (const [query, title, href] of [
  ['技能', 'Skill', '/agents/skill/'],
  ['MCP', 'Local MCP', '/agents/connect/'],
  ['WebMCP', 'WebMCP', '/agents/webmcp/'],
  ['命令行', 'CLI', '/cli/'],
] as const) {
  test(`search opens ${title} from its name or alias`, async ({ page }) => {
    await page.goto('/');
    const documents: string[] = [];
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    });
    await openSearch(page);
    await page.getByRole('textbox', { name: 'Search the manual' }).fill(query);
    const result = page.getByRole('link', { name: new RegExp(`^${title} ·`) }).first();
    await expect(result).toBeVisible();
    await clickSearchResult(result);
    await expect.poll(() => new URL(page.url()).pathname).toBe(href);
    await ready(page);
    await expect(page.getByRole('heading', { name: title, level: 1, exact: true })).toBeVisible();
    const navigation = page.getByRole('navigation', { name: 'Manual', exact: true });
    await expect(navigation.locator('a[aria-current="page"]')).toHaveAccessibleName(title);
    expect(documents).toEqual([]);
  });
}

test('the Cell reader stays visible while the preferred font loads', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/fusion-pixel-*.woff2', async route => { await gate; await route.continue(); });
  try {
    await page.goto('/terminal/#terminal-compatibility', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font-status', 'loading');
    await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font', 'maple');
    await ready(page);
    await expect(page.getByRole('heading', { name: 'Terminal canvas', level: 1 })).toBeVisible();
  } finally { release(); }
  await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font', 'fusion-mono');
  await ready(page);
  await expect(page).toHaveURL(/#terminal-compatibility$/);
});

test('a failed preferred font leaves the Cell reader visible with Maple', async ({ page }) => {
  await page.route('**/fusion-pixel-*.woff2', route => route.abort());
  await page.goto('/');
  await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font-status', 'error');
  await expect(page.locator('.gallery-page')).toHaveAttribute('data-gallery-font', 'maple');
  await ready(page);
});

test('navigation preserves the Cell interface without reloading', async ({ page }) => {
  await page.goto('/'); await ready(page);
  const documents: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
  });
  await clickCellTarget(page.getByRole('navigation', { name: 'Manual', exact: true }).getByRole('link', { name: 'Terminal canvas', exact: true }));
  await expect(page).toHaveURL(/\/terminal\/$/);
  await expect(page.getByRole('heading', { name: 'Terminal canvas', level: 1 })).toBeVisible();
  expect(documents).toEqual([]);
  await clickCellTarget(page.getByRole('navigation', { name: 'On this page', exact: true }).getByRole('link', { name: 'Terminal compatibility', exact: true }));
  await expect(page).toHaveURL(/#terminal-compatibility$/);
  const header = await page.locator('.gallery-header').elementHandle();
  await clickCellTarget(page.getByRole('navigation', { name: 'Manual', exact: true }).getByRole('link', { name: 'Selection', exact: true }));
  await expect(page.getByRole('heading', { name: 'Selection', level: 1 })).toBeVisible();
  expect(await header!.evaluate(node => node.isConnected)).toBe(true);
  const searchLink = page.locator('[data-cell-probe="manual-article"]').getByRole('link', { name: 'search', exact: true });
  await searchLink.focus();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/\/editing\/selection\/$/);
  await clickCellTarget(searchLink);
  await expect(page.getByRole('heading', { name: 'Finding content', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Selection', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/terminal\/#terminal-compatibility$/);
  await clickCellTarget(page.getByRole('link', { name: 'Manual', exact: true }));
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Getting started', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/terminal\/#terminal-compatibility$/);
  await expect(page.getByRole('heading', { name: 'Terminal canvas', level: 1 })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Getting started', level: 1 })).toBeVisible();
  expect(documents).toEqual([]);
});

test('slow navigation keeps the current canvas readable until the next page is ready', async ({ page }) => {
  await page.goto('/terminal/'); await ready(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('**/editing/selection/_.data*', async route => { requested = true; await gate; await route.continue(); });
  try {
    await clickCellTarget(page.getByRole('navigation', { name: 'Manual', exact: true }).getByRole('link', { name: 'Selection', exact: true }));
    await expect.poll(() => requested).toBe(true);
    await expect(page.getByRole('heading', { name: 'Terminal canvas', level: 1 })).toBeVisible();
    await ready(page);
  } finally { release(); }
  await expect(page.getByRole('heading', { name: 'Selection', level: 1 })).toBeVisible();
});

test('Cell search finds an alias and navigates to the actual section', async ({ page }) => {
  await page.goto('/');
  const documents: string[] = [];
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url()); });
  await openSearch(page);
  const search = page.getByRole('textbox', { name: 'Search the manual' });
  await search.fill('copy');
  await expect(page.getByRole('link', { name: /Selection ·/ }).first()).toBeVisible();
  await search.fill('save');
  await expect(page.getByRole('link', { name: /Sessions ·/ }).first()).toBeVisible();
  await search.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: true })));
  await expect(page).toHaveURL(/\/$/);
  await clickSearchResult(page.getByRole('link', { name: /Sessions ·/ }).first());
  await expect(page).toHaveURL(/files\/sessions\/#/);
  await ready(page);
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Manual' }).locator('a[aria-current="page"]')).toHaveAccessibleName('Sessions');
  await expect(search).toHaveCount(0);
  await openSearch(page);
  await page.getByRole('textbox', { name: 'Search the manual' }).fill('selection');
  await expect(page.getByRole('link', { name: /Selection ·/ }).first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Search the manual' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Selection', level: 1 })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search the manual' })).toHaveCount(0);
  expect(documents).toEqual([]);
});

test('search supports keyboard opening, network recovery and dismissal', async ({ page }) => {
  await page.goto('/'); await ready(page);
  await page.route('**/api/search', route => route.abort());
  await page.keyboard.press('Control+k');
  const search = page.getByRole('textbox', { name: 'Search the manual' });
  await expect(search).toBeFocused();
  await search.fill('复制');
  await expect.poll(() => searchText(page)).toContain('Search unavailable');
  await page.unroute('**/api/search');
  await clickCellTarget(page.getByRole('button', { name: 'Retry', exact: true }));
  await expect(page.getByRole('link', { name: /Selection ·/ }).first()).toBeVisible();
  await search.fill('zzzz-no-such-topic');
  await expect.poll(() => searchText(page)).toContain('No results');
  await search.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Search the manual' })).toHaveCount(0);
});

test('search restores its opener after Escape, the Cell close button and the backdrop', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const trigger = page.getByRole('button', { name: 'Search the manual' });
  const search = page.getByRole('textbox', { name: 'Search the manual' });
  const dialog = page.getByRole('dialog', { name: 'Search the manual' });
  const expectClosed = async () => {
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  };

  await trigger.press('Enter');
  await expect(dialog).toHaveCount(1);
  await expect(search).toBeFocused();
  await page.keyboard.press('Control+k');
  await search.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(search).toBeFocused();
  await search.press('Escape');
  await expectClosed();

  await trigger.press('Enter');
  await clickCellTarget(page.getByRole('button', { name: 'Close search' }));
  await expectClosed();

  await trigger.press('Enter');
  await page.locator('.manual-search-backdrop').click({ position: { x: 5, y: 5 } });
  await expectClosed();
});

test('mobile uses the portal Accordion and persists its shared theme', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/editing/selection/'); await ready(page);
  const nav = page.getByRole('navigation', { name: 'Manual' });
  const trigger = nav.getByRole('button', { name: /Browse documentation:/ });
  const terminal = nav.getByRole('link', { name: 'Terminal canvas', exact: true });
  const panel = nav.getByRole('region', { name: /Browse documentation:/ });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(terminal).toHaveCount(0);

  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  const panelId = await trigger.getAttribute('aria-controls');
  expect(panelId).toBeTruthy();
  await expect(panel).toHaveAttribute('id', panelId!);
  const triggerId = await trigger.getAttribute('id');
  expect(triggerId).toBeTruthy();
  await expect(panel).toHaveAttribute('aria-labelledby', triggerId!);
  await expect(trigger).toBeFocused();

  await terminal.focus();
  await expect(terminal).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toHaveCount(0);

  await clickCellTarget(trigger);
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await clickCellTarget(trigger);
  await clickCellTarget(terminal);
  await ready(page);
  await expect(page.getByRole('heading', { name: 'Terminal canvas', exact: true, level: 1 })).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await clickCellTarget(page.getByRole('button', { name: /^(Dark|Light)$/ }));
  const theme = await page.locator('html').getAttribute('data-gallery-theme');
  await page.reload(); await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-gallery-theme', theme!);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the shared code block copies its actual source', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as Window & { copied?: string }).copied = text; } } }));
  await page.goto('/terminal/'); await ready(page);
  await clickCellTarget(page.getByRole('button', { name: 'Copy code', exact: true }).first());
  await expect.poll(() => page.evaluate(() => (window as Window & { copied?: string }).copied)).toBe('chardesk');
});

test('missing pages offer a recovery link and are not indexed', async ({ page }) => {
  await page.goto('/does-not-exist/');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
});
