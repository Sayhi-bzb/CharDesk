import { COLOR_PRIMARY_TEXT } from './constants.js';
import type { GridCell } from './types.js';

export const isDefaultArtifactForeground = (
  style: Readonly<Pick<GridCell, 'color' | 'bgColor' | 'foregroundMode'>>
) => style.foregroundMode
  ? style.foregroundMode === 'theme'
  : style.color.toLowerCase() === COLOR_PRIMARY_TEXT.toLowerCase() && style.bgColor === undefined;

export type ArtifactCellStyle = Readonly<Pick<GridCell,
  'color' | 'bgColor' | 'foregroundMode' | 'foregroundRef' | 'backgroundRef'>>;
export type ArtifactColorResolver = (reference: string, channel: 'foreground' | 'background') =>
  string | null | undefined;
export type ArtifactColorPalette = Readonly<{
  color: string;
  background: string;
  resolveColor?: ArtifactColorResolver;
}>;

export const projectArtifactColors = (
  style: ArtifactCellStyle,
  resolveColor?: ArtifactColorResolver
): { color?: string; bgColor?: string } => {
  const foreground = style.foregroundRef && resolveColor?.(style.foregroundRef, 'foreground');
  const background = style.backgroundRef && resolveColor?.(style.backgroundRef, 'background');
  const inheritsForeground = isDefaultArtifactForeground(style) ||
    (style.foregroundRef === 'role:foreground' && style.foregroundMode !== 'fixed');
  const color = foreground === null ? undefined : foreground ?? (inheritsForeground ? undefined : style.color);
  const bgColor = background === null ? undefined : background || style.bgColor;
  return { ...(color ? { color } : {}), ...(bgColor ? { bgColor } : {}) };
};
