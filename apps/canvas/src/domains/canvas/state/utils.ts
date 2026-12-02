import type { GridCell } from "@/shared/types";
import { writeStyledCell } from "@/shared/utils/grid-ops";
import { styleStateToCell, type AnsiStyleState } from "@/shared/utils/ansi";
import { createPointGridReader, resolveGridSlot } from "@/shared/utils/grid-occupancy";

type CellWriteOptions = {
  preserveTargetBackground?: boolean;
  foregroundMode?: GridCell['foregroundMode'];
};

type GridWriter = {
  set(key: string, value: GridCell): void;
  delete(key: string): void;
  get(key: string): GridCell | undefined;
};

export const placeStyledCellInYMap = (
  targetGrid: GridWriter,
  x: number,
  y: number,
  char: string,
  style: AnsiStyleState,
  options?: CellWriteOptions
) => {
  const target = options?.preserveTargetBackground
    ? resolveGridSlot(createPointGridReader(targetGrid), { x, y })?.cell
    : undefined;
  const nextStyle =
    style.bgColor === undefined && style.backgroundRef === undefined && target
      ? { ...style, bgColor: target.bgColor, backgroundRef: target.backgroundRef }
      : style;
  writeStyledCell(targetGrid, x, y, styleStateToCell(char, nextStyle));
};

export const placeCharInYMap = (
  targetGrid: GridWriter,
  x: number,
  y: number,
  char: string,
  color: string,
  options?: CellWriteOptions
) => {
  placeStyledCellInYMap(targetGrid, x, y, char, { color, foregroundMode: options?.foregroundMode }, options);
};
