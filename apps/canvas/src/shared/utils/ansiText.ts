import { parseCharDeskText } from "@chardesk/protocol";
import type { GridCell } from "@/shared/types";

const DEFAULT_ANSI_TEXT_COLOR = "#ffffff";

type AnsiTextCell = GridCell & {
  x: number;
  y: number;
};

export const parsePlainTextCells = (
  input: string,
  defaultColor = DEFAULT_ANSI_TEXT_COLOR
): AnsiTextCell[] => {
  if (!input) return [];
  const parsed = parseCharDeskText(input, {
    syntax: "plain",
    defaultStyle: { color: defaultColor },
  });
  return parsed.cells.map((cell) => ({
    x: cell.x,
    y: cell.y,
    char: cell.text,
    color: cell.color ?? defaultColor,
  }));
};
