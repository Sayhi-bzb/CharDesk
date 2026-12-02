import { Marked, type Tokens } from 'marked';
import { markdownAlertExtension } from './markdown-alert.js';
import {
  decodeCharDeskTextRuns,
  layoutCharDeskTextRunsToRows,
  materializeCharDeskTextRows,
  type CharDeskTextRow,
  type CharDeskAnsiEvidence,
  type CharDeskTextDiagnostic,
  type CharDeskTextStyle,
  type CharDeskTextSyntax,
  type ParsedCharDeskText,
} from "@chardesk/protocol";
import { createCharGraphFragment } from "./fragments.js";
import type { CharGraphDiagnostic, CharGraphFragment, CharGraphHeading, CharGraphTableFragment } from "./model.js";
import { renderSemanticText, type CharDeskSemanticSpan } from "./semantic-text.js";
import {
  renderCharGraphText,
  type CharGraphTextRenderOptions,
  type CharGraphTextRendererId,
} from "./text.js";

export type CharDeskSourceKind = "chargraph" | "chardesk" | "ansi" | "plain";
export type CharDeskTextFormat = "auto" | "plain" | "ansi" | "markdown" | "chardesk";

export type CharDeskTextCompilerId =
  | CharGraphTextRendererId
  | "chardesk"
  | "plain";

export type CompileCharDeskTextOptions = Omit<
  CharGraphTextRenderOptions,
  "mode"
> & {
  sourceKind?: CharDeskSourceKind;
  format?: CharDeskTextFormat | "raw";
  chargraphMode?: CharGraphTextRenderOptions["mode"];
  defaultStyle?: CharDeskTextStyle;
  pipelineDefaultStyles?: Partial<
    Record<CharDeskTextCompilerId, CharDeskTextStyle>
  >;
  tabSize?: number;
  protocolSyntax?: CharDeskTextSyntax;
  semanticSpans?: readonly CharDeskSemanticSpan[];
};

export type CharDeskTextRequest = Omit<CompileCharDeskTextOptions, "sourceKind" | "chargraphMode" | "format"> & {
  source: string;
  format: CharDeskTextFormat;
};

export const normalizeCharDeskTextRequest = (
  source: string,
  options: CompileCharDeskTextOptions = {},
): CharDeskTextRequest => {
  const { sourceKind, chargraphMode, format, ...renderOptions } = options;
  const selected = format ?? (sourceKind === "chargraph" || sourceKind === undefined
    ? chargraphMode ?? "auto"
    : sourceKind);
  return { ...renderOptions, source, format: selected === "raw" ? "plain" : selected };
};

type CompiledMarkdownBlock = {
  source: string;
  bounds: { x: number; y: number; width: number; height: number };
  lines: string[];
  table?: {
    align: (null | 'left' | 'right' | 'center')[];
    rows: string[][];
    fragments: CharGraphTableFragment[];
  };
};

export type CompiledCharDeskText = {
  source: string;
  sourceKind: CharDeskSourceKind;
  renderer: CharDeskTextCompilerId;
  pipeline: readonly CharDeskTextCompilerId[];
  fragments: CharGraphFragment[];
  headings: CharGraphHeading[];
  rows: (CharDeskTextRow & { markdownBlock?: CompiledMarkdownBlock })[];
  plainText: string;
  width: number;
  height: number;
  diagnostics: CharGraphDiagnostic[];
  protocolDiagnostics: CharDeskTextDiagnostic[];
  hasAnsi: boolean;
  ansiEvidence: CharDeskAnsiEvidence;
};

export class CharDeskTextCompileError extends Error {
  readonly code: "terminal-escape";

  constructor(code: "terminal-escape") {
    super("CharDesk files use visible ESC-less ANSI controls.");
    this.name = "CharDeskTextCompileError";
    this.code = code;
  }
}

const compileProtocolSource = (
  source: string,
  sourceKind: "plain" | "ansi" | "chardesk",
  syntax: CharDeskTextSyntax = "ansi",
) => {
  if (sourceKind === "chardesk" && source.includes("\u001b")) {
    throw new CharDeskTextCompileError("terminal-escape");
  }
  if (sourceKind === "plain") {
    return {
      fragments: [createCharGraphFragment(source)],
      diagnostics: [] as CharGraphDiagnostic[],
      renderer: "plain" as const,
      pipeline: ["plain" as const],
      hasAnsi: false,
      ansiEvidence: "none" as const,
    };
  }
  const decoded = decodeCharDeskTextRuns(source, { syntax });
  return {
    fragments: decoded.runs.map((run) => createCharGraphFragment(
      run.text,
      run,
      undefined,
      run.href,
    )),
    diagnostics: decoded.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    renderer: sourceKind,
    pipeline: [sourceKind],
    hasAnsi: decoded.hasAnsi,
    ansiEvidence: decoded.ansiEvidence,
  };
};

const isProtocolDiagnostic = (
  diagnostic: CharGraphDiagnostic
): diagnostic is CharGraphDiagnostic & CharDeskTextDiagnostic =>
  (diagnostic.code === "malformed-ansi" ||
    diagnostic.code === "unsupported-control" ||
    diagnostic.code === "unsupported-sgr") &&
  diagnostic.offset !== undefined &&
  diagnostic.length !== undefined;

export const compileCharDeskText = async (
  source: string,
  options: CompileCharDeskTextOptions = {},
): Promise<CompiledCharDeskText> => {
  const request = normalizeCharDeskTextRequest(source, options);
  const rendered = request.semanticSpans
    ? { ...await renderSemanticText(source, request.semanticSpans, request.markdown), renderer: "markdown" as const, pipeline: ["markdown" as const] }
    : request.format === "auto" || request.format === "markdown"
    ? await renderCharGraphText(source, {
        mode: request.format,
        markdown: request.markdown,
      })
    : compileProtocolSource(source, request.format, request.protocolSyntax);
  const compiled = compileRenderedText(rendered, request);
  if (rendered.renderer === 'markdown' && request.markdown?.trackCanvasStyles && !request.semanticSpans)
    await retainMarkdownBlocks(compiled, request, "tableFragments" in rendered ? rendered.tableFragments : undefined);
  return compiled;
};

const blockParser = new Marked({ gfm: true }, markdownAlertExtension.marked!);
const retainedBlockTypes = new Set(['table', 'list', 'code', 'blockquote', 'alert', 'heading', 'hr']);

async function retainMarkdownBlocks(
  compiled: CompiledCharDeskText,
  request: CharDeskTextRequest,
  tableFragments: readonly CharGraphTableFragment[] | undefined,
) {
  if (!compiled.width || !compiled.height || request.source.length > 100_000 || compiled.width * compiled.height > 100_000) return;
  const parsed = blockParser.lexer(request.source);
  const tokens = parsed.filter(token => token.type !== 'space');
  if (tokens.length > 256 || Object.keys(parsed.links).length ||
      !tokens.some(token => retainedBlockTypes.has(token.type))) return;
  let hasHtml = false;
  blockParser.walkTokens(tokens, token => { if (token.type === 'html') hasHtml = true; });
  if (hasHtml) return;
  const wholeLines = compiled.plainText.split('\n').map(line => line.trimEnd());
  let offset = 0;
  const mapped: CompiledMarkdownBlock[] = [];
  for (const token of tokens) {
    const source = token.raw.trimEnd();
    const part = tokens.length === 1 ? compiled : compileRenderedText(
      await renderCharGraphText(source, { mode: 'markdown', markdown: request.markdown }), request
    );
    const lines = part.plainText.split('\n').map(line => line.trimEnd());
    while (wholeLines[offset] === '' && lines[0] !== '') offset++;
    if (lines.some((line, index) => wholeLines[offset + index] !== line)) return;
    if (retainedBlockTypes.has(token.type) && part.width && lines.some(Boolean)) {
      const block: CompiledMarkdownBlock = { source, bounds: { x: 0, y: offset, width: part.width, height: lines.length }, lines };
      if (token.type === 'table' && tableFragments?.length) {
        const table = token as Tokens.Table;
        const rows = [table.header, ...table.rows].map(row => row.map(cell => cell.text.replaceAll('|', '\\|')));
        const fragments = tableFragments.filter(([, , y]) => y >= offset && y < offset + lines.length)
          .map(([row, column, y, x, width]): CharGraphTableFragment => [row, column, y - offset, x, width]);
        const covered = new Set(fragments.map(([row, column]) => row * table.align.length + column));
        if (rows.length * table.align.length === covered.size &&
          fragments.every(([row, column, , x, width]) => row < rows.length && column < table.align.length && x + width <= part.width))
          block.table = { align: table.align, rows, fragments };
      }
      mapped.push(block);
    }
    offset += lines.length;
  }
  for (const block of mapped) {
    const row = compiled.rows.find(row => row.y === block.bounds.y);
    if (row) row.markdownBlock = block;
  }
}

type RenderedText = Awaited<ReturnType<typeof renderCharGraphText>> | ReturnType<typeof compileProtocolSource>;

const compileRenderedText = (
  rendered: RenderedText,
  request: CharDeskTextRequest,
): CompiledCharDeskText => {
  const pipelineDefaultStyle = [...rendered.pipeline]
    .reverse()
    .map((renderer) => request.pipelineDefaultStyles?.[renderer])
    .find((style) => style !== undefined);
  const defaultStyle = pipelineDefaultStyle ?? request.defaultStyle;
  const document = layoutCharDeskTextRunsToRows(rendered.fragments, {
    defaultStyle: rendered.renderer === "markdown" && request.markdown?.trackCanvasStyles
      ? { foregroundRef: "role:foreground", ...defaultStyle } : defaultStyle,
    tabSize: request.tabSize,
  });
  const renderedProtocolDiagnostics: CharDeskTextDiagnostic[] =
    rendered.diagnostics.flatMap((diagnostic) =>
      isProtocolDiagnostic(diagnostic)
        ? [{
            code: diagnostic.code,
            message: diagnostic.message,
            offset: diagnostic.offset,
            length: diagnostic.length,
          }]
        : []
    );
  const protocolDiagnostics = [
    ...renderedProtocolDiagnostics,
    ...document.diagnostics,
  ];
  return {
    source: request.source,
    sourceKind: request.format === "auto" || request.format === "markdown" ? "chargraph" : request.format,
    renderer: rendered.renderer,
    pipeline: rendered.pipeline,
    fragments: rendered.fragments.map((fragment) => ({ ...fragment })),
    headings: "headings" in rendered ? rendered.headings ?? [] : [],
    rows: document.rows,
    plainText: document.plainText,
    width: document.width,
    height: document.height,
    diagnostics: [
      ...rendered.diagnostics.map((diagnostic) => ({ ...diagnostic })),
      ...document.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    ],
    protocolDiagnostics,
    hasAnsi: "hasAnsi" in rendered
      ? rendered.hasAnsi
      : rendered.pipeline.includes("ansi"),
    ansiEvidence: "ansiEvidence" in rendered
      ? rendered.ansiEvidence
      : rendered.pipeline.includes("ansi") ? "explicit" : "none",
  };
};

export const compileCharDeskProtocolText = (
  source: string,
  options: Pick<CompileCharDeskTextOptions, "defaultStyle" | "pipelineDefaultStyles" | "tabSize" | "protocolSyntax"> & {
    format: "plain" | "ansi" | "chardesk";
  },
): CompiledCharDeskText => {
  const request = normalizeCharDeskTextRequest(source, options);
  return compileRenderedText(compileProtocolSource(source, options.format, options.protocolSyntax), request);
};

export const materializeCompiledCharDeskText = (
  compiled: CompiledCharDeskText,
): ParsedCharDeskText => ({
  version: 1,
  source: compiled.source,
  plainText: compiled.plainText,
  width: compiled.width,
  height: compiled.height,
  cells: materializeCharDeskTextRows(compiled.rows),
  hasAnsi: compiled.hasAnsi,
  ansiEvidence: compiled.ansiEvidence,
  diagnostics: compiled.protocolDiagnostics.map((diagnostic) => ({ ...diagnostic })),
});
