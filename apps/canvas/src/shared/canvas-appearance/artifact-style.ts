import { projectArtifactColors, type ArtifactCellStyle, type ArtifactColorPalette } from '@chardesk/cell-plane/artifact-style';
export { isDefaultArtifactForeground } from '@chardesk/cell-plane/artifact-style';
import { BACKGROUND_COLOR, COLOR_PRIMARY_TEXT, GRID_COLOR } from '@/shared/lib/constants';

export type CanvasArtifactPalette = Readonly<ArtifactColorPalette & { grid: string }>;

export const DEFAULT_ARTIFACT_CANVAS_PALETTE: CanvasArtifactPalette = Object.freeze({
  color: COLOR_PRIMARY_TEXT,
  background: BACKGROUND_COLOR,
  grid: GRID_COLOR,
});

export const projectArtifactCellStyle = (
  style: ArtifactCellStyle,
  palette: ArtifactColorPalette
): { color: string; bgColor?: string } => ({
  color: palette.color,
  ...projectArtifactColors(style, palette.resolveColor),
});
