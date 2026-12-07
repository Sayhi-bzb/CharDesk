import type { UiRuntimeTheme } from "@chardesk/ui";
import { createCanvasStyleResolver, getCanvasColorOverrides, resolveCanvasTheme, type CanvasStyleResolver, type CharDeskTextRenderProfile } from "@chardesk/chargraph/profile";
import {
  DEFAULT_ARTIFACT_CANVAS_PALETTE,
  type CanvasArtifactPalette,
} from "./artifact-style";
import { areJsonValuesEqual } from "@/shared/utils/equality";

export type ResolvedCanvasTheme = "light" | "dark";
export type CanvasVisualTheme = UiRuntimeTheme;
export type CanvasInteractionPalette = UiRuntimeTheme["canvas"];

export type CanvasAppearanceSnapshot = Readonly<{
  resolvedTheme: ResolvedCanvasTheme;
  visualTheme: CanvasVisualTheme | null;
  palette: CanvasArtifactPalette;
  hostPalette: CanvasArtifactPalette;
  revision: number;
}>;

const freezeVisualTheme = (theme: CanvasVisualTheme): CanvasVisualTheme =>
  Object.freeze({
    host: Object.freeze({ ...theme.host }),
    motion: Object.freeze({ ...theme.motion }),
    surface: Object.freeze({ ...theme.surface }),
    canvas: Object.freeze({
      ...theme.canvas,
      artifact: Object.freeze({ ...theme.canvas.artifact }),
    }),
  });

const toArtifactPalette = (
  theme: CanvasVisualTheme
): CanvasArtifactPalette => Object.freeze({
  color: theme.canvas.artifact.foreground,
  background: theme.canvas.artifact.background,
  grid: theme.canvas.artifact.grid,
});

export function createCanvasAppearanceRuntime() {
  let snapshot: CanvasAppearanceSnapshot = {
    resolvedTheme: "light",
    visualTheme: null,
    palette: DEFAULT_ARTIFACT_CANVAS_PALETTE,
    hostPalette: DEFAULT_ARTIFACT_CANVAS_PALETTE,
    revision: 0,
  };
  let disposed = false;
  let revision = 0;
  let mode: ResolvedCanvasTheme = "light";
  let hostTheme: CanvasVisualTheme | null = null;
  let profile: CharDeskTextRenderProfile | undefined;
  const listeners = new Set<() => void>();

  const getHostPalette = () => hostTheme ? toArtifactPalette(hostTheme) : DEFAULT_ARTIFACT_CANVAS_PALETTE;
  const publish = (colors?: Awaited<ReturnType<typeof resolveCanvasTheme>>, resolveColor?: CanvasStyleResolver) => {
    const hostPalette = getHostPalette();
    const palette = colors || resolveColor ? {
      color: colors?.foreground ?? hostPalette.color,
      background: colors?.background ?? hostPalette.background,
      grid: colors?.grid ?? hostPalette.grid,
      ...(resolveColor ? { resolveColor } : {}),
    } : hostPalette;
    const visualTheme = hostTheme && colors ? freezeVisualTheme({
      ...hostTheme,
      canvas: {
        ...hostTheme.canvas,
        artifact: { foreground: palette.color, background: palette.background, grid: palette.grid },
        selectionSurface: colors.selection ?? hostTheme.canvas.selectionSurface,
        rangeSurface: colors.selection ?? hostTheme.canvas.rangeSurface,
        selectionBorder: colors.indicator ?? hostTheme.canvas.selectionBorder,
        rangeBorder: colors.indicator ?? hostTheme.canvas.rangeBorder,
        textCursorSurface: colors.indicator ?? hostTheme.canvas.textCursorSurface,
        textCursorForeground: colors.indicator ? palette.background : hostTheme.canvas.textCursorForeground,
        minimapSurface: palette.background,
        minimapContent: palette.color,
        minimapViewportSurface: colors.selection ?? hostTheme.canvas.minimapViewportSurface,
        minimapViewportBorder: colors.indicator ?? hostTheme.canvas.minimapViewportBorder,
      },
    }) : hostTheme;
    snapshot = { resolvedTheme: mode, visualTheme, hostPalette, palette, revision: snapshot.revision + 1 };
    listeners.forEach((listener) => listener());
  };
  const update = () => {
    const request = ++revision;
    const currentProfile = profile;
    if (!currentProfile) {
      publish();
      return;
    }
    const palette = getHostPalette();
    const hostColors = { ...palette, foreground: palette.color };
    const themeMode = mode;
    const overrides = getCanvasColorOverrides(currentProfile, themeMode);
    const selection = currentProfile.canvasTheme;
    if (!snapshot.palette.resolveColor && (!selection || selection.kind === "auto") && Object.keys(overrides).length === 0)
      publish();
    void resolveCanvasTheme(selection, hostColors, overrides).then(async (colors) => {
      const resolveColor = await createCanvasStyleResolver(currentProfile, {
        themeMode, canvasColors: colors,
      }).catch(() => undefined);
      if (!disposed && revision === request) publish(colors, resolveColor);
    }, () => { if (!disposed && revision === request) publish(); });
  };

  return {
    getSnapshot: () => snapshot,
    getTextAppearance: () => {
      const { color, background, grid } = getHostPalette();
      return { themeMode: mode, hostColors: { foreground: color, background, grid } };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    sync: (resolvedTheme: ResolvedCanvasTheme, visualTheme: CanvasVisualTheme) => {
      if (disposed || (mode === resolvedTheme && areJsonValuesEqual(hostTheme, visualTheme))) return;
      mode = resolvedTheme;
      hostTheme = freezeVisualTheme(visualTheme);
      update();
    },
    setThemeProfile: (next: CharDeskTextRenderProfile) => {
      if (disposed || areJsonValuesEqual(profile, next)) return;
      profile = next;
      update();
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
}

export type CanvasAppearanceRuntime = ReturnType<
  typeof createCanvasAppearanceRuntime
>;
