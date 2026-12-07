import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  createCanvasStyleResolver,
  importCodexTheme,
  listCodexThemes,
  MAX_CODEX_THEME_BYTES,
  renderMarkdownThemePreview,
  type CodexThemeSelection,
} from '@chardesk/chargraph/profile';
import { splitGraphemes } from '@chardesk/protocol';
import { RGBA, type KeyEvent } from '@opentui/core';
import { nativeMarkdownForeground } from './appearance.ts';
import type { CanvasSurface, TerminalPanel } from './surface.ts';
import { createTerminalMarkdownOptions } from './text.ts';

const automatic: CodexThemeSelection = { kind: 'auto' };
const themeId = (theme: CodexThemeSelection) => (theme.kind === 'auto' ? 'auto' : theme.id);

async function readTheme(path: string) {
  if (!/\.tmTheme$/iu.test(path)) throw new Error('Expected a .tmTheme file.');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_CODEX_THEME_BYTES) throw new Error('Invalid theme file.');
    const buffer = Buffer.alloc(MAX_CODEX_THEME_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_CODEX_THEME_BYTES) throw new Error('Invalid theme size.');
    return await importCodexTheme(buffer.subarray(0, length), basename(path));
  } finally {
    await file.close();
  }
}

export class TerminalMarkdownThemeSettings {
  #panel: TerminalPanel | undefined;
  #choices: CodexThemeSelection[] = [];
  #draft = automatic;
  #request = 0;
  #canApply = false;

  constructor(
    private surface: CanvasSurface,
    private back: () => void
  ) {}

  get active() {
    return this.#panel !== undefined;
  }
  label(theme = this.surface.settings.renderProfile.canvasTheme ?? automatic) {
    if (theme.kind === 'auto') return this.surface.t('Automatic');
    return theme.kind === 'builtin' ? theme.id : theme.name;
  }
  open(panel: TerminalPanel) {
    this.#panel = panel;
    const request = ++this.#request;
    this.#draft = this.surface.settings.renderProfile.canvasTheme ?? automatic;
    this.#choices = [automatic, ...(this.#draft.kind === 'auto' ? [] : [this.#draft])];
    panel.selected = this.#choices.length;
    panel.error = undefined;
    panel.status = this.surface.t('Loading Markdown themes…');
    this.refresh();
    void listCodexThemes().then(
      (names) => {
        if (!this.#current(panel, request)) return;
        this.#choices = [automatic, ...names.map((id) => ({ kind: 'builtin' as const, id }))];
        if (!this.#choices.some((theme) => themeId(theme) === themeId(this.#draft)))
          this.#choices.push(this.#draft);
        this.#showDraft();
      },
      () => {
        if (!this.#current(panel, request)) return;
        this.#showDraft();
      }
    );
  }
  leave() {
    const panel = this.#panel;
    if (!panel) return;
    ++this.#request;
    this.#panel = undefined;
    this.#canApply = false;
    panel.input = undefined;
    panel.preview = undefined;
    panel.onSelectionChange = undefined;
    panel.actions = undefined;
    panel.actionPlacement = undefined;
    panel.status = undefined;
    panel.error = undefined;
  }
  refresh() {
    const panel = this.#panel!;
    const { t } = this.surface;
    const importing = panel.input !== undefined;
    panel.title = t('Theme');
    panel.tabs = [];
    panel.hint = importing
      ? t('Enter import · Esc back')
      : t('↑/↓ theme · ←/→ and PgUp/PgDn scroll · Enter apply · Esc cancel');
    panel.items = importing
      ? []
      : [t('Import .tmTheme…'), ...this.#choices.map((theme) => this.label(theme))];
    panel.itemValues = undefined;
    panel.activeItem = importing
      ? undefined
      : this.#choices.findIndex(
          (theme) =>
            themeId(theme) ===
            themeId(this.surface.settings.renderProfile.canvasTheme ?? automatic)
        ) + 1;
    panel.onPick = () => this.#highlight();
    panel.onSelectionChange = () => {
      if (panel.selected > 0) this.#highlight();
    };
    panel.actions =
      this.#canApply && !importing
        ? [{ id: 'apply', label: t('Apply'), onPick: () => this.#apply() }]
        : undefined;
    panel.actionPlacement = 'dialog-footer';
    this.surface.requestRender();
  }
  refreshAppearance() {
    const panel = this.#panel;
    if (panel && panel.input === undefined && panel.status === undefined && panel.selected > 0) {
      this.#showDraft();
    }
  }
  #current(panel: TerminalPanel, request: number) {
    return this.#panel === panel && this.surface.panel === panel && this.#request === request;
  }
  #showDraft() {
    const panel = this.#panel!;
    const request = ++this.#request;
    const draft = this.#draft;
    panel.selected = this.#choices.findIndex((theme) => themeId(theme) === themeId(draft)) + 1;
    panel.status = undefined;
    panel.error = undefined;
    this.#canApply = false;
    this.refresh();
    const profile = this.surface.settings.renderProfile;
    const appearance = this.surface.appearance.getSnapshot();
    const mode = appearance.mode === 'dark' ? 'dark' : 'light';
    const foreground = appearance.hostContentTheme.foreground;
    void renderMarkdownThemePreview(profile, draft, mode, {
      palette: appearance.palette ?? { foreground },
      buildOptions: (next, canvasColors) =>
        createTerminalMarkdownOptions(
          next,
          appearance,
          foreground,
          true,
          this.surface.sharedMarkdownTheme,
          canvasColors
        ),
    }).then(async (preview) => {
      let resolveForeground: NonNullable<TerminalPanel['preview']>['resolveForeground'];
      if (draft.kind === 'auto' && !appearance.palette && !this.surface.sharedMarkdownTheme) {
        const resolve = await createCanvasStyleResolver({ ...profile, canvasTheme: draft }, {
          themeMode: mode, canvasColors: preview.palette, theme: appearance.hostContentTheme,
          automaticSyntaxForeground: foreground, inheritTerminalColors: true,
        });
        const nativeForeground = RGBA.defaultForeground();
        resolveForeground = (reference) => resolve(reference, 'foreground') === null
          ? nativeMarkdownForeground(reference, nativeForeground) : undefined;
      }
      if (!this.#current(panel, request)) return;
      panel.preview = { ...preview, background: preview.palette.background, resolveForeground, offset: 0, left: 0 };
      this.#canApply = true;
      this.refresh();
    }).catch(() => {
      if (!this.#current(panel, request)) return;
      panel.preview = undefined;
      panel.error = this.surface.t('Could not preview Markdown theme');
      this.refresh();
    });
  }
  #highlight() {
    const panel = this.#panel!;
    if (panel.selected === 0) {
      ++this.#request;
      panel.preview = undefined;
      panel.input = '';
      panel.status = this.surface.t('Path to a .tmTheme file');
      panel.error = undefined;
      this.refresh();
      return;
    }
    this.#draft = this.#choices[panel.selected - 1]!;
    this.#showDraft();
  }
  #apply() {
    if (!this.#canApply) return;
    const canvasTheme = this.#draft;
    this.back();
    this.surface.settings.setRenderProfile({ canvasTheme });
  }
  async #import() {
    const panel = this.#panel!;
    const request = ++this.#request;
    const input = panel.input!.trim();
    const path = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input;
    try {
      const theme = await readTheme(path);
      if (!this.#current(panel, request)) return;
      const index = this.#choices.findIndex((choice) => themeId(choice) === theme.id);
      if (index < 0) this.#choices.push(theme);
      else this.#choices[index] = theme;
      panel.input = undefined;
      this.#draft = theme;
      this.#showDraft();
    } catch {
      if (!this.#current(panel, request)) return;
      panel.error = this.surface.t('Could not import .tmTheme file');
      this.refresh();
    }
  }
  paste(text: string) {
    const panel = this.#panel;
    if (!panel || panel.input === undefined) return;
    ++this.#request;
    panel.input = (panel.input + text.replace(/[\p{Cc}\u2028\u2029]/gu, '')).slice(0, 4096);
    panel.error = undefined;
    this.surface.requestRender();
  }
  key(key: KeyEvent) {
    const panel = this.#panel!;
    const enter = key.name === 'return' || key.name === 'enter';
    if (
      key.eventType === 'release' ||
      (key.eventType === 'repeat' && (enter || key.name === 'escape'))
    )
      return;
    if (key.name === 'escape') {
      if (panel.input === undefined) this.back();
      else {
        panel.input = undefined;
        this.#showDraft();
      }
    } else if (panel.input !== undefined) {
      if (enter) void this.#import();
      else if (key.name === 'backspace') {
        ++this.#request;
        panel.input = splitGraphemes(panel.input).slice(0, -1).join('');
        panel.error = undefined;
        this.surface.requestRender();
      } else if (
        !key.ctrl &&
        !key.meta &&
        !key.super &&
        key.sequence &&
        !/\p{Cc}/u.test(key.sequence)
      ) {
        this.paste(key.sequence);
      }
    } else if (enter) {
      if (panel.selected === 0) this.#highlight();
      else this.#apply();
    } else if (key.name === 'up' || key.name === 'down') {
      panel.selected =
        (panel.selected + (key.name === 'up' ? -1 : 1) + panel.items.length) % panel.items.length;
      if (panel.selected > 0) this.#highlight();
      else this.surface.requestRender();
    } else if (panel.preview && (key.name === 'pageup' || key.name === 'pagedown')) {
      const size = this.surface.panelLayout.previewRows;
      panel.preview.offset = Math.max(
        0,
        Math.min(
          panel.preview.height - size,
          panel.preview.offset + (key.name === 'pageup' ? -size : size)
        )
      );
      this.surface.requestRender();
    } else if (panel.preview && (key.name === 'left' || key.name === 'right')) {
      const max = Math.max(0, panel.preview.width - (this.surface.panelLayout.width - 4));
      panel.preview.left = Math.max(
        0,
        Math.min(max, panel.preview.left + (key.name === 'left' ? -8 : 8))
      );
      this.surface.requestRender();
    }
  }
}
