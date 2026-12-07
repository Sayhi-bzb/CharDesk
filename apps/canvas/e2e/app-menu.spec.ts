import { expect, test } from '@playwright/test';

test.describe('App menu', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('chardesk-onboarding-v1', 'completed');
    });
  });

  test('shows the same-origin GitHub Star snapshot when the menu opens', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/github-stars', async (route) => {
      requests += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ count: 1234, updatedAt: '2026-09-23T12:00:00.000Z' }),
      });
    });
    await page.goto('/');
    expect(requests).toBe(0);
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('menuitem', { name: /GitHub.*1,234/ })).toBeVisible();
    expect(requests).toBe(1);
  });

  test('round-trips a native CharDesk project file', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'Select canvas' }).click();
    await page
      .getByRole('button', { name: /^Manage / })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Export' }).hover();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'CharDesk' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^chardesk-\d+\.chardesk$/);
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    if (!downloadPath) return;

    const initialSessionCount = await page.locator('[data-canvas-session-row]').count();
    await page.locator('input[type="file"]').first().setInputFiles(downloadPath);
    await expect(page.locator('[data-canvas-session-row]')).toHaveCount(initialSessionCount + 1);
  });

  test('keeps inline actions open and closes when focus leaves', async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const trigger = page.getByRole('button', { name: 'Open menu' });
    const menuContent = page.locator('[data-slot="dropdown-menu-content"]');
    const canvasBreadcrumb = page.getByRole('button', { name: 'Select canvas' });
    await expect(trigger).toBeVisible();
    await expect(page.locator('[data-slot="sidebar-footer"]')).toHaveCount(0);

    const gridControl = page.getByTestId('zoom-grid');
    const minimapControl = page.getByRole('button', { name: 'Minimap' });
    await expect(gridControl).toHaveAttribute('aria-pressed', 'false');
    await gridControl.click();
    await expect(gridControl).toHaveAttribute('aria-pressed', 'true');
    await minimapControl.click();
    const minimap = page.getByLabel('Canvas minimap');
    await expect(minimap).toBeVisible();
    const minimapBox = await minimap.boundingBox();
    const minimapControlBox = await minimapControl.boundingBox();
    expect(minimapBox).not.toBeNull();
    expect(minimapControlBox).not.toBeNull();
    expect(minimapBox!.y + minimapBox!.height).toBeLessThan(minimapControlBox!.y);

    const triggerBox = await trigger.boundingBox();
    const breadcrumbBox = await canvasBreadcrumb.boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(breadcrumbBox).not.toBeNull();
    expect(triggerBox!.x + triggerBox!.width).toBeLessThanOrEqual(breadcrumbBox!.x);

    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Open menu' });
    await expect(menu).toBeVisible();
    for (const name of ['Split', 'Zen', 'Clear canvas', 'Settings', 'Help', 'GitHub']) {
      await expect(menu.getByRole('menuitem', { name: new RegExp(`^${name}`) })).toBeVisible();
    }

    const separator = menu.locator('[data-slot="dropdown-menu-separator"]');
    await expect(separator).toHaveCount(1);
    await expect(separator).toHaveCSS('height', '2px');
    await expect(separator).toHaveClass(/rounded-full/, /bg-separator/);

    await page.mouse.click(700, 500);
    await expect(menuContent).toHaveCount(0);

    await trigger.click();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(menuContent).toHaveCount(0);

    const securityControl = page.getByRole('button', { name: 'Data security' });
    const securityBox = await securityControl.boundingBox();
    expect(securityBox).not.toBeNull();
    expect(securityBox!.x + securityBox!.width).toBe(1428);
    expect(securityBox!.y + securityBox!.height).toBe(888);
    await expect(page.locator('[data-slot="sidebar-content"]')).toHaveCSS('padding-bottom', '0px');

    await securityControl.click();
    await expect(page.getByRole('dialog')).toContainText('Data security');
    await page.keyboard.press('Escape');

    await trigger.click();
    await page
      .getByRole('menu', { name: 'Open menu' })
      .getByRole('menuitem', { name: 'Clear canvas' })
      .click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(menuContent).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  test('hides split-view controls in Zen, keeps the context menu, and restores pane state', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('chardesk-canvas-split-enabled', 'true');
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const trigger = page.getByRole('button', { name: 'Open menu' });
    const sideRegion = page.locator('[data-editor-chrome-region="side-end"]');
    await expect(page.getByRole('button', { name: 'Select canvas' })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Toggle inspector' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeVisible();
    await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Data security' })).toBeVisible();
    await expect(sideRegion).toBeVisible();

    const primaryView = page.getByTestId('canvas-view-primary');
    const secondaryView = page.getByTestId('canvas-view-secondary');
    const primarySelector = page.getByTestId('canvas-session-selector-primary');
    const secondarySelector = page.getByTestId('canvas-session-selector-secondary');
    await expect(primaryView).toBeVisible();
    await expect(secondaryView).toBeVisible();
    await expect(primarySelector).toBeVisible();
    await expect(secondarySelector).toBeVisible();
    const primarySessionId = await primaryView.getAttribute('data-session-id');
    const secondarySessionId = await secondaryView.getAttribute('data-session-id');

    await trigger.click();
    await page.getByRole('menuitem', { name: 'Zen' }).click();

    await expect(trigger).toBeVisible();
    await expect(primarySelector).toHaveCount(0);
    await expect(secondarySelector).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Toggle inspector' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Zoom out' })).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Data security' })).toHaveCount(0);
    await expect(sideRegion).toHaveCount(0);
    await expect(primaryView).toBeVisible();
    await expect(secondaryView).toBeVisible();
    await expect(page.getByRole('separator', { name: 'Resize canvas views' })).toBeVisible();
    await expect(page.getByTestId('app-top-bar')).toHaveAttribute('data-zen-mode', 'true');

    const contextMenu = page.locator('[data-slot="context-menu-content"]');
    await primaryView.getByTestId('canvas-editor-surface').click({ button: 'right' });
    await expect(contextMenu.getByRole('menuitem', { name: /^Paste\b/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(contextMenu).toBeHidden();
    await expect(page.getByTestId('app-top-bar')).toHaveAttribute('data-zen-mode', 'true');

    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('menuitem', { name: 'Exit Zen' }).click();

    await expect(primarySelector).toBeVisible();
    await expect(secondarySelector).toBeVisible();
    await expect(primaryView).toHaveAttribute('data-session-id', primarySessionId ?? '');
    await expect(secondaryView).toHaveAttribute('data-session-id', secondarySessionId ?? '');
    await expect(page.getByRole('button', { name: 'Toggle inspector' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeVisible();
    await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Data security' })).toBeVisible();
    await expect(sideRegion).toBeVisible();
  });

  test('copies one clipped range as Markdown from the context menu', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => localStorage.setItem('test-markdown-copy', text) },
      });
    });
    await page.goto('/');
    await page.evaluate(async () => {
      const { getApplicationEditorHost } = await import('../src/app/compositionRoot.ts');
      const { canvas } = getApplicationEditorHost();
      await canvas.ready;
      canvas.commands.grid.replace([
        ['0,0', { char: 'a', color: '#000000' }],
        ['1,0', { char: 'b', color: '#000000', attrs: { bold: true } }],
        ['2,0', { char: 'c', color: '#000000', attrs: { bold: true } }],
        ['0,1', { char: 'd', color: '#000000' }],
        ['1,1', { char: 'e', color: '#000000' }],
      ]);
      canvas.commands.staticGrid.setSelectionRange({ start: { x: 0, y: 0 }, end: { x: 1, y: 1 } });
    });
    await page.getByTestId('canvas-editor-surface').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown', exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('test-markdown-copy'))).toBe('a**b**\nde');
  });

  test('copies just the complete selected table column and matches Canvas Read', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => localStorage.setItem('test-table-column-copy', text) },
      });
    });
    await page.goto('/?webmcp=polyfill');
    await expect(page.locator('html')).toHaveAttribute('data-webmcp-status', 'ready', { timeout: 15_000 });
    const result = await page.evaluate(async () => {
      const { getApplicationEditorHost } = await import('../src/app/compositionRoot.ts');
      const { canvas } = getApplicationEditorHost();
      const context = (document as Document & { modelContext: {
        getTools(): Promise<Array<{ name: string }>>;
        executeTool(tool: { name: string }, input: string): Promise<unknown>;
      } }).modelContext;
      const tools = await context.getTools();
      const call = async (name: string, input: object) => {
        const result = await context.executeTool(tools.find(tool => tool.name === name)!, JSON.stringify(input));
        return typeof result === 'string' ? JSON.parse(result) : result;
      };
      await canvas.ready;
      canvas.commands.grid.replace([]);
      const written = await call('canvas_write', { at: [0, 0], format: 'markdown',
        content: '| Fruit | Qty |\n| :--- | ---: |\n| **Green apple** | 3 |\n| | 2 |\n| Pear | 1 |' });
      const [, , , height] = written.bounds;
      canvas.commands.staticGrid.setSelectionRange({ start: { x: 0, y: 0 }, end: { x: 12, y: height - 1 } });
      return (await call('canvas_read', { viewport: [0, 0, 13, height] })).content;
    });
    const expected = '| Fruit |\n| :--- |\n| **Green apple** |\n|  |\n| Pear |';
    expect(result).toBe(expected);
    await page.getByTestId('canvas-editor-surface').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown', exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('test-table-column-copy'))).toBe(expected);
  });

  test('chooses Markdown for a single context-menu paste', async ({ page }) => {
    await page.addInitScript(() => {
      const source = '**格式覆盖**\n\n```python\nresult = 3\n```';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: async () => [new ClipboardItem({
            'text/plain': new Blob([source], { type: 'text/plain' }),
            'text/html': new Blob([`<pre>${source}</pre>`], { type: 'text/html' }),
          })],
        },
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.evaluate(async () => {
      const { getApplicationEditorHost } = await import('../src/app/compositionRoot.ts');
      const { canvas, textRendering } = getApplicationEditorHost();
      await canvas.ready;
      canvas.commands.grid.replace([]);
      canvas.commands.staticGrid.setActiveCell({ x: 0, y: 0 });
      textRendering.setProfile({ ...textRendering.getProfile(), mode: 'raw' });
    });

    await page.getByTestId('canvas-editor-surface').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Paste', exact: true }).hover();
    const formats = page.locator('[data-slot="context-menu-sub-content"]');
    await expect(formats.getByRole('menuitem', { name: /^Default\b/ })).toBeVisible();
    await expect(formats.getByRole('menuitem', { name: 'Auto', exact: true })).toBeVisible();
    await expect(formats.getByRole('menuitem', { name: 'ANSI', exact: true })).toBeVisible();
    await expect(formats.getByRole('menuitem', { name: 'Raw', exact: true })).toBeVisible();
    await formats.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
    await expect.poll(() => page.evaluate(async () => {
      const { getApplicationEditorHost } = await import('../src/app/compositionRoot.ts');
      const { canvas, textRendering } = getApplicationEditorHost();
      const cells = [...canvas.getState().contentSurface.reader.materialize().values()];
      return {
        text: cells.map((cell) => cell.char).join(''),
        bold: cells.filter(cell => cell.attrs?.bold).map(cell => cell.char).join(''),
        assignmentColor: cells.find(cell => cell.char === '=')?.color,
        mode: textRendering.getProfile().mode,
      };
    })).toEqual({
      text: '格式覆盖result = 3',
      bold: '格式覆盖',
      assignmentColor: '#179299',
      mode: 'raw',
    });
  });

  test('previews Canvas themes, cancels drafts, and restores saved themes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    const openDisplay = async () => {
      const menu = page.getByRole('button', { name: 'Open menu' });
      const settings = page.getByRole('menuitem', { name: 'Settings' });
      await expect(async () => {
        if (!(await settings.isVisible())) await menu.click({ timeout: 1500 });
        await expect(settings).toBeVisible({ timeout: 1500 });
      }).toPass({ timeout: 8000 });
      await settings.click();
      await page.getByRole('combobox', { name: 'Settings sections' }).click();
      await page.getByRole('option', { name: 'Display', exact: true }).click();
    };
    await openDisplay();
    const readCanvasBackground = () => page.evaluate(async () => {
      const { getApplicationEditorHost } = await import('../src/app/compositionRoot.ts');
      return getApplicationEditorHost().canvasAppearance.getSnapshot().palette.background;
    });
    const originalBackground = await readCanvasBackground();
    const trigger = page.getByRole('button', { name: 'Canvas theme' });
    await trigger.click();
    const choices = page.getByLabel('Canvas theme', { exact: true }).filter({ has: page.locator('option') });
    await expect(choices.locator('option[value="catppuccin-mocha"]')).toHaveCount(1);
    await choices.selectOption('catppuccin-mocha');
    const preview = page.getByLabel('Markdown preview');
    await expect(preview).toContainText('Plain · Bold · Italic · inline code');
    await expect(preview.getByText('Bold', { exact: true })).toHaveCSS('color', 'rgb(243, 139, 168)');
    await expect(preview.getByText('Bold', { exact: true })).toHaveCSS('font-weight', '700');
    await expect(preview.getByText('Italic', { exact: true })).toHaveCSS('font-style', 'italic');
    await expect(preview).toContainText('capture(target, exposure)');
    await expect(preview).toHaveCSS('background-color', 'rgb(30, 30, 46)');
    expect(await readCanvasBackground()).toBe(originalBackground);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(trigger).toHaveText('Automatic');
    await trigger.click();
    await choices.selectOption('catppuccin-latte');
    await expect(preview.getByText('Bold', { exact: true })).toHaveCSS('color', 'rgb(210, 15, 57)');
    await expect(page.getByLabel('Markdown preview')).toHaveCSS('background-color', 'rgb(239, 241, 245)');
    await page.getByLabel('Import .tmTheme').setInputFiles({
      name: 'invalid.tmTheme', mimeType: 'text/xml', buffer: Buffer.from('not a plist'),
    });
    await expect(page.getByRole('alert')).toContainText('Could not import');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(trigger).toHaveText('catppuccin-latte');
    await expect.poll(readCanvasBackground).toBe('#eff1f5');
    await page.reload();
    await openDisplay();
    await expect(trigger).toHaveText('catppuccin-latte');
    await expect.poll(readCanvasBackground).toBe('#eff1f5');
    await trigger.click();
    await page.getByLabel('Import .tmTheme').setInputFiles({
      name: 'fixture.tmTheme',
      mimeType: 'text/xml',
      buffer: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>name</key><string>Fixture</string>
<key>settings</key><array><dict><key>settings</key><dict>
<key>foreground</key><string>#123456</string>
</dict></dict></array></dict></plist>`),
    });
    await expect(page.getByLabel('Markdown preview').locator('span[style*="rgb(18, 52, 86)"]').first()).toBeVisible();
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.reload();
    await openDisplay();
    await expect(trigger).toHaveText('Fixture');
    await trigger.click();
    await expect(choices).toHaveValue(/^tmtheme:[a-f0-9]{64}$/u);
  });

  test('auto-detects imports and exposes language and shortcuts in Settings', async ({ page }) => {
    const outdatedOptimizedDependencies: string[] = [];
    page.on('response', (response) => {
      if (response.status() === 504) {
        outdatedOptimizedDependencies.push(response.url());
      }
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const trigger = page.getByTestId('app-menu-host').getByRole('button');
    const selector = page.getByRole('button', { name: 'Select canvas' });
    await selector.click();
    await page.getByRole('button', { name: 'Import' }).click();
    await expect(page.locator('input[type="file"]').first()).toHaveAttribute(
      'accept',
      '.chardesk,.slides.md,.ans,.txt'
    );
    await page.keyboard.press('Escape');
    await selector.click();
    await expect(page.getByRole('dialog', { name: 'Select canvas' })).toBeHidden();

    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Open menu' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Settings' }).click();

    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    expect(outdatedOptimizedDependencies).toEqual([]);
    await expect(settings.getByRole('button', { name: 'Close' })).toHaveCount(0);
    await settings.getByRole('combobox', { name: 'Language' }).click();
    const languageOptions = page.getByRole('listbox');
    await expect(languageOptions).toBeVisible();
    await languageOptions.getByRole('option', { name: '中文' }).click();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();

    await page.getByRole('button', { name: '快捷键' }).click();
    await expect(
      page.getByRole('dialog', { name: '设置' }).locator('[data-slot="shortcut-grid"]')
    ).toBeVisible();

    const overlay = page.locator('[data-slot="dialog-overlay"]');
    await overlay.click({ position: { x: 4, y: 4 } });
    await expect(settings).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('keeps shared controls stable and opens selector actions toward available space', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const selector = page.getByRole('button', { name: 'Select canvas' });
    const restingBox = await selector.boundingBox();
    expect(restingBox).not.toBeNull();
    await page.mouse.move(
      restingBox!.x + restingBox!.width / 2,
      restingBox!.y + restingBox!.height / 2
    );
    await page.mouse.down();
    await expect(selector).toHaveCSS('transform', 'none');
    const pressedBox = await selector.boundingBox();
    expect(pressedBox).toEqual(restingBox);
    await page.mouse.up();

    const newTrigger = page.getByRole('button', { name: 'New' });
    await newTrigger.click();
    const newMenu = page.getByRole('menu', { name: 'New' });
    const newTriggerBox = await newTrigger.boundingBox();
    const newMenuBox = await newMenu.boundingBox();
    expect(newTriggerBox).not.toBeNull();
    expect(newMenuBox).not.toBeNull();
    expect(newMenuBox!.x).toBeGreaterThanOrEqual(newTriggerBox!.x + newTriggerBox!.width - 1);

    await page.keyboard.press('Escape');
    await selector.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['document'], 'document.chardesk'));
      element.dispatchEvent(new DragEvent('dragenter', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }));
    });
    await expect(page.getByRole('dialog', { name: 'Select canvas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import' })).toBeVisible();

    await page.setViewportSize({ width: 320, height: 720 });
    await page.reload();
    await selector.click();
    const fileChooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import' }).click();
    expect(await (await fileChooser).element().getAttribute('accept'))
      .toBe('.chardesk,.slides.md,.ans,.txt');
    await expect(page.getByRole('menu', { name: 'Import' })).toHaveCount(0);
  });

  test('switches Settings sections through the phone Select navigation', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await page.goto('/');

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('menu', { name: 'Open menu' })
      .getByRole('menuitem', { name: 'Settings' })
      .click();

    const settings = page.getByRole('dialog', { name: 'Settings' });
    const sectionSelect = settings.getByRole('combobox', { name: 'Settings sections' });
    await sectionSelect.click();
    const sectionOptions = page.getByRole('listbox');
    await expect(sectionOptions).toBeVisible();
    await sectionOptions.getByRole('option', { name: 'Shortcuts' }).click();
    await expect(settings.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
  });

  test('keeps every Settings table column inside the phone content width', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/');

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('menu', { name: 'Open menu' })
      .getByRole('menuitem', { name: 'Settings' })
      .click();

    const settings = page.getByRole('dialog', { name: 'Settings' });
    const content = settings.locator('[data-slot="settings-content"]');
    const sectionScroll = () => settings.locator('[data-slot="settings-section-scroll"]');
    const expectWidthContained = async (target: ReturnType<typeof sectionScroll>) => {
      const metrics = await target.evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollLeft: element.scrollLeft,
        scrollWidth: element.scrollWidth,
      }));
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
      expect(metrics.scrollLeft).toBe(0);
    };

    await expectWidthContained(sectionScroll());

    const sectionSelect = settings.getByRole('combobox', { name: 'Settings sections' });
    await sectionSelect.click();
    await page.getByRole('listbox').getByRole('option', { name: 'Display' }).click();
    await expect(settings.getByRole('columnheader', { name: 'Setting' })).toBeVisible();
    await expect(settings.getByRole('columnheader', { name: 'Value' })).toBeVisible();
    await expect(settings.getByRole('columnheader', { name: 'Color' })).toBeVisible();
    await expectWidthContained(sectionScroll());
    await expectWidthContained(settings.locator('[data-slot="display-settings-grid"]'));

    await sectionSelect.click();
    await page.getByRole('listbox').getByRole('option', { name: 'Shortcuts' }).click();
    await expect(settings.getByRole('columnheader', { name: 'Command' })).toBeVisible();
    await expect(settings.getByRole('columnheader', { name: 'Scope' })).toBeVisible();
    await expect(settings.getByRole('columnheader', { name: 'Shortcut' })).toBeVisible();
    await expectWidthContained(sectionScroll());
    await expectWidthContained(settings.locator('[data-slot="shortcut-grid"]'));

    await settings.getByRole('searchbox', { name: 'Search settings' }).fill('Undo');
    await settings
      .getByRole('navigation', { name: 'Settings search results' })
      .getByRole('button', { name: 'Undo' })
      .click();
    await expect(content).toBeVisible();
    await expectWidthContained(sectionScroll());
  });

  test('switches directly from the compact selector to side navigation at md', async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 720 });
    await page.goto('/');

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('menu', { name: 'Open menu' })
      .getByRole('menuitem', { name: 'Settings' })
      .click();

    const settings = page.getByRole('dialog', { name: 'Settings' });
    const compactNavigation = settings.locator('[data-slot="settings-navigation-mobile"]');
    const sideNavigation = settings.locator('[data-slot="settings-navigation-inline"]');
    const content = settings.locator('[data-slot="settings-content"]');

    await expect(compactNavigation).toBeVisible();
    await expect(sideNavigation).toBeHidden();

    await page.setViewportSize({ width: 768, height: 720 });
    await expect(compactNavigation).toBeHidden();
    await expect(sideNavigation).toBeVisible();

    const sideBox = await sideNavigation.boundingBox();
    const contentBox = await content.boundingBox();
    expect(sideBox).not.toBeNull();
    expect(contentBox).not.toBeNull();
    expect(contentBox!.x).toBeGreaterThan(sideBox!.x + sideBox!.width);

    await sideNavigation.getByRole('button', { name: 'Display' }).click();
    await expect(settings.getByRole('heading', { name: 'Display' })).toBeVisible();
    const sectionMetrics = await settings
      .locator('[data-slot="settings-section-scroll"]')
      .evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }));
    expect(sectionMetrics.scrollWidth).toBeLessThanOrEqual(sectionMetrics.clientWidth + 1);

    await page.setViewportSize({ width: 1024, height: 720 });
    await expect(compactNavigation).toBeHidden();
    await expect(sideNavigation).toBeVisible();
  });
});
