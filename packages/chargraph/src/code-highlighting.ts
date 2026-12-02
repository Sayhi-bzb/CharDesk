import type { BundledLanguage, ThemeRegistrationAny, BundledTheme, SpecialTheme } from "shiki";
import { isColorReference } from "@chardesk/protocol";
import { createCharGraphFragment } from "./fragments.js";
import type { CharGraphFragment } from "./model.js";

export async function highlightCode(
  source: string,
  language: string,
  theme: BundledTheme | SpecialTheme | ThemeRegistrationAny = "github-light",
  sourceOffset = 0,
  trackStyles = false
): Promise<CharGraphFragment[]> {
  const { codeToTokens } = await import("shiki");
  const highlighted = await codeToTokens(source, {
    lang: language as BundledLanguage, theme,
    ...(trackStyles ? { includeExplanation: "scopeName" } : {}),
  });
  const output: CharGraphFragment[] = [];
  let offset = sourceOffset;
  highlighted.tokens.forEach((line, lineIndex) => {
    for (const part of line) {
      const flags = Math.max(0, part.fontStyle ?? 0);
      const segments = part.explanation?.length ? part.explanation : [{ content: part.content, scopes: [] }];
      for (const { content, scopes } of segments) {
        const reference = `scope:${scopes.map(({ scopeName }) => scopeName).join(" ")}`;
        output.push(createCharGraphFragment(content, {
          color: part.color ?? highlighted.fg,
          ...(isColorReference(reference) ? { foregroundRef: reference } : {}),
          ...(flags ? { attrs: {
            ...(flags & 1 ? { italic: true } : {}),
            ...(flags & 2 ? { bold: true } : {}),
            ...(flags & 4 ? { underline: true } : {}),
          } } : {}),
        }, { from: offset, to: offset + content.length }));
        offset += content.length;
      }
    }
    if (lineIndex < highlighted.tokens.length - 1) {
      output.push(createCharGraphFragment("\n", {}, { from: offset, to: offset + 1 }));
      offset++;
    }
  });
  return output;
}
