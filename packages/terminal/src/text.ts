import {
  createTextProfileMarkdownOptions,
  getCanvasColorOverrides,
  getFeatureColorOverrides,
  normalizeCharDeskTextRenderProfile,
  type CanvasThemeColors,
  type CharDeskTextRenderProfile,
} from '@chardesk/chargraph/profile';
import type { TerminalAppearanceSnapshot } from './appearance.ts';
import { compileCharDeskText } from '@chardesk/chargraph';
import { parseCharDeskDocumentEnvelope } from '@chardesk/document';
import { parseCanvasDocument } from '@chardesk/editor-core/documentText';
import type { ClipboardTextPreparation } from '@chardesk/editor-core/clipboard/commands';

export type PasteMode = 'auto' | 'plain' | 'ansi' | 'markdown';

export function createTerminalMarkdownOptions(
  profile: CharDeskTextRenderProfile,
  appearance: TerminalAppearanceSnapshot | undefined,
  foreground: string,
  forced: boolean,
  sharedTheme: boolean,
  canvasColors: CanvasThemeColors | undefined = appearance?.canvasTheme ?? undefined
) {
  const themeMode = appearance?.mode === 'dark' ? 'dark' : 'light';
  const automatic = !profile.canvasTheme || profile.canvasTheme.kind === 'auto';
  const markdown = createTextProfileMarkdownOptions(profile, {
    theme: automatic ? appearance?.hostContentTheme : appearance?.contentTheme,
    canvasColors,
    automaticSyntaxForeground: appearance && !sharedTheme ? foreground : undefined,
    inheritTerminalColors: automatic && !!appearance && !appearance.palette && !sharedTheme,
    themeMode,
    forced,
    codexLayout: true,
    trackCanvasStyles: true,
  });
  if (appearance && !sharedTheme && !appearance.palette) {
    const overrides = getCanvasColorOverrides(profile, themeMode);
    const explicitBackgrounds = new Set([
      overrides.background,
      overrides.surface,
      ...Object.values(profile.features).flatMap((config) =>
          Object.entries(getFeatureColorOverrides(config, themeMode))
          .filter(([slot]) => /background|fill/.test(slot))
          .map(([, value]) => value)
      ),
    ]);
    for (const styles of [markdown.styles, markdown.extensionStyles])
      for (const style of Object.values(styles ?? {})) {
        if (style && !explicitBackgrounds.has(style.bgColor)) delete style.bgColor;
      }
  }
  return markdown;
}

export function createTextPreparation(
  mode: PasteMode = 'auto',
  captureAppearance?: () => Promise<TerminalAppearanceSnapshot>,
  renderProfile?: CharDeskTextRenderProfile,
  { sharedTheme = false }: { sharedTheme?: boolean } = {}
): (source: string, state: Pick<Parameters<ClipboardTextPreparation>[1], 'foreground'>) => ReturnType<ClipboardTextPreparation> {
  const profile = normalizeCharDeskTextRenderProfile(
    renderProfile ?? { mode: mode === 'plain' ? 'raw' : mode }
  );
  return async (source, state) => {
    const envelope = parseCharDeskDocumentEnvelope(source, { allowCanvasMetadata: true });
    if (envelope?.canvas !== undefined) {
      const { document } = parseCanvasDocument(source);
      const grid = document.pages.find((page) => page.id === document.activePageId)?.grid ?? [];
      const points = grid.map(([key, cell]) => {
        const [x, y] = key.split(',').map(Number);
        return { x: x!, y: y!, ...cell };
      });
      const origin = points.reduce(
        (at, cell) => ({ x: Math.min(at.x, cell.x), y: Math.min(at.y, cell.y) }),
        { x: Infinity, y: Infinity }
      );
      return {
        richCells: points.map((cell) => ({ ...cell, x: cell.x - origin.x, y: cell.y - origin.y })),
        diagnostics: [
          {
            code: 'canvas-content-only',
            message: 'Pasted active-page content. Open the file to retain its pages and anchors.',
          },
        ],
      };
    }
    if (envelope && envelope.mode !== 'freeform')
      throw new Error('Paste a Freeform document; Slides are not supported by this host.');
    const appearance =
      !envelope && (mode === 'auto' || mode === 'markdown')
        ? await captureAppearance?.()
        : undefined;
    const themeMode = appearance?.mode === 'dark' ? 'dark' : 'light';
    const markdown = createTerminalMarkdownOptions(profile, appearance, state.foreground,
      mode === 'markdown', sharedTheme);
    const automaticTheme = !profile.canvasTheme || profile.canvasTheme.kind === 'auto';
    const result = await compileCharDeskText(envelope?.body ?? source, {
      format: envelope ? 'chardesk' : mode,
      defaultStyle: { color: state.foreground },
      pipelineDefaultStyles: {
        markdown: {
          color: appearance?.canvasTheme?.foreground ?? getCanvasColorOverrides(profile, themeMode).foreground ?? state.foreground,
        },
      },
      markdown,
    });
    const blackForeground = result.renderer === 'plain' || result.renderer === 'raw'
      ? 'theme' : !automaticTheme && result.renderer === 'markdown' ? 'fixed' : undefined;
    return {
      richRows: result.rows.map((row) => ({
        y: row.y,
    ...(row.markdownBlock ? { markdownBlock: row.markdownBlock } : {}),
        spans: row.spans.map((span) => {
          const color = span.color ?? state.foreground;
          return { ...span, color, ...(color === '#000000' && blackForeground
            ? { foregroundMode: blackForeground } : {}) };
        }),
      })),
      diagnostics:
        appearance && !sharedTheme && automaticTheme && !appearance.palette && result.renderer === 'markdown'
          ? [
              ...result.diagnostics,
              {
                code: 'terminal-colors-unavailable',
                message: 'Terminal palette unavailable; Markdown uses terminal colors.',
              },
            ]
          : result.diagnostics,
      headings: result.headings,
    };
  };
}
