import { Fragment, useEffect, useRef, useState } from 'react';
import {
  importCodexTheme,
  listCodexThemes,
  MAX_CODEX_THEME_BYTES,
  renderMarkdownThemePreview,
  type CodexThemeSelection,
} from '@chardesk/chargraph/profile';
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from '@chardesk/ui';
import type { TextRenderProfile, TextRenderThemeMode } from '@/domains/document/public';
import { useCanvasAppearance } from '@/shared/canvas-appearance/hooks';
import { useUiI18n } from '@/shared/i18n';

const automatic: CodexThemeSelection = { kind: 'auto' };
const themeId = (theme: CodexThemeSelection) => (theme.kind === 'auto' ? 'auto' : theme.id);

export function MarkdownThemePicker({
  profile,
  themeMode,
  onApply,
}: {
  profile: TextRenderProfile;
  themeMode: TextRenderThemeMode;
  onApply: (value: CodexThemeSelection) => void;
}) {
  const { t } = useUiI18n();
  const { hostPalette } = useCanvasAppearance();
  const current = profile.canvasTheme ?? automatic;
  const [draft, setDraft] = useState(current);
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [importError, setImportError] = useState(false);
  const [custom, setCustom] = useState<Extract<CodexThemeSelection, { kind: 'custom' }>>();
  const [rendered, setRendered] = useState<{
    selection: CodexThemeSelection;
    output: Awaited<ReturnType<typeof renderMarkdownThemePreview>>;
  }>();
  const preview = rendered?.selection === draft ? rendered.output : undefined;
  const importRequest = useRef(0);
  const label = (theme: CodexThemeSelection) =>
    theme.kind === 'custom'
      ? theme.name
      : theme.kind === 'builtin'
        ? theme.id
        : t('settings.canvasTheme.auto');

  useEffect(() => {
    if (!open) return;
    let active = true;
    void listCodexThemes().then(
      (values) => {
        if (active) setNames(values);
      },
      () => {
        if (active) setError(true);
      }
    );
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void renderMarkdownThemePreview(profile, draft, themeMode, {
      palette: { foreground: hostPalette.color, background: hostPalette.background, grid: hostPalette.grid },
    }).then(
      (output) => {
        if (active) setRendered({ selection: draft, output });
      },
      () => {
        if (active) setError(true);
      }
    );
    return () => {
      active = false;
    };
  }, [draft, hostPalette, open, profile, themeMode]);

  const choices: CodexThemeSelection[] = [
    automatic,
    ...names.map((id) => ({ kind: 'builtin' as const, id })),
    ...(custom ? [custom] : []),
  ];
  const changeOpen = (next: boolean) => {
    ++importRequest.current;
    setOpen(next);
    if (next) {
      setDraft(current);
      setRendered(undefined);
      setCustom(current.kind === 'custom' ? current : undefined);
      setError(false);
      setImportError(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          tone="neutral"
          subordinate
          size="sm"
          data-settings-control=""
          aria-label={t('settings.canvasTheme')}
        >
          {label(current)}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(40rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto"
      >
        <select
          className="w-full shrink-0 rounded border border-border bg-background px-2 py-1 text-sm"
          size={5}
          aria-label={t('settings.canvasTheme')}
          value={themeId(draft)}
          onChange={(event) => {
            const choice = choices.find((theme) => themeId(theme) === event.target.value);
            if (choice) {
              ++importRequest.current;
              setError(false);
              setDraft(choice);
            }
          }}
        >
          {choices.map((theme) => (
            <option key={themeId(theme)} value={themeId(theme)}>
              {label(theme)}
            </option>
          ))}
        </select>
        {preview && (
          <pre
            aria-label={t('settings.canvasTheme.preview')}
            className="max-h-60 min-h-24 overflow-auto p-2 font-mono text-xs"
            style={{ backgroundColor: preview.palette.background }}
          >
            {Array.from({ length: preview.height }, (_, y) => {
              let x = 0;
              return (
                <Fragment key={y}>
                  {preview.rows
                    .find((row) => row.y === y)
                    ?.spans.map((span) => {
                      const gap = ' '.repeat(Math.max(0, span.x - x));
                      x = span.x + span.width;
                      const decoration = [
                        span.attrs?.underline ? 'underline' : '',
                        span.attrs?.strike ? 'line-through' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <span key={span.x}>
                          {gap}
                          <span
                            style={{
                              color: span.attrs?.inverse
                                ? (span.bgColor ?? preview.palette.background)
                                : span.color,
                              backgroundColor: span.attrs?.inverse ? span.color : span.bgColor,
                              fontWeight: span.attrs?.bold ? 'bold' : undefined,
                              fontStyle: span.attrs?.italic ? 'italic' : undefined,
                              textDecoration: decoration || undefined,
                            }}
                          >
                            {span.text}
                          </span>
                        </span>
                      );
                    })}
                  {'\n'}
                </Fragment>
              );
            })}
          </pre>
        )}
        {error && <span role="alert">{t('settings.canvasTheme.error')}</span>}
        {importError && <span role="alert">{t('settings.canvasTheme.invalid')}</span>}
        <Input
          type="file"
          accept=".tmTheme"
          aria-label={t('settings.canvasTheme.import')}
          className="max-w-full text-sm"
          onChange={async (event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            const request = ++importRequest.current;
            setImportError(false);
            try {
              if (file.size > MAX_CODEX_THEME_BYTES) throw new Error('Invalid theme size');
              const theme = await importCodexTheme(new Uint8Array(await file.arrayBuffer()), file.name);
              if (request !== importRequest.current) return;
              setCustom(theme);
              setError(false);
              setDraft(theme);
            } catch {
              if (request === importRequest.current) setImportError(true);
            }
          }}
        />
        <div className="flex justify-end gap-2">
          <Button tone="neutral" subordinate size="sm" onClick={() => changeOpen(false)}>
            {t('dialog.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={error || !preview}
            onClick={() => {
              onApply(draft);
              changeOpen(false);
            }}
          >
            {t('settings.canvasTheme.apply')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
