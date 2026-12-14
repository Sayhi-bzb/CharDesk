import { projectArtifactColors } from '@chardesk/cell-plane/artifact-style';
import { createTextAttributes, RGBA, type TextChunk } from '@opentui/core';
import { nativeMarkdownForeground, type TerminalAppearanceSnapshot } from '../../packages/terminal/src/appearance.ts';
import type { ReplayDetailRow } from './replay-details.ts';

export function replayPreviewChunks(preview: NonNullable<ReplayDetailRow['preview']>, appearance: TerminalAppearanceSnapshot): TextChunk[] {
  return preview.map(({ text, cell }) => {
    if (!cell) return { __isChunk: true, text, fg: appearance.colors.foreground };
    const { color, bgColor } = projectArtifactColors(cell, appearance.resolveColor);
    const foreground = appearance.colors.foreground;
    return {
      __isChunk: true, text,
      fg: color ? RGBA.fromHex(color)
        : appearance.inheritsMarkdownColors ? nativeMarkdownForeground(cell.foregroundRef, foreground) : foreground,
      bg: bgColor ? RGBA.fromHex(bgColor) : cell.attrs?.inverse ? appearance.colors.background : undefined,
      attributes: createTextAttributes({ ...cell.attrs, strikethrough: cell.attrs?.strike }),
    };
  });
}
