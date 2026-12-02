import type { MarkdownBlockSeed } from '@chardesk/editor-core/markdownBlocks';
import type { CanvasThemeColors, CharDeskTextRenderProfile, CharDeskTextFeatureConfig, CharDeskTextFeatureSettings } from "@chardesk/chargraph/profile";
import type {
  CharDeskContentColorDefault,
  CharDeskContentTheme,
  CharDeskContentThemeMode,
  CharDeskContentThemeToken,
} from "@chardesk/rendering/theme";
import type { I18nKey } from "@/shared/i18n";
import type { GridCell } from "@/shared/types";
import type { CharGraphHeading, CharGraphTextMode, CharDeskSemanticSpan } from "@chardesk/chargraph";

export type BuiltInTextRendererId = Exclude<CharGraphTextMode, "auto">;
export type TextRendererId = BuiltInTextRendererId;
export type TextRendererMode = CharGraphTextMode;
export type TextRenderThemeTokenId = CharDeskContentThemeToken;
export type TextRenderThemeMode = CharDeskContentThemeMode;
export type TextRenderTheme = CharDeskContentTheme;
export type TextRenderThemeOverrides = Partial<TextRenderTheme>;
export type TextRenderThemeMap<Value> = Record<TextRenderThemeMode, Value>;
export type TextRenderColorDefault = CharDeskContentColorDefault;
export type TextRenderFeatureId = string;
export type TextRenderFeatureColorSlotDefinition = {
  readonly id: string;
  readonly label?: I18nKey;
  readonly default: TextRenderColorDefault;
};
export type TextRenderFeatureColorRowDefinition = {
  readonly id: string;
  readonly label: I18nKey;
  readonly slotIds: readonly string[];
};
export type TextRenderFeatureDefinition = {
  readonly id: TextRenderFeatureId;
  readonly rendererId: TextRendererId;
  readonly settingsGroup: string;
  readonly label: I18nKey;
  readonly control?: "toggle" | "style";
  readonly defaultEnabled: boolean;
  readonly colorSlots: readonly TextRenderFeatureColorSlotDefinition[];
  readonly colorRows?: readonly TextRenderFeatureColorRowDefinition[];
};
export type TextRenderFeatureConfig = CharDeskTextFeatureConfig;
export type TextRenderFeatureSettings = CharDeskTextFeatureSettings;
export type TextRenderProfile = CharDeskTextRenderProfile;

export type TextRenderContext = {
  themeMode: TextRenderThemeMode;
  purpose?: "paste" | "write";
  hostColors?: CanvasThemeColors;
  rendererMode?: TextRendererMode;
  defaultForeground?: string;
  semanticSpans?: readonly CharDeskSemanticSpan[];
};

export type RenderedTextCell = GridCell & { x: number; y: number };
export type RenderedTextSpan = Omit<GridCell, "char"> & {
  x: number;
  width: number;
  text: string;
};
export type RenderedTextRow = { y: number; markdownBlock?: MarkdownBlockSeed; spans: RenderedTextSpan[] };

type TextRenderDiagnostic = {
  code: string;
  message: string;
  offset?: number;
  length?: number;
};

export type TextRenderResult =
  | {
      kind: "plain";
      renderer: TextRendererId;
      pipeline: readonly TextRendererId[];
      text: string;
      diagnostics: TextRenderDiagnostic[];
      headings?: readonly CharGraphHeading[];
    }
  | {
      kind: "styled";
      renderer: TextRendererId;
      pipeline: readonly TextRendererId[];
      cells: RenderedTextCell[];
      diagnostics: TextRenderDiagnostic[];
      headings?: readonly CharGraphHeading[];
    };

export type CompactTextRenderResult =
  | Extract<TextRenderResult, { kind: "plain" }>
  | {
      kind: "spans";
      renderer: TextRendererId;
      pipeline: readonly TextRendererId[];
      rows: RenderedTextRow[];
      width: number;
      height: number;
      diagnostics: TextRenderDiagnostic[];
      headings?: readonly CharGraphHeading[];
    };

export type TextRenderingStorage = Pick<Storage, "getItem" | "setItem">;
