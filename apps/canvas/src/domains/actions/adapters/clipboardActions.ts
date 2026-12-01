import {
  CHARDESK_CLIPBOARD_MIME as MIME_RICH_DATA,
  buildRichClipboardHtml,
  parseRichClipboardHtml,
  parseRichClipboardText,
} from "@chardesk/editor-core/clipboard/rich";
import type { ClipboardPayload } from "@chardesk/editor-core/clipboard/payload";
export { hasClipboardSource, buildClipboardPayload } from "@chardesk/editor-core/clipboard/payload";
import {
  renderTextSource,
  type CompactTextRenderResult,
  type TextRenderContext,
  type TextRenderResult,
} from "@/domains/document/public";
import { clipboard } from "@/shared/services/effects";
import { parseAnsiTextCells } from "@/shared/utils/ansiText";
import { readHtmlClipboard } from "./htmlClipboard";

const DEFAULT_ANSI_PASTE_COLOR = "#ffffff";

/** @deprecated Use the document text-rendering runtime for new clipboard paths. */
export const parseAnsiClipboardText = (source: string, defaultColor = DEFAULT_ANSI_PASTE_COLOR) =>
  parseAnsiTextCells(source, defaultColor);

export type RenderClipboardText = (
  source: string,
  defaultColor: string,
  context?: TextRenderContext
) =>
  TextRenderResult | CompactTextRenderResult | Promise<TextRenderResult | CompactTextRenderResult>;

const toRenderedClipboardPayload = async (
  source: string,
  defaultColor: string,
  renderText: RenderClipboardText,
  context?: TextRenderContext
) => {
  const rendered = await renderText(source, defaultColor, context);
  if (rendered.kind === "spans") {
    return {
      richRows: rendered.rows,
      richCells: null,
      plainText: source,
      diagnostics: rendered.diagnostics,
      headings: rendered.renderer === "markdown" ? (rendered.headings ?? []) : [],
    };
  }
  return rendered.kind === "styled"
    ? {
        richCells: rendered.cells,
        plainText: source,
        diagnostics: rendered.diagnostics,
        headings: rendered.renderer === "markdown" ? (rendered.headings ?? []) : [],
      }
    : {
        richCells: null,
        plainText: rendered.text,
        diagnostics: rendered.diagnostics,
        headings: [],
      };
};

interface WriteClipboardOptions {
  event?: ClipboardEvent;
  withRich?: boolean;
}

export const writeClipboardPayload = async (
  payload: ClipboardPayload,
  options: WriteClipboardOptions = {}
) => {
  const { event, withRich = false } = options;

  if (event?.clipboardData) {
    event.preventDefault();
    event.clipboardData.setData("text/plain", payload.plain);
    if (payload.rich) {
      event.clipboardData.setData(MIME_RICH_DATA, payload.rich);
      const html = buildRichClipboardHtml(payload);
      if (html) event.clipboardData.setData("text/html", html);
    }
    return true;
  }

  try {
    if (withRich && payload.rich && typeof ClipboardItem !== "undefined") {
      const html = buildRichClipboardHtml(payload);
      const clipboardMap: Record<string, Blob> = {
        ...(html ? { "text/html": new Blob([html], { type: "text/html" }) } : {}),
        "text/plain": new Blob([payload.plain], { type: "text/plain" }),
        [MIME_RICH_DATA]: new Blob([payload.rich], {
          type: MIME_RICH_DATA,
        }),
      };

      const richCopied = await clipboard.writeItems([new ClipboardItem(clipboardMap)]);
      if (richCopied) return true;
      return clipboard.writeText(payload.plain);
    }

    return clipboard.writeText(payload.plain);
  } catch {
    return false;
  }
};

interface ClipboardSnapshot {
  native: string;
  plain: string;
  html: string;
}

async function snapshotClipboardItem(item: ClipboardItem): Promise<ClipboardSnapshot> {
  const read = async (type: string) => {
    if (!item.types.includes(type)) return "";
    try {
      return await (await item.getType(type)).text();
    } catch {
      return "";
    }
  };
  const [native, plain, html] = await Promise.all([
    read(MIME_RICH_DATA), read("text/plain"), read("text/html"),
  ]);
  return { native, plain, html };
}

function prepareClipboardSnapshots(
  snapshots: readonly ClipboardSnapshot[],
  defaultColor: string,
  renderText: RenderClipboardText,
  context?: TextRenderContext,
) {
  if (context?.rendererMode !== undefined) {
    for (const { native, plain, html } of snapshots) {
      const source = plain ||
        (parseRichClipboardText(native) ?? parseRichClipboardHtml(html))?.plainText ||
        readHtmlClipboard(html, "")?.source;
      if (source) return toRenderedClipboardPayload(source, defaultColor, renderText, context);
    }
    return null;
  }

  for (const { native, html } of snapshots) {
    const payload = parseRichClipboardText(native) ?? parseRichClipboardHtml(html);
    if (payload) return { ...payload, diagnostics: [] };
  }

  let hasExternalData = false;
  for (const { plain, html } of snapshots) {
    if (!plain && !html) continue;
    hasExternalData = true;
    const imported = readHtmlClipboard(html, plain);
    if (imported?.source) {
      return toRenderedClipboardPayload(imported.source, defaultColor, renderText, {
        ...context,
        themeMode: context?.themeMode ?? "light",
        rendererMode: "markdown",
        semanticSpans: imported.spans,
      });
    }
    if (plain) return toRenderedClipboardPayload(plain, defaultColor, renderText, context);
  }
  return hasExternalData ? toRenderedClipboardPayload("", defaultColor, renderText, context) : null;
}

export const readClipboardPayload = async (
  eventDataTransfer?: DataTransfer,
  defaultColor = DEFAULT_ANSI_PASTE_COLOR,
  renderText: RenderClipboardText = renderTextSource,
  context?: TextRenderContext
) => {
  if (eventDataTransfer) {
    const snapshot = {
      native: eventDataTransfer.getData(MIME_RICH_DATA),
      plain: eventDataTransfer.getData("text/plain"),
      html: eventDataTransfer.getData("text/html"),
    };
    const payload = prepareClipboardSnapshots([snapshot], defaultColor, renderText, context);
    if (payload) return payload;
  }

  const items = await clipboard.readItems();
  if (items?.length) {
    const snapshots = await Promise.all(items.map(snapshotClipboardItem));
    const payload = prepareClipboardSnapshots(snapshots, defaultColor, renderText, context);
    if (payload) return payload;
  }

  const text = await clipboard.readText();
  if (text === null) {
    return {
      richCells: null,
      plainText: null,
      diagnostics: [],
      error: "clipboard-failed" as const,
    };
  }
  if (text) {
    return await toRenderedClipboardPayload(text, defaultColor, renderText, context);
  }

  return {
    richCells: null,
    plainText: null,
    diagnostics: [],
  };
};
