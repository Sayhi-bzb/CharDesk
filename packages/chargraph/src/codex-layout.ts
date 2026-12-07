import {
  decodeCharDeskTextRuns,
  getGraphemeCellWidth,
  iterateGraphemes,
  isColorReference,
  type CharDeskTextAttributes,
  type CharDeskTextStyle,
} from "@chardesk/protocol";
import type { CharGraphFragment, CharGraphRenderResult } from "./model.js";

type TerminalColor = string | number | null;
type TerminalSpan = [text: string, fg: TerminalColor, bg: TerminalColor, modifiers: number, fgRef?: string, bgRef?: string];
type TerminalLink = [from: number, to: number, href: string];
type TerminalRow = [spans: TerminalSpan[], links: TerminalLink[], heading: [number, string] | null, tableCells?: [row: number, column: number, start: number, end: number][] | null];

type CodexLayoutWasm = {
  memory: WebAssembly.Memory;
  input_buffer(length: number): number;
  output_buffer(): number;
  render_json(): number;
};

export type CodexSyntaxTheme = {
  foreground: string;
  scopes: [selector: string, color: string][];
};

export type CodexThemeSelection =
  | { kind: "auto" }
  | { kind: "builtin"; id: string }
  | { kind: "custom"; id: string; name: string; source: string };

export const MAX_CODEX_THEME_BYTES = 256 * 1024;

const wasmUrl = new URL("./codex-layout.wasm", import.meta.url);
let wasm: Promise<CodexLayoutWasm> | undefined;

function loadLayout() {
  return wasm ??= (async () => {
    const bytes = await loadLayoutBytes();
    const { instance } = await WebAssembly.instantiate(bytes);
    return instance.exports as CodexLayoutWasm;
  })().catch((error: unknown) => {
    wasm = undefined;
    throw error;
  });
}

async function loadLayoutBytes() {
  if (wasmUrl.protocol === "file:") {
    return (await import("node:fs/promises")).readFile(wasmUrl);
  }
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Codex layout module unavailable (${response.status}).`);
  return response.arrayBuffer();
}

async function runLayout<T>(request: Record<string, unknown>): Promise<T> {
  return runLayoutRequest<T>(await loadLayout(), request);
}

function runLayoutRequest<T>(runtime: CodexLayoutWasm, request: Record<string, unknown>): T {
  const input = new TextEncoder().encode(JSON.stringify(request));
  const pointer = runtime.input_buffer(input.length);
  new Uint8Array(runtime.memory.buffer, pointer, input.length).set(input);
  const length = runtime.render_json();
  if (!length) throw new Error("Codex could not render the requested Markdown theme.");
  const output = new Uint8Array(runtime.memory.buffer, runtime.output_buffer(), length);
  return JSON.parse(new TextDecoder().decode(output)) as T;
}

export const listCodexThemes = () => runLayout<string[]>({ operation: "themes" });

function selectionParams(selection?: CodexThemeSelection) {
  return selection?.kind === "builtin" ? { themeName: selection.id }
    : selection?.kind === "custom" ? { themeSource: selection.source } : {};
}

export async function inspectCodexTheme(selection: CodexThemeSelection) {
  if (selection.kind === "auto") return null;
  const result = await runLayout<{
    name: string | null; foreground: TerminalColor; background: TerminalColor;
  } | null>({
    operation: "inspect-theme", ...selectionParams(selection),
  });
  return result && {
    ...result,
    foreground: terminalColor(result.foreground),
    background: terminalColor(result.background),
  };
}

export async function importCodexTheme(input: string | Uint8Array, filename: string) {
  if (!/\.tmTheme$/iu.test(filename)) throw new Error("Expected a .tmTheme file.");
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  if (bytes.length > MAX_CODEX_THEME_BYTES) throw new Error("Theme files must be at most 256 KiB.");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const theme = await runLayout<{ name: string | null } | null>({
    operation: "inspect-theme", themeSource: source,
  });
  if (!theme) throw new Error("Invalid .tmTheme file.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  return {
    kind: "custom" as const,
    id: `tmtheme:${hash}`,
    name: (theme.name?.trim() || filename.replace(/\.tmTheme$/iu, "") || "Custom theme").slice(0, 96),
    source,
  };
}

function terminalColor(color: TerminalColor) {
  return typeof color === "number"
    ? decodeCharDeskTextRuns(`[38;5;${color}mX`, { syntax: "ansi" }).runs[0]?.color
    : color ?? undefined;
}

export type CanvasStyleResolver = (reference: string, channel: "foreground" | "background") =>
  string | null | undefined;

type LayoutThemeOptions = {
  theme?: "dark" | "light";
  syntaxTheme?: CodexSyntaxTheme;
  selection?: CodexThemeSelection;
  foreground?: string;
  styleOverrides?: Record<string, CharDeskTextStyle>;
  syntaxOverrides?: CodexSyntaxTheme["scopes"];
  namedRoleFallbacks?: Readonly<Record<string, CharDeskTextStyle>>;
  inheritTerminalColors?: boolean;
};
function themeParams(options: LayoutThemeOptions) {
  return {
    light: options.theme === "light", syntaxTheme: options.syntaxTheme,
    foreground: options.foreground, styleOverrides: options.styleOverrides,
    syntaxOverrides: options.syntaxOverrides,
    ...selectionParams(options.selection),
  };
}

let nextThemeId = 0;
let activeThemeId = 0;

export async function createCodexStyleResolver(
  options: LayoutThemeOptions,
  foreground: string,
  linkColor?: string
): Promise<CanvasStyleResolver> {
  const runtime = await loadLayout();
  const id = ++nextThemeId;
  const theme = themeParams(options);
  const named = options.selection && options.selection.kind !== "auto";
  const baseForeground = options.inheritTerminalColors ? options.foreground ?? null : foreground;
  const install = () => {
    const roles = runLayoutRequest<Record<string, [TerminalColor, TerminalColor]>>(runtime, {
      operation: "prepare-style-theme", id, ...theme,
    });
    activeThemeId = id;
    return roles;
  };
  const roles = install();
  const tokens = new Map<string, string | null>();
  return (reference, channel) => {
    if (reference.startsWith("role:")) {
      const role = reference.slice(5);
      if (role === "foreground")
        return channel === "foreground" ? baseForeground : null;
      const colors = Object.hasOwn(roles, role) ? roles[role] : undefined;
      if (!colors) return undefined;
      if (options.inheritTerminalColors) {
        const key = role === "ordered-list-marker" ? "list-marker" : role;
        const style = options.styleOverrides?.[key];
        return (channel === "foreground" ? style?.color : style?.bgColor) ?? null;
      }
      if (channel === "background") return terminalColor(colors[1]) ?? null;
      const fallback = named && options.namedRoleFallbacks && Object.hasOwn(options.namedRoleFallbacks, role)
        ? options.namedRoleFallbacks[role]?.color : undefined;
      return (role === "link" ? linkColor : undefined) ?? terminalColor(colors[0]) ?? fallback ?? foreground;
    }
    if (channel !== "foreground" || !isColorReference(reference) || !reference.startsWith("scope:"))
      return undefined;
    if (!tokens.has(reference)) {
      if (activeThemeId !== id) install();
      const color = runLayoutRequest<TerminalColor>(runtime, {
        operation: "resolve-scope", id, scope: reference.slice(6), overridesOnly: options.inheritTerminalColors,
      });
      if (tokens.size >= 8192) tokens.clear();
      tokens.set(reference, terminalColor(color) ?? (options.inheritTerminalColors ? null : foreground));
    }
    return tokens.get(reference);
  };
}

function spanStyle(fg: TerminalColor, bg: TerminalColor, modifiers: number, fgRef?: string, bgRef?: string): CharDeskTextStyle {
  const color = terminalColor(fg);
  const bgColor = terminalColor(bg);
  const attrs: CharDeskTextAttributes = {};
  if (modifiers & 1) attrs.bold = true;
  if (modifiers & 2) attrs.italic = true;
  if (modifiers & 4) attrs.underline = true;
  if (modifiers & 8) attrs.strike = true;
  if (modifiers & 16) attrs.inverse = true;
  return {
    ...(color ? { color } : {}),
    ...(isColorReference(fgRef) ? { foregroundRef: fgRef } : {}),
    ...(isColorReference(bgRef) ? { backgroundRef: bgRef } : {}),
    ...(bgColor ? { bgColor } : {}),
    ...(modifiers ? { attrs } : {}),
  };
}

function toFragments([spans, links]: TerminalRow): CharGraphFragment[] {
  const fragments: CharGraphFragment[] = [];
  let offset = 0;
  let linkIndex = 0;
  for (const [text, fg, bg, modifiers, fgRef, bgRef] of spans) {
    if (!text) continue;
    const style = spanStyle(fg, bg, modifiers, fgRef, bgRef);
    if (links.length === 0) {
      fragments.push({ text, ...style });
      continue;
    }
    const start = offset;
    const end = start + text.length;
    while (offset < end) {
      while ((links[linkIndex]?.[1] ?? Infinity) <= offset) linkIndex++;
      const link = links[linkIndex];
      const inside = link && link[0] <= offset;
      const next = Math.min(end, (inside ? link[1] : link?.[0]) ?? end);
      fragments.push({
        text: text.slice(offset - start, next - start), ...style,
        ...(inside ? { href: link[2] } : {}),
      });
      offset = next;
    }
  }
  return fragments;
}

export type CodexMarkdownRegion = readonly [x: number, y: number, width: number, height: number];

export function copyCodexMarkdownRegion(
  source: string,
  region: CodexMarkdownRegion,
  width = 0,
): Promise<{ content: string; format: "markdown" | "text"; mapped: boolean } | null> {
  return runLayout({
    operation: "copy-region",
    source,
    region,
    width,
    ...themeParams({ theme: "dark" }),
  });
}

export async function renderCodexLayout(
  source: string,
  options: LayoutThemeOptions & { width?: number; trackStyles?: boolean; linkLabelsOnly?: boolean } = {}
): Promise<CharGraphRenderResult> {
  const { width = 0 } = options;
  if (!Number.isSafeInteger(width) || width < 0 || width > 65_535) {
    throw new RangeError("Codex layout width must be between 0 and 65535 columns.");
  }
  const { rows, foreground } = await runLayout<{ rows: TerminalRow[]; foreground: TerminalColor }>({
    source, width, trackStyles: options.trackStyles, linkLabelsOnly: options.linkLabelsOnly,
    ...themeParams({ theme: "dark", ...options }),
  });
  const defaultForeground = terminalColor(foreground);
  const fragments: CharGraphFragment[] = [];
  const tableFragments: NonNullable<CharGraphRenderResult["tableFragments"]> = [];
  let validTableGeometry = true;
  const headings: NonNullable<CharGraphRenderResult["headings"]> = [];
  rows.forEach((row, y) => {
    if (y > 0) fragments.push({ text: "\n" });
    for (const fragment of toFragments(row)) {
      fragments.push(defaultForeground && !fragment.color ? { ...fragment, color: defaultForeground } : fragment);
    }
    if (row[3]?.length && validTableGeometry) {
      const text = row[0].map(([text]) => text).join("");
      const columns = new Map([[0, 0]]);
      let column = 0;
      for (const { segment, index } of iterateGraphemes(text)) {
        column += getGraphemeCellWidth(segment);
        columns.set(index + segment.length, column);
      }
      for (const [logicalRow, logicalColumn, start, end] of row[3]) {
        const left = columns.get(start);
        const right = columns.get(end);
        if (left === undefined || right === undefined || right < left || text.includes("\t")) {
          validTableGeometry = false;
          break;
        }
        tableFragments.push([logicalRow, logicalColumn, y, left, right - left]);
      }
    }
    if (row[2]) {
      headings.push({ row: y, level: row[2][0], label: row[2][1] });
    }
  });
  return { fragments, headings, recognized: true, diagnostics: [], ...(validTableGeometry && tableFragments.length ? { tableFragments } : {}) };
}
