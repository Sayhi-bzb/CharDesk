import {
  CHARDESK_MARKDOWN_FEATURES,
  type CharDeskMarkdownFeatureStates,
} from './markdown-modules.js';
import { createCharDeskMarkdownRenderOptions } from './markdown-theme.js';
import { createCharDeskCodeScopeOverrides } from './markdown-code-theme.js';
import {
  CHARDESK_RENDER_THEME_TOKENS,
  CHARDESK_RENDER_THEMES,
  type CharDeskRenderColorDefault,
  type CharDeskRenderTheme,
  type CharDeskRenderThemeMode,
} from './render-theme.js';
import type { CharGraphTextMode } from './text.js';
import type { CharDeskTextStyle } from '@chardesk/protocol';
import { contentColorContrast, deriveContentNeutral, normalizeContentRgb } from '@chardesk/rendering/theme';
import { MARKDOWN_ROLE_PREFIX } from './fragments.js';
import { createCodexStyleResolver, inspectCodexTheme, MAX_CODEX_THEME_BYTES, type CodexThemeSelection } from './codex-layout.js';

export { importCodexTheme, listCodexThemes, MAX_CODEX_THEME_BYTES } from './codex-layout.js';
export type { CodexThemeSelection } from './codex-layout.js';

export type CanvasThemeColors = { foreground?: string; background?: string; grid?: string };

export async function resolveCanvasTheme(
  selection: CodexThemeSelection | undefined,
  host: CanvasThemeColors,
  overrides: Partial<CharDeskRenderTheme>
) {
  const named = selection && selection.kind !== 'auto' ? await inspectCodexTheme(selection) : null;
  if (selection && selection.kind !== 'auto' && !named) throw new Error('Unknown Canvas theme.');
  const background = overrides.background ?? named?.background ?? host.background;
  const hostForeground = host.foreground;
  const namedBackground = background && normalizeContentRgb(background);
  const contrastingDefault = namedBackground && (
    contentColorContrast('#ffffff', namedBackground) > contentColorContrast('#000000', namedBackground)
      ? CHARDESK_RENDER_THEMES.dark.foreground
      : CHARDESK_RENDER_THEMES.light.foreground
  );
  const foreground = overrides.foreground ?? named?.foreground ??
    (named?.background ? contrastingDefault || hostForeground : hostForeground);
  const rgb = foreground && normalizeContentRgb(foreground);
  const derived = rgb && namedBackground && (named || overrides.foreground || overrides.background)
    ? { foreground: rgb, background: namedBackground }
    : undefined;
  return {
    foreground,
    background,
    grid: overrides['grid-subtle'] ?? (derived ? deriveContentNeutral(derived, 0.14, 1.2) : host.grid),
    indicator: derived ? deriveContentNeutral(derived, 0.58, 3) : undefined,
    selection: derived ? deriveContentNeutral(derived, 0.32, 1.6) : undefined,
  };
}

export const MARKDOWN_WRAP_WIDTH_MIN = 60;
export const MARKDOWN_WRAP_WIDTH_MAX = 200;
export type CharDeskTextFeatureConfig = {
  enabled: boolean;
  colors: Record<CharDeskRenderThemeMode, Record<string, string>>;
  colorOverrides?: Record<string, string>;
};
export type CharDeskTextFeatureSettings = Record<string, CharDeskTextFeatureConfig>;
export type CharDeskTextRenderProfile = {
  mode: CharGraphTextMode;
  markdownWrapEnabled: boolean;
  markdownWrapWidth: number;
  markdownAutoAnchorsEnabled: boolean;
  canvasTheme?: CodexThemeSelection;
  colorOverrides?: Partial<CharDeskRenderTheme>;
  renderThemes: Record<CharDeskRenderThemeMode, Partial<CharDeskRenderTheme>>;
  features: CharDeskTextFeatureSettings;
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const color = (value: unknown) =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
const themeMap = <T>(build: (mode: CharDeskRenderThemeMode) => T) => ({
  light: build('light'),
  dark: build('dark'),
});
const readColors = (source: unknown, slots: readonly string[]) => {
  const values = object(source);
  return Object.fromEntries(slots.flatMap(slot => {
    const value = color(values[slot]);
    return value ? [[slot, value]] : [];
  }));
};

export const getCanvasColorOverrides = (
  profile: Pick<CharDeskTextRenderProfile, 'renderThemes' | 'colorOverrides'>,
  mode: CharDeskRenderThemeMode
) => ({ ...profile.renderThemes[mode], ...profile.colorOverrides });

export const getFeatureColorOverrides = (
  config: CharDeskTextFeatureConfig,
  mode: CharDeskRenderThemeMode
) => ({ ...config.colors[mode], ...config.colorOverrides });

export function updateCanvasColorOverride(
  profile: CharDeskTextRenderProfile, token: keyof CharDeskRenderTheme, value?: string
) {
  const colorOverrides = { ...profile.colorOverrides };
  delete colorOverrides[token];
  const renderThemes = themeMap(mode => {
    const remaining = { ...profile.renderThemes[mode] };
    delete remaining[token];
    return remaining;
  });
  return { renderThemes, colorOverrides: value ? { ...colorOverrides, [token]: value } : colorOverrides };
}

export function updateFeatureColorOverride(
  config: CharDeskTextFeatureConfig, slot: string, value?: string
) {
  const colorOverrides = { ...config.colorOverrides };
  delete colorOverrides[slot];
  const colors = themeMap(mode => {
    const remaining = { ...config.colors[mode] };
    delete remaining[slot];
    return remaining;
  });
  return { ...config, colors, colorOverrides: value ? { ...colorOverrides, [slot]: value } : colorOverrides };
}

function readCanvasTheme(value: unknown): CodexThemeSelection {
  const theme = object(value);
  if (theme.kind === 'builtin' && typeof theme.id === 'string' &&
      /^[a-z0-9-]{1,80}$/u.test(theme.id)) return { kind: 'builtin', id: theme.id };
  if (
    theme.kind === 'custom' && typeof theme.id === 'string' &&
    /^tmtheme:[a-f0-9]{64}$/u.test(theme.id) && typeof theme.name === 'string' &&
    theme.name.length > 0 && theme.name.length <= 96 &&
    typeof theme.source === 'string' && theme.source.length <= MAX_CODEX_THEME_BYTES &&
    new TextEncoder().encode(theme.source).length <= MAX_CODEX_THEME_BYTES
  ) return { kind: 'custom', id: theme.id, name: theme.name, source: theme.source };
  return { kind: 'auto' };
}

export function createDefaultTextFeatureSettings(): CharDeskTextFeatureSettings {
  return Object.fromEntries(
    CHARDESK_MARKDOWN_FEATURES.map((feature) => [
      `markdown.${feature.id}`,
      { enabled: feature.defaultEnabled, colors: themeMap(() => ({})) },
    ])
  );
}

export function normalizeCharDeskTextRenderProfile(value: unknown): CharDeskTextRenderProfile {
  const source = object(value),
    themes = object(source.renderThemes),
    features = object(source.features);
  const mode = ['auto', 'raw', 'ansi', 'markdown'].includes(String(source.mode))
    ? (source.mode as CharGraphTextMode)
    : 'auto';
  const renderThemes = themeMap((mode) => {
    const sourceTheme = object(themes[mode] ?? (mode === 'light' ? source.renderTheme : undefined));
    return Object.fromEntries(
      CHARDESK_RENDER_THEME_TOKENS.flatMap((token) => {
        const value =
          color(sourceTheme[token]) ??
          (['muted-foreground', 'border-subtle', 'grid-subtle'].includes(token)
            ? color(sourceTheme.muted)
            : undefined);
        return value ? [[token, value]] : [];
      })
    );
  });
  return {
    mode,
    markdownWrapEnabled: source.markdownWrapEnabled !== false,
    markdownWrapWidth:
      typeof source.markdownWrapWidth === 'number' && Number.isInteger(source.markdownWrapWidth)
        ? Math.max(
            MARKDOWN_WRAP_WIDTH_MIN,
            Math.min(MARKDOWN_WRAP_WIDTH_MAX, source.markdownWrapWidth)
          )
        : 80,
    markdownAutoAnchorsEnabled: source.markdownAutoAnchorsEnabled !== false,
    canvasTheme: readCanvasTheme(source.canvasTheme ?? source.markdownTheme),
    ...(source.colorOverrides ? { colorOverrides: readColors(source.colorOverrides, CHARDESK_RENDER_THEME_TOKENS) } : {}),
    renderThemes,
    features: Object.fromEntries(
      CHARDESK_MARKDOWN_FEATURES.map((feature) => {
        const config = object(features[`markdown.${feature.id}`]),
          colors = object(config.colors);
        return [
          `markdown.${feature.id}`,
          {
            enabled: typeof config.enabled === 'boolean' ? config.enabled : feature.defaultEnabled,
            ...(config.colorOverrides ? { colorOverrides: readColors(config.colorOverrides, Object.keys(feature.colorSlots)) } : {}),
            colors: themeMap((mode) => {
              const values = object(colors[mode]);
              return Object.fromEntries(
                Object.keys(feature.colorSlots).flatMap((slot) =>
                  color(values[slot]) ? [[slot, color(values[slot])!]] : []
                )
              );
            }),
          },
        ];
      })
    ),
  };
}

export const DEFAULT_TEXT_RENDER_PROFILE = normalizeCharDeskTextRenderProfile(undefined);

export function createTextProfileFeatureOptions(
  settings: CharDeskTextFeatureSettings,
  theme: CharDeskRenderTheme,
  forced: boolean,
  mode: CharDeskRenderThemeMode
) {
  const features: CharDeskMarkdownFeatureStates = {};
  for (const feature of CHARDESK_MARKDOWN_FEATURES) {
    const config = settings[`markdown.${feature.id}`];
    if (config) {
      const overrides = getFeatureColorOverrides(config, mode);
      features[feature.id] = {
        enabled: config.enabled,
        colors: Object.fromEntries(
          Object.keys(feature.colorSlots).flatMap((slot) => {
            const value = color(overrides[slot]);
            return value ? [[slot, value]] : [];
          })
        ),
      };
    }
  }
  return createCharDeskMarkdownRenderOptions({ theme, features, forced });
}

const codexColorRoles = {
  strong: ['strong', 'foreground'],
  emphasis: ['emphasis', 'foreground'],
  strikethrough: ['strikethrough', 'foreground'],
  link: ['link', 'foreground'],
  'inline-code': ['inline-code', 'foreground', 'background'],
  'heading-marker': ['heading', 'marker'],
  'blockquote-marker': ['blockquote', 'marker'],
  blockquote: ['blockquote', 'foreground'],
  'list-marker': ['list', 'marker'],
  'task-unchecked': ['task-list', 'unchecked'],
  'task-checked': ['task-list', 'checked'],
  'thematic-break': ['thematic-break', 'foreground'],
  'table-header': ['table', 'header.foreground', 'header.background'],
  'table-separator': ['table', 'separator'],
} as const;

function codexStyleOverrides(
  profile: CharDeskTextRenderProfile,
  mode: CharDeskRenderThemeMode,
  tokens: Partial<CharDeskRenderTheme>,
  automaticAccent?: string,
) {
  const styles: Record<string, CharDeskTextStyle> = {};
  for (const [role, [id, foreground, background]] of Object.entries(codexColorRoles)) {
    const feature = CHARDESK_MARKDOWN_FEATURES.find(item => item.id === id);
    const config = profile.features[`markdown.${id}`];
    const overrides = config ? getFeatureColorOverrides(config, mode) : undefined;
    const slots: Readonly<Record<string, CharDeskRenderColorDefault>> | undefined = feature?.colorSlots;
    const get = (slot: string) => {
      const fallback = slots?.[slot];
      return overrides?.[slot] ??
        (fallback?.kind === 'token' ? tokens[fallback.token] : undefined);
    };
    const color = get(foreground) ?? (role === 'strong' ? automaticAccent : undefined);
    const bgColor = background && get(background);
    if (color || bgColor) styles[role] = { color, bgColor };
  }
  return styles;
}

function namedMarkdownRoleFallbacks(
  profile: CharDeskTextRenderProfile, mode: CharDeskRenderThemeMode, colors?: CanvasThemeColors
) {
  const background = normalizeContentRgb(colors?.background ?? '');
  const fallbackMode = !background ? mode
    : contentColorContrast('#ffffff', background) > contentColorContrast('#000000', background) ? 'dark' : 'light';
  const theme = {
    ...CHARDESK_RENDER_THEMES[fallbackMode],
    ...getCanvasColorOverrides(profile, mode),
    ...(colors?.foreground ? { foreground: colors.foreground } : {}),
  };
  const { styles } = createTextProfileFeatureOptions(profile.features, theme, false, mode);
  return { ...styles, blockquote: { color: styles?.blockquote?.color ?? theme["muted-foreground"] } };
}

export function createTextProfileMarkdownOptions(
  profile: CharDeskTextRenderProfile,
  options: {
    theme?: CharDeskRenderTheme;
    themeMode?: CharDeskRenderThemeMode;
    forced?: boolean;
    codexLayout?: boolean;
    trackCanvasStyles?: boolean;
    canvasColors?: CanvasThemeColors;
    automaticSyntaxForeground?: string;
    inheritTerminalColors?: boolean;
  } = {}
) {
  const mode = options.themeMode ?? 'light';
  const selection = profile.canvasTheme;
  const automatic = !selection || selection.kind === 'auto';
  const overrides = getCanvasColorOverrides(profile, mode);
  const theme = {
    ...(options.theme ?? CHARDESK_RENDER_THEMES[mode]),
    ...(options.canvasColors?.foreground ? { foreground: options.canvasColors.foreground } : {}),
    ...(options.canvasColors?.background ? { background: options.canvasColors.background } : {}),
    ...(options.canvasColors?.grid ? { 'grid-subtle': options.canvasColors.grid } : {}),
    ...overrides,
  };
  const useCodexLayout = options.codexLayout &&
    CHARDESK_MARKDOWN_FEATURES.every(feature => {
      const setting = profile.features[`markdown.${feature.id}`];
      return feature.kind !== 'core' || !setting || setting.enabled === feature.defaultEnabled;
    });
  return {
    ...createTextProfileFeatureOptions(
      profile.features,
      theme,
      options.forced ?? profile.mode === 'markdown',
      mode
    ),
    ...(options.trackCanvasStyles ? { trackCanvasStyles: true } : {}),
    ...(profile.markdownWrapEnabled ? { proseWrapWidth: profile.markdownWrapWidth } : {}),
    ...(useCodexLayout ? {
      codexLayout: {
        trackStyles: options.trackCanvasStyles,
        theme: mode,
        foreground: automatic
          ? options.automaticSyntaxForeground ?? CHARDESK_RENDER_THEMES[mode].foreground
          : options.canvasColors?.foreground ?? CHARDESK_RENDER_THEMES.dark.foreground,
        useProfileColors: automatic && options.automaticSyntaxForeground !== undefined,
        selection,
        foregroundOverride: overrides.foreground,
        styleOverrides: codexStyleOverrides(
          profile, mode, overrides, automatic && !options.inheritTerminalColors ? theme.accent : undefined,
        ),
        namedStyle: automatic ? undefined : async () => {
          const canvasColors = options.canvasColors ??
            await resolveCanvasTheme(selection, CHARDESK_RENDER_THEMES[mode], overrides);
          return {
            foreground: canvasColors.foreground,
            roleFallbacks: namedMarkdownRoleFallbacks(profile, mode, canvasColors),
          };
        },
        syntaxOverrides: createCharDeskCodeScopeOverrides(overrides),
      },
    } : {}),
  };
}

export async function createCanvasStyleResolver(
  profile: CharDeskTextRenderProfile,
  options: {
    themeMode: CharDeskRenderThemeMode;
    canvasColors: CanvasThemeColors;
    theme?: CharDeskRenderTheme;
    automaticSyntaxForeground?: string;
    inheritTerminalColors?: boolean;
  }
) {
  const { codexSyntaxTheme } = await import('./markdown.js');
  const { canvasTheme: selection } = profile;
  const { themeMode: theme, canvasColors } = options;
  const overrides = getCanvasColorOverrides(profile, theme);
  const markdown = createTextProfileMarkdownOptions(profile, options);
  const automatic = !selection || selection.kind === 'auto';
  const useProfileColors = automatic && options.automaticSyntaxForeground !== undefined;
  const accent = (options.theme ?? CHARDESK_RENDER_THEMES[theme]).accent;
  const styleOverrides = codexStyleOverrides(
    profile, theme, overrides, automatic && !options.inheritTerminalColors ? accent : undefined,
  );
  const foreground = canvasColors.foreground ?? CHARDESK_RENDER_THEMES[theme].foreground;
  const roles: Record<string, CharDeskTextStyle> = { ...markdown.styles, ...markdown.extensionStyles };
  const codex = await createCodexStyleResolver({
    theme,
    selection,
    foreground: overrides.foreground,
    styleOverrides,
    namedRoleFallbacks: selection && selection.kind !== "auto"
      ? namedMarkdownRoleFallbacks(profile, theme, canvasColors) : undefined,
    inheritTerminalColors: options.inheritTerminalColors,
    syntaxOverrides: createCharDeskCodeScopeOverrides(overrides),
    syntaxTheme: useProfileColors
      ? codexSyntaxTheme(markdown.codeTheme, options.automaticSyntaxForeground!) : undefined,
  }, foreground, useProfileColors ? styleOverrides.link?.color ?? markdown.styles?.link?.color : undefined);
  const named = !!selection && selection.kind !== 'auto';
  const resolve: Awaited<ReturnType<typeof createCodexStyleResolver>> = (reference, channel) => {
    if (!reference.startsWith(MARKDOWN_ROLE_PREFIX)) return codex(reference, channel);
    const role = reference.slice(MARKDOWN_ROLE_PREFIX.length);
    if (named || options.inheritTerminalColors) {
      const color = codex(`role:${role}`, channel);
      if (color !== undefined) return color;
    }
    const style = Object.hasOwn(roles, role) ? roles[role] : undefined;
    if (!style) return undefined;
    return channel === 'foreground' ? style.color ?? foreground : style.bgColor ?? null;
  };
  return resolve;
}

export type { CanvasStyleResolver } from './codex-layout.js';

const markdownThemeSample = [
  'Plain · **Bold** · *Italic* · `inline code`  ',
  '[Field log](https://example.com/field-log) · ~~Archived~~',
  '',
  '### Night Sky Survey',
  '',
  '> Clear skies after 21:00.',
  '',
  '```python',
  'target = "Vega"',
  'for exposure in range(3):',
  '    capture(target, exposure)',
  '```',
  '',
  '| Target | Window |',
  '| --- | --- |',
  '| Vega | 21:00 |',
  '| Altair | 22:00 |',
].join('\n');

export async function renderMarkdownThemePreview(
  profile: CharDeskTextRenderProfile,
  canvasTheme: CodexThemeSelection,
  themeMode: CharDeskRenderThemeMode,
  host?: {
    buildOptions?: (draft: CharDeskTextRenderProfile, canvasColors: CanvasThemeColors) => ReturnType<typeof createTextProfileMarkdownOptions>;
    palette: CanvasThemeColors;
  }
) {
  const { compileCharDeskText } = await import('./compiler.js');
  const theme = CHARDESK_RENDER_THEMES[themeMode];
  const draft = { ...profile, canvasTheme, markdownWrapEnabled: true, markdownWrapWidth: 80 };
  const palette = await resolveCanvasTheme(canvasTheme, host?.palette ?? theme, getCanvasColorOverrides(profile, themeMode));
  const result = await compileCharDeskText(markdownThemeSample, {
    format: 'markdown',
    defaultStyle: { color: normalizeContentRgb(palette.foreground ?? '') ?? theme.foreground },
    markdown: host?.buildOptions?.(draft, palette) ??
      createTextProfileMarkdownOptions(draft, { canvasColors: palette, codexLayout: true, trackCanvasStyles: true, themeMode, forced: true }),
  });
  if (result.diagnostics.some(item => item.code === 'codex-layout-unavailable')) {
    throw new Error('Codex Markdown preview is unavailable.');
  }
  return { ...result, palette };
}
