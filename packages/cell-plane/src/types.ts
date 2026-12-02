import type { CellSource } from '@chardesk/cell-core';

export interface Point {
  x: number;
  y: number;
}

export type ForegroundMode = 'theme' | 'fixed';

export interface GridCell {
  char: string;
  color: string;
  foregroundMode?: ForegroundMode;
  foregroundRef?: string;
  backgroundRef?: string;
  bgColor?: string;
  attrs?: TextAttributes;
  href?: string;
}

export interface GridPoint extends Point {
  char: string;
  color?: string;
  foregroundMode?: ForegroundMode;
  foregroundRef?: string;
  backgroundRef?: string;
  bgColor?: string;
  attrs?: TextAttributes;
  href?: string;
}

export interface SelectionArea {
  start: Point;
  end: Point;
}

export type GridMap = Map<string, GridCell>;

export type GridCellSource = CellSource<GridCell>;

export interface NodeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextAttributes {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  inverse?: true;
}
