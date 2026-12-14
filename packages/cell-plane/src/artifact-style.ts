import { COLOR_PRIMARY_TEXT } from './constants.js';
import type { GridCell } from './types.js';

export const isDefaultArtifactForeground = (
  style: Readonly<Pick<GridCell, 'color' | 'bgColor' | 'foregroundMode'>>
) => style.foregroundMode
  ? style.foregroundMode === 'theme'
  : style.color.toLowerCase() === COLOR_PRIMARY_TEXT.toLowerCase() && style.bgColor === undefined;

export type ArtifactCellStyle = Readonly<Pick<GridCell,
  'color' | 'bgColor' | 'foregroundMode' | 'foregroundRef' | 'backgroundRef' | 'attrs'>>;
export type ArtifactColorResolver = (reference: string, channel: 'foreground' | 'background') =>
  string | null | undefined;
export type ArtifactColorPalette = Readonly<{
  color: string;
  background: string;
  resolveColor?: ArtifactColorResolver;
}>;

export const artifactForegroundReference = (style: ArtifactCellStyle) => {
  if (style.foregroundMode === 'fixed') return undefined;
  const ref = style.foregroundRef;
  if (ref && ref !== 'role:foreground' && ref !== 'role:strong' && ref !== 'role:emphasis') return ref;
  if (!ref && (!style.attrs || !isDefaultArtifactForeground(style))) return undefined;
  if (style.attrs?.bold) return 'role:strong';
  if (style.attrs?.italic) return 'role:emphasis';
  return ref ? 'role:foreground' : undefined;
};

export const projectArtifactColors = (
  style: ArtifactCellStyle,
  resolveColor?: ArtifactColorResolver
): { color?: string; bgColor?: string } => {
  const reference = artifactForegroundReference(style);
  const foreground = reference && resolveColor?.(reference, 'foreground');
  const background = style.backgroundRef && resolveColor?.(style.backgroundRef, 'background');
  const inheritsForeground = isDefaultArtifactForeground(style) || reference === 'role:foreground' ||
    (reference !== undefined && reference !== style.foregroundRef);
  const color = foreground === null ? undefined : foreground ?? (inheritsForeground ? undefined : style.color);
  const bgColor = background === null ? undefined : background || style.bgColor;
  return { ...(color ? { color } : {}), ...(bgColor ? { bgColor } : {}) };
};
