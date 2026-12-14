import { RGBA } from '@opentui/core';
import type { TerminalColors } from '@opentui/core';
import { artifactForegroundReference, projectArtifactColors, type ArtifactCellStyle, type ArtifactColorPalette } from '@chardesk/cell-plane/artifact-style';
import { COLOR_PRIMARY_TEXT } from '@chardesk/cell-plane/constants';
import {
  CHARDESK_CONTENT_THEMES,
  CHARDESK_CONTENT_THEME_TOKENS,
  contentColorContrast as contrast,
  deriveContentNeutral,
  type CharDeskContentTheme,
} from '@chardesk/rendering/theme';
import { materializeCanvasTemplate, type CanvasTemplateId } from '@chardesk/canvas-templates';
import type { TerminalSettingsStore } from './settings.ts';
import { createCanvasStyleResolver, getCanvasColorOverrides, resolveCanvasTheme, type CanvasStyleResolver } from '@chardesk/chargraph/profile';

export type TerminalPaletteSnapshot = Readonly<{
  foreground: string;
  background: string;
  slots: readonly (string | null)[];
}>;
export type TerminalAppearanceSnapshot = Readonly<{
  revision: number;
  mode: 'light' | 'dark' | 'unknown';
  themeMode: 'light' | 'dark';
  status: 'unavailable' | 'refreshing' | 'ready';
  error: string;
  palette: TerminalPaletteSnapshot | null;
  hostContentTheme: CharDeskContentTheme;
  contentTheme: CharDeskContentTheme;
  canvasTheme: Awaited<ReturnType<typeof resolveCanvasTheme>> | null;
  artifactPalette: ArtifactColorPalette | null;
  resolveColor?: CanvasStyleResolver;
  inheritsMarkdownColors: boolean;
  cursor: Readonly<{ style: 'block' | 'line'; blinking: boolean }>;
  colors: Readonly<{
    foreground: RGBA;
    background: RGBA;
    chrome: RGBA;
    muted: RGBA;
    accent: RGBA;
    warning: RGBA;
    danger: RGBA;
    minimapViewport: RGBA;
    selection: RGBA;
    selectionForeground: RGBA;
  }>;
}>;
const nativeMarkdownAccent = RGBA.fromIndex(4);
export function terminalCellColors(cell: ArtifactCellStyle, appearance: TerminalAppearanceSnapshot) {
  const colors = projectArtifactColors(cell, appearance.resolveColor);
  const { foreground, background } = appearance.colors;
  return {
    fg: colors.color ? RGBA.fromHex(colors.color) : appearance.inheritsMarkdownColors
      ? nativeMarkdownForeground(artifactForegroundReference(cell), foreground) : foreground,
    bg: colors.bgColor ? RGBA.fromHex(colors.bgColor) : background,
  };
}

export function nativeMarkdownForeground(reference: string | undefined, foreground: RGBA) {
  return reference === 'role:strong' || reference === 'role:graph-strong'
    ? nativeMarkdownAccent : foreground;
}

type ResolvedCanvasColors = Awaited<ReturnType<typeof resolveCanvasTheme>>;
type ColorOverrides = ReturnType<typeof getCanvasColorOverrides>;
type AppearanceSource = {
  read: () => Promise<TerminalColors>;
  mode: () => 'light' | 'dark' | null;
};
const hex = (value: string | null | undefined) =>
  value && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : null;
function readPalette(colors: TerminalColors): TerminalPaletteSnapshot | null {
  const foreground = hex(colors.defaultForeground),
    background = hex(colors.defaultBackground);
  if (!foreground || !background) return null;
  return Object.freeze({
    foreground,
    background,
    slots: Object.freeze(colors.palette.slice(0, 16).map(hex)),
  });
}
function contentTheme(palette: TerminalPaletteSnapshot | null): CharDeskContentTheme {
  if (!palette)
    return Object.freeze(
      Object.fromEntries(
        CHARDESK_CONTENT_THEME_TOKENS.map((token) => [token, COLOR_PRIMARY_TEXT])
      ) as CharDeskContentTheme
    );
  const { foreground, background, slots } = palette;
  const slot = (index: number) => slots[index] ?? foreground;
  const muted = contrast(slot(8), background) >= 3 ? slot(8) : foreground;
  const accent = slot(4);
  return Object.freeze({
    foreground,
    background,
    accent,
    'accent-foreground':
      contrast(foreground, accent) >= contrast(background, accent) ? foreground : background,
    link: slot(6),
    code: slot(5),
    info: slot(6),
    done: slot(5),
    success: slot(2),
    warning: slot(3),
    danger: slot(1),
    'muted-foreground': muted,
    'border-subtle': muted,
    'grid-subtle': muted,
    surface: background,
    'surface-foreground': foreground,
  });
}

function modeForBackground(background: string) {
  return contrast('#ffffff', background) > contrast('#000000', background) ? 'dark' : 'light';
}

function resolveThemedContent(
  theme: ResolvedCanvasColors,
  hostMode: 'light' | 'dark',
  overrides: ColorOverrides,
  resolve: CanvasStyleResolver | undefined
): CharDeskContentTheme {
  const mode = theme.background ? modeForBackground(theme.background) : hostMode;
  const defaults = CHARDESK_CONTENT_THEMES[mode];
  const foreground = theme.foreground ?? defaults.foreground;
  const background = theme.background ?? defaults.background;
  const surface = overrides.surface ?? background;
  const muted = deriveContentNeutral({ foreground, background: surface }, 0.53, 3);
  const read = (scope: string, fallback: string) => {
    const color = hex(resolve?.(`scope:${scope}`, 'foreground'));
    if (color && color !== foreground && contrast(color, surface) >= 3) return color;
    return contrast(fallback, surface) >= 3 ? fallback : foreground;
  };
  const accent = overrides.accent ?? read('keyword', defaults.accent);
  const link = read('markup.underline.link', accent);
  const code = read('string', defaults.code);
  const onAccent = contrast('#ffffff', accent) >= contrast('#000000', accent) ? '#ffffff' : '#000000';
  return Object.freeze({
    foreground, background, surface,
    accent,
    'accent-foreground': onAccent,
    link,
    code,
    info: accent,
    done: code,
    success: read('markup.inserted', defaults.success),
    warning: read('constant.numeric', defaults.warning),
    danger: read('invalid', defaults.danger),
    'muted-foreground': muted,
    'border-subtle': muted,
    'grid-subtle': theme.grid ?? defaults['grid-subtle'],
    'surface-foreground': foreground,
    ...overrides,
  });
}

export class TerminalAppearanceRuntime {
  #snapshot!: TerminalAppearanceSnapshot;
  #signature = '';
  #listeners = new Set<() => void>();
  #source: AppearanceSource | null = null;
  #pending: Promise<void> | null = null;
  #generation = 0;
  #disposed = false;
  #themeRequest: Promise<void> | null = null;
  #themeKey = '';
  #resolvedThemeKey = '';
  #resolveColor?: CanvasStyleResolver;
  #theme: ResolvedCanvasColors | null = null;
  #themedContent: CharDeskContentTheme | null = null;
  #detachSettings: () => void;
  constructor(private settings: TerminalSettingsStore, private sharedTheme = false) {
    this.#publish(null, 'unknown', 'unavailable', 'Terminal colors have not been queried.');
    this.#detachSettings = settings.subscribe(() => {
      const current = this.#snapshot;
      this.#publish(current.palette, current.mode, current.status, current.error);
    });
  }
  getSnapshot = () => this.#snapshot;
  getWelcomeAppearance = () => {
    const { revision, artifactPalette } = this.#snapshot;
    return { revision, palette: artifactPalette
      ? { foreground: artifactPalette.color, background: artifactPalette.background } : null };
  };
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  connect(source: AppearanceSource) {
    ++this.#generation;
    this.#pending = null;
    this.#source = source;
    return () => {
      if (this.#source !== source) return;
      ++this.#generation;
      this.#source = null;
      this.#pending = null;
    };
  }
  #publish(
    palette: TerminalPaletteSnapshot | null,
    mode: TerminalAppearanceSnapshot['mode'],
    status: TerminalAppearanceSnapshot['status'],
    error = ''
  ) {
    if (this.#disposed) return;
    const hostContent = contentTheme(palette);
    const profile = this.settings.renderProfile;
    const { canvasTheme } = profile;
    const themeMode = mode === 'dark' ? 'dark' : 'light';
    const overrides = getCanvasColorOverrides(profile, themeMode);
    const selection = canvasTheme?.kind === 'auto' ? undefined : canvasTheme;
    const hasCanvasTheme = selection !== undefined || Object.keys(overrides).length > 0;
    const themeKey = JSON.stringify([selection, overrides, palette, themeMode, profile.features]);
    if (themeKey !== this.#themeKey) {
      this.#themeKey = themeKey;
      const request = resolveCanvasTheme(selection, palette ?? {}, overrides);
      const pending = request.then(async (colors) => {
        const resolveColor = await createCanvasStyleResolver(profile, {
          themeMode,
          canvasColors: colors,
          theme: hostContent,
          automaticSyntaxForeground: this.sharedTheme ? undefined : palette?.foreground ?? COLOR_PRIMARY_TEXT,
          inheritTerminalColors: !this.sharedTheme && !selection && !palette,
        }).catch(() => undefined);
        if (this.#disposed || this.#themeRequest !== pending) return;
        const themedContent = hasCanvasTheme
          ? resolveThemedContent(colors, themeMode, overrides, resolveColor)
          : null;
        this.#theme = hasCanvasTheme ? colors : null;
        this.#themedContent = themedContent;
        this.#resolveColor = resolveColor;
      }).catch(() => {
        if (this.#themeRequest === pending) {
          this.#theme = null;
          this.#themedContent = null;
          this.#resolveColor = undefined;
        }
      }).finally(() => {
        if (this.#disposed || this.#themeRequest !== pending) return;
        this.#resolvedThemeKey = themeKey;
        this.#themeRequest = null;
        const current = this.#snapshot;
        this.#publish(current.palette, current.mode, current.status, current.error);
      });
      this.#themeRequest = pending;
    }
    const { cursorStyle, cursorBlink, selectionColor } = this.settings.values;
    const signature = JSON.stringify([
      palette,
      mode,
      status,
      error,
      cursorStyle,
      cursorBlink,
      selectionColor,
      this.#theme,
      this.#themeKey,
      this.#resolvedThemeKey,
    ]);
    if (signature === this.#signature) return;
    this.#signature = signature;
    const themed = this.#themedContent;
    const content = themed ?? hostContent;
    const foreground = this.#theme?.foreground ? RGBA.fromHex(this.#theme.foreground) : RGBA.defaultForeground(palette?.foreground);
    const background = this.#theme?.background ? RGBA.fromHex(this.#theme.background) : RGBA.defaultBackground(palette?.background);
    const indexed = (index: number) => RGBA.fromIndex(index, palette?.slots[index] ?? undefined);
    const readable = (index: number) =>
      !palette || (palette.slots[index] && contrast(palette.slots[index]!, palette.background) >= 3)
        ? indexed(index)
        : foreground;
    let selectionIndex = selectionColor === 'auto' ? 8 : selectionColor;
    if (selectionColor === 'auto' && palette) {
      const score = (index: number) => {
        const color = palette.slots[index];
        return color
          ? Math.min(contrast(color, palette.foreground), contrast(color, palette.background))
          : 0;
      };
      selectionIndex = [8, 4, 6].reduce(
        (best, index) => (score(index) > score(best) ? index : best),
        8
      ) as 8 | 4 | 6;
    }
    const selected = palette?.slots[selectionIndex];
    const mostVisibleSlot = (against: string, initial: number) =>
      palette!.slots.reduce(
        (best, color, index) =>
          color && contrast(color, against) > contrast(palette!.slots[best] ?? against, against)
            ? index
            : best,
        initial
      );
    let selectionForeground = foreground;
    if (palette && selected) {
      const index = mostVisibleSlot(selected, 0),
        color = palette.slots[index];
      if (color && contrast(color, selected) > contrast(palette.foreground, selected))
        selectionForeground = indexed(index);
    }
    const themedSelection = themed && (selectionColor === 'auto' ? this.#theme?.selection
      : selectionColor === 8 ? themed['muted-foreground']
      : selectionColor === 4 ? themed.accent
      : themed.link);
    if (themedSelection) {
      const ink = [themed.foreground, themed.background, '#ffffff', '#000000'].reduce(
        (best, candidate) => contrast(candidate, themedSelection) > contrast(best, themedSelection) ? candidate : best
      );
      selectionForeground = RGBA.fromHex(ink);
    }
    const artifactForeground = this.#theme?.foreground ?? palette?.foreground;
    const artifactBackground = this.#theme?.background ?? palette?.background;
    this.#snapshot = Object.freeze({
      revision: (this.#snapshot?.revision ?? -1) + 1,
      mode,
      themeMode: this.#theme?.background ? modeForBackground(this.#theme.background) : themeMode,
      status,
      error,
      palette,
      hostContentTheme: hostContent,
      contentTheme: content,
      canvasTheme: this.#theme,
      resolveColor: this.#resolveColor,
      inheritsMarkdownColors: !selection && !palette && !this.sharedTheme,
      artifactPalette: artifactForeground && artifactBackground
        ? Object.freeze({ color: artifactForeground, background: artifactBackground, resolveColor: this.#resolveColor }) : null,
      cursor: Object.freeze({ style: cursorStyle, blinking: cursorBlink }),
      colors: Object.freeze({
        foreground,
        background,
        chrome: themed && themed.surface !== themed.background ? RGBA.fromHex(themed.surface) : background,
        muted: themed ? RGBA.fromHex(themed['muted-foreground']) : readable(8),
        accent: themed ? RGBA.fromHex(themed.accent) : readable(6),
        warning: themed || palette ? RGBA.fromHex(content.warning) : readable(3),
        danger: themed ? RGBA.fromHex(themed.danger) : indexed(1),
        minimapViewport: themed && this.#theme?.selection
          ? RGBA.fromHex(this.#theme.selection)
          : palette ? RGBA.fromValues(
              background.r + (foreground.r - background.r) * 0.18,
              background.g + (foreground.g - background.g) * 0.18,
              background.b + (foreground.b - background.b) * 0.18
            )
          : indexed(8),
        selection: themedSelection ? RGBA.fromHex(themedSelection) : indexed(selectionIndex),
        selectionForeground,
      }),
    });
    for (const listener of this.#listeners) listener();
  }
  acceptPalette(colors: TerminalColors, mode: 'light' | 'dark' | null) {
    if (this.#pending || this.#disposed) return;
    ++this.#generation;
    const palette = readPalette(colors);
    this.#publish(
      palette,
      mode ?? this.#snapshot.mode,
      palette ? 'ready' : 'unavailable',
      palette ? '' : 'Terminal foreground/background are unavailable.'
    );
  }
  async refresh() {
    const source = this.#source;
    if (!source || this.#disposed) return this.#snapshot;
    const generation = ++this.#generation;
    this.#publish(this.#snapshot.palette, source.mode() ?? 'unknown', 'refreshing');
    const pending = Promise.resolve()
      .then(source.read)
      .then((colors) => {
        if (this.#disposed || generation !== this.#generation) return;
        const palette = readPalette(colors);
        this.#publish(
          palette,
          source.mode() ?? 'unknown',
          palette ? 'ready' : 'unavailable',
          palette ? '' : 'Terminal foreground/background are unavailable.'
        );
      })
      .catch((error: unknown) => {
        if (!this.#disposed && generation === this.#generation)
          this.#publish(
            null,
            source.mode() ?? 'unknown',
            'unavailable',
            error instanceof Error ? error.message : String(error)
          );
      })
      .finally(() => {
        if (this.#pending === pending) this.#pending = null;
      });
    this.#pending = pending;
    return this.capture();
  }
  async capture(): Promise<TerminalAppearanceSnapshot> {
    while (this.#pending || this.#themeRequest) await (this.#pending ?? this.#themeRequest);
    return this.#snapshot;
  }
  async ensurePalette() {
    if (this.#source && !this.#pending && this.#snapshot.status !== 'ready') return this.refresh();
    return this.capture();
  }
  async capturePngPalette(): Promise<{ revision: number; palette: ArtifactColorPalette }> {
    const { revision, artifactPalette, themeMode, canvasTheme } = await this.ensurePalette();
    if (artifactPalette) return { revision, palette: artifactPalette };
    const theme = CHARDESK_CONTENT_THEMES[themeMode];
    const foreground = canvasTheme?.foreground ?? theme.foreground;
    const background = canvasTheme?.background ?? theme.background;
    const resolveColor = await createCanvasStyleResolver(this.settings.renderProfile, {
      themeMode,
      theme,
      canvasColors: { ...canvasTheme, foreground, background },
      automaticSyntaxForeground: foreground,
    }).catch(() => undefined);
    return { revision, palette: { color: foreground, background, resolveColor } };
  }
  materializeTemplate(id: CanvasTemplateId) {
    const { artifactPalette, contentTheme: theme } = this.#snapshot;
    return materializeCanvasTemplate(id, (color) =>
      typeof color === 'string' ? color : artifactPalette ? theme[color.token] : undefined
    );
  }
  dispose() {
    this.#disposed = true;
    ++this.#generation;
    this.#source = null;
    this.#pending = null;
    this.#themeRequest = null;
    this.#detachSettings();
    this.#listeners.clear();
  }
}
