import {
  getTextCellWidth,
  type CharDeskTextStyle,
} from "@chardesk/protocol";
import { Marked, type Token, type Tokens } from "marked";
import type {
  BundledTheme,
  SpecialTheme,
  ThemeRegistrationAny,
} from "shiki";
import {
  createCharGraphFragment as fragment,
  createCharGraphTextFragments as textFragments,
  getCharGraphFragmentsText as textOf,
  joinCharGraphLines as joinLines,
  mergeCharGraphStyle as mergeStyle,
  splitCharGraphLines as splitLines,
  styleCharGraphFragments as withStyle,
  trackMarkdownRoles,
} from "./fragments.js";
import type { MarkdownSyntaxExtension } from "./markdown-extension.js";
import {
  defineCharGraphRenderer,
  type CharGraphDiagnostic,
  type CharGraphFragment,
  type CharGraphHeading,
  type CharGraphInlineAlignment,
  type CharGraphRenderResult,
  type CharGraphSourceRange,
  type CharGraphVisualGroup,
} from "./model.js";
import {
  locateCharGraphSourceRange as locateRaw,
  normalizeCharGraphSource,
  restoreCharGraphSourceRanges,
} from "./source-map.js";
import { wrapMarkdownProse } from "./markdown-wrap.js";
import type { CodexSyntaxTheme, CodexThemeSelection } from "./codex-layout.js";
import { highlightCode } from "./code-highlighting.js";

export type MarkdownTextRuleId =
  | "strong"
  | "emphasis"
  | "strikethrough"
  | "link"
  | "heading"
  | "inline-code"
  | "blockquote"
  | "list"
  | "task-list"
  | "thematic-break"
  | "code-block"
  | "table";

export type MarkdownTextStyleRole =
  | "strong"
  | "emphasis"
  | "strikethrough"
  | "link"
  | "heading-marker"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "inline-code"
  | "blockquote-marker"
  | "blockquote"
  | "list-marker"
  | "ordered-list-marker"
  | "task-unchecked"
  | "task-checked"
  | "thematic-break"
  | "table-header"
  | "table-separator";

export type MarkdownTextRules = Record<MarkdownTextRuleId, boolean>;
export type MarkdownTextStyles = Partial<
  Record<MarkdownTextStyleRole, CharDeskTextStyle>
>;

export type MarkdownRenderOptions = {
  forced?: boolean;
  auto?: boolean;
  proseWrapWidth?: number;
  trackCanvasStyles?: boolean;
  rules?: Partial<MarkdownTextRules>;
  extensionRules?: Readonly<Record<string, boolean>>;
  styles?: MarkdownTextStyles;
  extensionStyles?: Readonly<Record<string, CharDeskTextStyle>>;
  codeTheme?: BundledTheme | SpecialTheme | ThemeRegistrationAny;
  codexLayout?: {
    theme: "light" | "dark"; foreground: string; useProfileColors?: boolean; trackStyles?: boolean;
    selection?: CodexThemeSelection;
    foregroundOverride?: string;
    styleOverrides?: Record<string, CharDeskTextStyle>;
    namedStyle?: () => Promise<{
      foreground?: string;
      roleFallbacks?: Readonly<Record<string, CharDeskTextStyle>>;
    }>;
    syntaxOverrides?: CodexSyntaxTheme["scopes"];
  };
};

export type CreateMarkdownRendererOptions = {
  extensions?: readonly MarkdownSyntaxExtension[];
};

const DEFAULT_RULES: MarkdownTextRules = {
  strong: true,
  emphasis: true,
  strikethrough: true,
  link: true,
  heading: true,
  "inline-code": true,
  blockquote: true,
  list: true,
  "task-list": true,
  "thematic-break": true,
  "code-block": true,
  table: true,
};

const RECOGNIZED_TOKEN_TYPES = new Set([
  "strong",
  "em",
  "del",
  "link",
  "image",
  "codespan",
  "br",
  "html",
  "heading",
  "blockquote",
  "list",
  "hr",
  "code",
  "table",
]);

const NON_SYNTAX_TOKEN_TYPES = new Set([
  "paragraph",
  "text",
  "space",
  "escape",
  "def",
  "list_item",
]);

type RenderContext = {
  source: string;
  auto: boolean;
  proseWrapWidth?: number;
  rules: MarkdownTextRules;
  styles: MarkdownTextStyles;
  trackCanvasStyles?: boolean;
  diagnostics: CharGraphDiagnostic[];
  extensionRules: Readonly<Record<string, boolean>>;
  extensionStyles: Readonly<Record<string, CharDeskTextStyle>>;
  codeTheme?: BundledTheme | SpecialTheme | ThemeRegistrationAny;
  extensions: readonly MarkdownSyntaxExtension[];
};

type BlockSpacing = "tight" | "source" | "loose";
type RenderedBlockKind =
  | "content"
  | "literal"
  | "paragraph"
  | "heading"
  | "blockquote"
  | "list"
  | "code"
  | "table"
  | "thematic-break"
  | "extension";

const withProseWidth = (
  context: RenderContext,
  consumedCells: number
): RenderContext => ({
  ...context,
  ...(context.proseWrapWidth
    ? { proseWrapWidth: Math.max(1, context.proseWrapWidth - consumedCells) }
    : {}),
});

type LocatedRender = {
  fragments: CharGraphFragment[];
  cursor: number;
};

type RenderedBlock = {
  lines: CharGraphFragment[][];
  fragments: CharGraphFragment[];
  inlineAlignment: CharGraphInlineAlignment;
  kind: RenderedBlockKind;
};

const renderedBlock = (
  fragments: CharGraphFragment[],
  inlineAlignment: CharGraphInlineAlignment = "start",
  kind: RenderedBlockKind = "content"
): RenderedBlock => ({
  lines: splitLines(fragments),
  fragments,
  inlineAlignment,
  kind,
});

const flattenBlock = (block: RenderedBlock) => block.fragments;

const stripTrailingLineEnding = (raw: string) => raw.replace(/\n$/, "");

const rawFragment = (
  raw: string,
  range: CharGraphSourceRange,
  style: CharDeskTextStyle = {}
) => {
  const text = stripTrailingLineEnding(raw);
  return [fragment(text, style, { from: range.from, to: range.from + text.length })];
};

const unsupported = (
  context: RenderContext,
  token: Token,
  range: CharGraphSourceRange
) => {
  context.diagnostics.push({
    code: "markdown-unsupported-token",
    message: `Markdown token "${token.type}" is not representable as a character graph; its source was preserved.`,
    offset: range.from,
    length: range.to - range.from,
  });
  return rawFragment(token.raw, range);
};

const extensionContext = (context: RenderContext) => ({
  enabled: (rule: string) => context.extensionRules[rule]
    ?? context.rules[rule as MarkdownTextRuleId]
    ?? true,
  style: (role: string) =>
    context.extensionStyles[role]
    ?? context.styles[role as MarkdownTextStyleRole],
  renderBlocks: (tokens: readonly Token[], sourceOrigin: CharGraphSourceRange) =>
    renderBlocks(tokens, sourceOrigin, context, "source"),
});

const renderExtension = async (
  extension: MarkdownSyntaxExtension,
  request: Parameters<MarkdownSyntaxExtension["render"]>[0],
  context: RenderContext
) => {
  const rendered = await extension.render(request, extensionContext(context));
  if (!rendered) return null;
  context.diagnostics.push(...rendered.diagnostics);
  return rendered;
};

const findTokenExtension = (
  context: RenderContext,
  tokenType: string
) => context.extensions.find((extension) =>
  extension.tokenTypes?.includes(tokenType)
);

const findFencedExtension = (
  context: RenderContext,
  language: string
) => context.extensions.find((extension) =>
  extension.fencedLanguages?.includes(language)
);

const renderInline = async (
  tokens: readonly Token[],
  scope: CharGraphSourceRange,
  style: CharDeskTextStyle,
  context: RenderContext,
  startCursor = scope.from
): Promise<LocatedRender> => {
  const output: CharGraphFragment[] = [];
  let cursor = startCursor;
  for (const token of tokens) {
    const range = locateRaw(context.source, token.raw, scope, cursor);
    cursor = Math.max(cursor, range.to);
    const extension = findTokenExtension(context, token.type);
    if (extension) {
      const rendered = await renderExtension(extension, {
        kind: "token",
        token,
        source: token.raw,
        sourceOrigin: range,
      }, context);
      if (rendered) {
        output.push(...withStyle(rendered.fragments, style));
        continue;
      }
    }
    switch (token.type) {
      case "text": {
        if (token.tokens?.length) {
          const rendered = await renderInline(token.tokens, range, style, context, range.from);
          output.push(...rendered.fragments);
        } else {
          output.push(...textFragments(token.text, style, range));
        }
        break;
      }
      case "escape":
        output.push(fragment(token.text, style, range));
        break;
      case "strong": {
        const strong = token as Tokens.Strong;
        const rendered = await renderInline(strong.tokens, range, style, context, range.from);
        output.push(...withStyle(
          rendered.fragments,
          context.rules.strong ? context.styles.strong : undefined
        ));
        break;
      }
      case "em": {
        const emphasis = token as Tokens.Em;
        const rendered = await renderInline(emphasis.tokens, range, style, context, range.from);
        output.push(...withStyle(
          rendered.fragments,
          context.rules.emphasis ? context.styles.emphasis : undefined
        ));
        break;
      }
      case "del": {
        const deletion = token as Tokens.Del;
        const rendered = await renderInline(deletion.tokens, range, style, context, range.from);
        output.push(...withStyle(
          rendered.fragments,
          context.rules.strikethrough ? context.styles.strikethrough : undefined
        ));
        break;
      }
      case "codespan":
        output.push(fragment(
          token.text,
          mergeStyle(style, context.rules["inline-code"]
            ? context.styles["inline-code"]
            : undefined),
          range
        ));
        break;
      case "link": {
        const link = token as Tokens.Link;
        const rendered = await renderInline(link.tokens, range, style, context, range.from);
        output.push(...withStyle(
          rendered.fragments,
          context.rules.link ? context.styles.link : undefined,
          context.rules.link ? link.href : undefined
        ));
        break;
      }
      case "br":
        output.push(fragment("\n", style, range));
        break;
      case "image":
      case "html":
        output.push(...withStyle(unsupported(context, token, range), style));
        break;
      default:
        output.push(...withStyle(unsupported(context, token, range), style));
        break;
    }
  }
  return { fragments: output, cursor };
};

const padCell = (
  fragments: readonly CharGraphFragment[],
  width: number,
  alignment: "left" | "right" | "center" | null,
  origin: CharGraphSourceRange
) => {
  const remaining = Math.max(0, width - getTextCellWidth(textOf(fragments)));
  const left = alignment === "right"
    ? remaining
    : alignment === "center"
      ? Math.floor(remaining / 2)
      : 0;
  return [
    fragment(" ".repeat(left + 1), {}, origin),
    ...fragments,
    fragment(" ".repeat(remaining - left + 1), {}, origin),
  ];
};

const fitTableColumns = (naturalWidths: number[], widthLimit: number | undefined) => {
  if (!widthLimit || !naturalWidths.length) return naturalWidths;
  const spacing = naturalWidths.length * 4 - 2;
  const minimum = naturalWidths.reduce((sum, width) => sum + Math.min(2, width), 0);
  let remaining = Math.max(minimum, Math.floor(widthLimit) - spacing);
  const columns = naturalWidths.map((width, index) => ({ width, index }))
    .sort((left, right) => left.width - right.width);
  const widths = [...naturalWidths];
  columns.forEach(({ width, index }, order) => {
    const share = Math.floor(remaining / (columns.length - order));
    widths[index] = Math.min(width, Math.max(2, share));
    remaining -= widths[index]!;
  });
  return widths;
};

const renderTable = async (
  token: Tokens.Table,
  range: CharGraphSourceRange,
  context: RenderContext
) => {
  if (!context.rules.table) return rawFragment(token.raw, range);
  const rows = [token.header, ...token.rows];
  let cursor = range.from;
  const cellLines: CharGraphFragment[][][][] = [];
  const naturalWidths = Array<number>(token.header.length).fill(1);
  for (const row of rows) {
    const renderedRow: CharGraphFragment[][][] = [];
    for (const cell of row) {
      const rendered = await renderInline(
        cell.tokens,
        range,
        {},
        context,
        cursor
      );
      cursor = rendered.cursor;
      const lines = splitLines(rendered.fragments);
      const column = renderedRow.length;
      naturalWidths[column] = Math.max(
        naturalWidths[column] ?? 1,
        ...lines.map((line) => getTextCellWidth(textOf(line)))
      );
      renderedRow.push(lines);
    }
    cellLines.push(renderedRow);
  }
  const widths = fitTableColumns(naturalWidths, context.proseWrapWidth);
  const lines: CharGraphFragment[][] = [];
  cellLines.forEach((row, rowIndex) => {
    const wrapped = row.map((cell, column) => {
      const width = widths[column]!;
      return naturalWidths[column]! <= width ? cell : cell.flatMap((line) =>
        getTextCellWidth(textOf(line)) > width ? splitLines(wrapMarkdownProse(line, width)) : [line]
      );
    });
    const height = Math.max(1, ...wrapped.map((cell) => cell.length));
    for (let rowLine = 0; rowLine < height; rowLine++) {
      const line: CharGraphFragment[] = [];
      widths.forEach((width, column) => {
        if (column > 0) line.push(fragment("  ", {}, range));
        const cell = wrapped[column]?.[rowLine] ?? [];
        const origin = cell.find((item) => item.origin)?.origin ?? range;
        const padded = padCell(cell, width, token.align[column] ?? null, origin);
        line.push(...(rowIndex === 0
          ? withStyle(padded, context.styles["table-header"])
          : padded));
      });
      lines.push(line);
    }
    if (rowIndex < cellLines.length - 1) {
      const separator: CharGraphFragment[] = [];
      widths.forEach((width, column) => {
        if (column > 0) separator.push(fragment("  ", {}, range));
        separator.push(fragment(
          (rowIndex === 0 ? "━" : "─").repeat(width + 2),
          context.styles["table-separator"],
          range
        ));
      });
      lines.push(separator);
    }
  });
  return joinLines(lines, range);
};

const renderCode = async (
  token: Tokens.Code,
  range: CharGraphSourceRange,
  context: RenderContext
): Promise<RenderedBlock> => {
  if (!context.rules["code-block"]) {
    return renderedBlock(rawFragment(token.raw, range), "start", "code");
  }
  const codeRange = locateRaw(context.source, token.text, range, range.from);
  const language = token.lang?.split(/[\s,]/, 1)[0]?.toLowerCase();
  if (!language) return renderedBlock([fragment(token.text, {}, codeRange)], "start", "code");
  const extension = findFencedExtension(context, language);
  if (extension) {
    const rendered = await renderExtension(extension, {
      kind: "fenced-code",
      language,
      source: token.text,
      sourceOrigin: codeRange,
      rawSource: token.raw,
      rawOrigin: range,
    }, context);
    if (rendered) {
      return renderedBlock(
        rendered.fragments,
        rendered.preferredInlineAlignment ?? "start",
        "code"
      );
    }
  }
  try {
    const output = await highlightCode(token.text, language, context.codeTheme, codeRange.from, context.trackCanvasStyles);
    return renderedBlock(output, "start", "code");
  } catch (error) {
    context.diagnostics.push({
      code: "markdown-highlight-failed",
      message: error instanceof Error
        ? `Could not highlight ${language}: ${error.message}`
        : `Could not highlight ${language}.`,
      offset: range.from,
      length: range.to - range.from,
    });
    return renderedBlock([fragment(token.text, {}, codeRange)], "start", "code");
  }
};

const renderList = async (
  token: Tokens.List,
  range: CharGraphSourceRange,
  context: RenderContext,
  depth = 0
) => {
  if (!context.rules.list) return rawFragment(token.raw, range);
  const lines: CharGraphFragment[][] = [];
  let itemCursor = range.from;
  let orderedIndex = typeof token.start === "number" ? token.start : 1;
  for (const item of token.items) {
    const itemRange = locateRaw(context.source, item.raw, range, itemCursor);
    itemCursor = itemRange.to;
    const markerMatch = item.raw.match(/^(\s*(?:[*+-]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/);
    const markerRange = markerMatch
      ? { from: itemRange.from, to: itemRange.from + markerMatch[1]!.length }
      : itemRange;
    const enhancedTask = item.task && context.rules["task-list"];
    const baseMarker = token.ordered ? `${orderedIndex}. ` : "- ";
    const markerText = enhancedTask
      ? `${item.checked ? "●" : "○"} `
      : `${baseMarker}${item.task ? `[${item.checked ? "x" : " "}] ` : ""}`;
    const markerRole: MarkdownTextStyleRole = enhancedTask
      ? item.checked ? "task-checked" : "task-unchecked"
      : token.ordered ? "ordered-list-marker" : "list-marker";
    const markerWidth = getTextCellWidth(markerText) + depth * 4;
    const indent = " ".repeat(depth * 4);
    const itemContext = { ...withProseWidth(context, markerWidth), auto: false };
    let childCursor = itemRange.from;
    let contentTokens: Token[] = [];
    let contentFrom = itemRange.from;
    let contentTo = itemRange.from;
    let hasContentLine = false;

    const appendContent = async () => {
      if (contentTokens.length === 0) return;
      const content = await renderBlocks(
        contentTokens,
        { from: contentFrom, to: contentTo },
        itemContext,
        "source"
      );
      splitLines(content).forEach((line) => {
        lines.push([
          fragment(indent, {}, markerRange),
          fragment(
            hasContentLine ? " ".repeat(getTextCellWidth(markerText)) : markerText,
            context.styles[markerRole],
            markerRange
          ),
          ...line,
        ]);
        hasContentLine = true;
      });
      contentTokens = [];
    };

    for (const child of item.tokens) {
      const childRange = locateRaw(context.source, child.raw, itemRange, childCursor);
      childCursor = Math.max(childCursor, childRange.to);
      if (child.type === "list") {
        await appendContent();
        const rendered = await renderList(
          child as Tokens.List,
          childRange,
          context,
          depth + 1
        );
        lines.push(...splitLines(rendered));
        continue;
      }
      if (contentTokens.length === 0) contentFrom = childRange.from;
      contentTokens.push(child);
      contentTo = childRange.to;
    }
    await appendContent();
    if (token.loose && item !== token.items.at(-1)) lines.push([]);
    orderedIndex += 1;
  }
  return joinLines(lines, range);
};

const renderBlock = async (
  token: Token,
  range: CharGraphSourceRange,
  context: RenderContext
): Promise<RenderedBlock> => {
  const extension = findTokenExtension(context, token.type);
  if (extension) {
    const rendered = await renderExtension(extension, {
      kind: "token",
      token,
      source: token.raw,
      sourceOrigin: range,
    }, context);
    if (rendered) {
      return renderedBlock(
        rendered.fragments,
        rendered.preferredInlineAlignment ?? "start",
        "extension"
      );
    }
  }
  switch (token.type) {
    case "space":
    case "def":
      return renderedBlock([]);
    case "paragraph": {
      if (context.auto && !hasRecognizedTokens((token as Tokens.Paragraph).tokens)) {
        const fragments = rawFragment(token.raw, range);
        const text = fragments[0]!.text;
        return renderedBlock(
          context.proseWrapWidth && !/\n|\t| {2,}|^ | $/u.test(text)
            ? wrapMarkdownProse(fragments, context.proseWrapWidth)
            : fragments,
          "start",
          "literal"
        );
      }
      const rendered = await renderInline(
        (token as Tokens.Paragraph).tokens,
        range,
        {},
        context
      );
      return renderedBlock(context.proseWrapWidth
        ? wrapMarkdownProse(rendered.fragments, context.proseWrapWidth)
        : rendered.fragments, "start", "paragraph");
    }
    case "text": {
      const fragments = token.tokens?.length
        ? (await renderInline(token.tokens, range, {}, context)).fragments
        : textFragments(token.text, {}, range);
      return renderedBlock(context.proseWrapWidth
        ? wrapMarkdownProse(fragments, context.proseWrapWidth)
        : fragments, "start", "paragraph");
    }
    case "heading": {
      const heading = token as Tokens.Heading;
      if (!context.rules.heading) {
        return renderedBlock(rawFragment(token.raw, range), "start", "heading");
      }
      const body = await renderInline(heading.tokens, range, {}, context);
      const firstBodyOrigin = body.fragments.find((item) => item.origin)?.origin;
      const markerRange = firstBodyOrigin && firstBodyOrigin.from > range.from
        ? { from: range.from, to: firstBodyOrigin.from }
        : range;
      const depth = Math.min(6, Math.max(1, heading.depth));
      const role = `heading-${Math.min(depth, 4)}` as MarkdownTextStyleRole;
      const marker = `${"#".repeat(depth)} `;
      const styledBody = withStyle(body.fragments, context.styles[role]);
      if (!context.proseWrapWidth) {
        return renderedBlock([
          fragment(marker, context.styles["heading-marker"], markerRange),
          ...styledBody,
        ], "start", "heading");
      }
      const bodyLines = splitLines(wrapMarkdownProse(
        styledBody,
        Math.max(1, context.proseWrapWidth - getTextCellWidth(marker))
      ));
      return renderedBlock(joinLines(bodyLines.map((line, index) => [
        fragment(index === 0 ? marker : " ".repeat(getTextCellWidth(marker)),
          index === 0 ? context.styles["heading-marker"] : {}, markerRange),
        ...line,
      ]), range), "start", "heading");
    }
    case "blockquote": {
      const blockquote = token as Tokens.Blockquote;
      if (!context.rules.blockquote) {
        return renderedBlock(rawFragment(token.raw, range), "start", "blockquote");
      }
      const content = await renderBlocks(
        blockquote.tokens,
        range,
        { ...withProseWidth(context, 2), auto: false },
        "source"
      );
      const markerRanges = [...token.raw.matchAll(/^ {0,3}>[ \t]?/gm)].map((match) => ({
        from: range.from + (match.index ?? 0),
        to: range.from + (match.index ?? 0) + match[0].length,
      }));
      const lines = splitLines(content).map((line, index) => [
        fragment(
          "│ ",
          context.styles["blockquote-marker"],
          markerRanges[index] ?? markerRanges.at(-1) ?? range
        ),
        ...line.map(fragment => ({ ...fragment, ...mergeStyle(context.styles.blockquote ?? {}, fragment) })),
      ]);
      return renderedBlock(joinLines(lines, range), "start", "blockquote");
    }
    case "list":
      return renderedBlock(await renderList(token as Tokens.List, range, context), "start", "list");
    case "code":
      return renderCode(token as Tokens.Code, range, context);
    case "hr":
      return renderedBlock(context.rules["thematic-break"]
        ? [fragment("———", context.styles["thematic-break"], range)]
        : rawFragment(token.raw, range), "start", "thematic-break");
    case "table": {
      const enhanced = context.rules.table;
      return renderedBlock(
        await renderTable(token as Tokens.Table, range, context),
        enhanced ? "center" : "start",
        "table"
      );
    }
    case "html":
      return renderedBlock(unsupported(context, token, range));
    default:
      return renderedBlock(unsupported(context, token, range));
  }
};

const renderBlocks = async (
  tokens: readonly Token[],
  scope: CharGraphSourceRange,
  context: RenderContext,
  spacing: BlockSpacing,
  visualGroups?: CharGraphVisualGroup[],
  headings?: CharGraphHeading[]
) => {
  const output: CharGraphFragment[] = [];
  let cursor = scope.from;
  let outputRow = 0;
  let sourceHasBlankLine = false;
  let previousEnd = scope.from;
  let previousKind: RenderedBlockKind | undefined;
  for (const token of tokens) {
    const range = locateRaw(context.source, token.raw, scope, cursor);
    cursor = Math.max(cursor, range.to);
    if (token.type === "space") {
      sourceHasBlankLine ||= token.raw.includes("\n\n");
      continue;
    }
    const rendered = await renderBlock(token, range, context);
    if (rendered.lines.length === 0 || rendered.lines.every((line) => line.length === 0)) {
      continue;
    }
    if (output.length) {
      const preserveGap = context.auto && (previousKind === "literal" || rendered.kind === "literal");
      const sourceGap = context.source.slice(previousEnd, range.from);
      const lineBreaks = spacing === "loose"
        ? 2
        : spacing === "source"
          ? sourceHasBlankLine ? 2 : 1
          : 0;
      const gap = preserveGap && /^[ \t\n]*$/u.test(sourceGap) ? sourceGap : "\n".repeat(lineBreaks);
      if (gap) {
        output.push(fragment(gap, {}, { from: previousEnd, to: range.from }));
        outputRow += gap.split("\n").length - 1;
      }
    }
    const fromRow = outputRow;
    if (token.type === "heading") {
      headings?.push({
        row: fromRow,
        level: (token as Tokens.Heading).depth,
        label: textOf(flattenBlock(rendered)).split("\n").map((line) => line.trim()).join(" "),
      });
    }
    output.push(...flattenBlock(rendered));
    outputRow += Math.max(0, rendered.lines.length - 1);
    visualGroups?.push({
      fromRow,
      toRow: outputRow + 1,
      inlineAlignment: rendered.inlineAlignment,
    });
    sourceHasBlankLine = false;
    previousKind = rendered.kind;
    previousEnd = range.to - (token.raw.endsWith("\n") ? 1 : 0);
  }
  return output;
};

const createParser = (
  extensions: readonly MarkdownSyntaxExtension[]
) => {
  const parser = new Marked({ gfm: true });
  for (const extension of extensions) {
    if (extension.marked) parser.use(extension.marked);
  }
  return parser;
};

const tokenWalker = new Marked();

const hasRecognizedTokens = (tokens: readonly Token[], parser = tokenWalker) => {
  let recognized = false;
  parser.walkTokens([...tokens], (token) => {
    if (RECOGNIZED_TOKEN_TYPES.has(token.type) || !NON_SYNTAX_TOKEN_TYPES.has(token.type)) {
      recognized = true;
    }
  });
  return recognized;
};

function canUseCodexLayout(
  tokens: readonly Token[],
  parser: Marked,
  extensions: readonly MarkdownSyntaxExtension[],
  auto: boolean
) {
  let supported = true;
  parser.walkTokens([...tokens], token => {
    if (!supported) return;
    if (
      (!RECOGNIZED_TOKEN_TYPES.has(token.type) && !NON_SYNTAX_TOKEN_TYPES.has(token.type)) ||
      token.type === "html" ||
      token.type === "image"
    ) supported = false;
    if (token.type === "code") {
      const language = (token as Tokens.Code).lang?.split(/[\s,]/u, 1)[0]?.toLowerCase();
      if (language && extensions.some(extension => extension.fencedLanguages?.includes(language)))
        supported = false;
    }
    if (token.type === "link" && !/^https?:\/\//iu.test((token as Tokens.Link).href)) {
      supported = false;
    }
    if (auto && token.type === "paragraph") {
      const paragraph = token as Tokens.Paragraph;
      if (!hasRecognizedTokens(paragraph.tokens) && /\n|\t| {2,}|^ | $/u.test(paragraph.text))
        supported = false;
    }
  });
  return supported;
}

export function codexSyntaxTheme(
  codeTheme: MarkdownRenderOptions["codeTheme"], foreground: string
): CodexSyntaxTheme {
  const scopes: CodexSyntaxTheme["scopes"] = [];
  if (typeof codeTheme === "object" && "tokenColors" in codeTheme) {
    for (const rule of codeTheme.tokenColors ?? []) {
      const selector = typeof rule.scope === "string" ? rule.scope : rule.scope?.join(", ");
      if (selector && rule.settings.foreground)
        scopes.push([selector, rule.settings.foreground]);
    }
  }
  const editorForeground = typeof codeTheme === "object" && "colors" in codeTheme
    ? codeTheme.colors?.["editor.foreground"] : undefined;
  return { scopes, foreground: editorForeground || foreground };
}

export const detectMarkdownText = (
  source: string,
  extensions: readonly MarkdownSyntaxExtension[] = []
) => {
  const parser = createParser(extensions);
  const tokens = parser.lexer(source);
  if (parser.defaults.walkTokens) parser.walkTokens(tokens, parser.defaults.walkTokens);
  return hasRecognizedTokens(tokens, parser);
};

export const renderMarkdownWithExtensions = async (
  source: string,
  options: MarkdownRenderOptions = {},
  extensions: readonly MarkdownSyntaxExtension[] = []
): Promise<CharGraphRenderResult> => {
  const normalized = normalizeCharGraphSource(source);
  const parser = createParser(extensions);
  const context: RenderContext = {
    source: normalized.text,
    auto: options.auto === true,
    ...(options.proseWrapWidth ? { proseWrapWidth: options.proseWrapWidth } : {}),
    rules: { ...DEFAULT_RULES, ...(options.rules ?? {}) },
    styles: options.styles ?? {},
    trackCanvasStyles: options.trackCanvasStyles,
    diagnostics: [],
    extensionRules: options.extensionRules ?? {},
    extensionStyles: options.extensionStyles ?? {},
    codeTheme: options.codeTheme,
    extensions,
  };
  const tokens = parser.lexer(normalized.text);
  if (parser.defaults.walkTokens) {
    await Promise.all(parser.walkTokens(tokens, parser.defaults.walkTokens));
  }
  const recognized = options.forced === true || hasRecognizedTokens(tokens, parser);
  const codexLayout = options.codexLayout;
  if (recognized && codexLayout && canUseCodexLayout(tokens, parser, extensions, context.auto)) {
    try {
      const { createCodexStyleResolver, renderCodexLayout } = await import("./codex-layout.js");
      const layoutTheme = {
        theme: codexLayout.theme,
        selection: codexLayout.selection,
        foreground: codexLayout.foregroundOverride,
        styleOverrides: codexLayout.styleOverrides,
        syntaxOverrides: codexLayout.syntaxOverrides,
        syntaxTheme: codexLayout.useProfileColors
          ? codexSyntaxTheme(context.codeTheme, codexLayout.foreground) : undefined,
      };
      const named = codexLayout.selection && codexLayout.selection.kind !== "auto";
      const layout = await renderCodexLayout(normalized.text, {
        ...layoutTheme,
        width: options.proseWrapWidth,
        linkLabelsOnly: true,
        trackStyles: codexLayout.trackStyles || named,
      });
      const namedStyle = named ? await codexLayout.namedStyle?.() : undefined;
      const resolve = named ? await createCodexStyleResolver({
        ...layoutTheme,
        namedRoleFallbacks: namedStyle?.roleFallbacks ?? context.styles,
      }, namedStyle?.foreground ?? codexLayout.foreground) : undefined;
      return {
        ...layout,
        fragments: layout.fragments.map(fragment => {
          if (fragment.text === "\n") return fragment;
          const { foregroundRef, backgroundRef, ...content } = fragment;
          const foreground = fragment.href ? "role:link" : foregroundRef ?? "role:foreground";
          const linkColor = fragment.href ? codexLayout.styleOverrides?.link?.color ??
            (codexLayout.useProfileColors ? context.styles.link?.color : undefined) : undefined;
          const bgColor = backgroundRef ? resolve?.(backgroundRef, "background") : undefined;
          return {
            ...content,
            ...(codexLayout.trackStyles ? { foregroundRef: foreground, backgroundRef } : {}),
            color: resolve?.(foreground, "foreground") ?? linkColor ?? fragment.color ?? codexLayout.foreground,
            bgColor: bgColor === undefined ? fragment.bgColor : bgColor ?? undefined,
          };
        }),
      };
    } catch {
      context.diagnostics.push({
        code: "codex-layout-unavailable",
        message: "Codex layout could not run. Text was rendered with CharGraph.",
      });
    }
  }
  if (options.trackCanvasStyles) {
    context.styles = trackMarkdownRoles(context.styles);
    context.extensionStyles = trackMarkdownRoles(context.extensionStyles);
  }
  const visualGroups: CharGraphVisualGroup[] = [];
  const headings: CharGraphHeading[] = [];
  const fragments = await renderBlocks(
    tokens,
    { from: 0, to: normalized.text.length },
    context,
    "loose",
    visualGroups,
    headings
  );
  return restoreCharGraphSourceRanges(normalized, {
    fragments,
    recognized,
    diagnostics: context.diagnostics,
    visualGroups,
    headings,
  });
};

export const createMarkdownRenderer = (
  options: CreateMarkdownRendererOptions = {}
) => {
  const extensions = [...(options.extensions ?? [])];
  return defineCharGraphRenderer<MarkdownRenderOptions>({
    id: "markdown",
    render: (source, renderOptions) => renderMarkdownWithExtensions(
      source,
      renderOptions,
      extensions
    ),
  });
};
