export type CharDeskTextAttributes = {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  inverse?: true;
};

export type CharDeskTextStyle = {
  color?: string;
  foregroundRef?: string;
  backgroundRef?: string;
  bgColor?: string;
  attrs?: CharDeskTextAttributes;
};

export type CharDeskTextRun = CharDeskTextStyle & {
  text: string;
  href?: string;
};

export type CharDeskAnsiEvidence = "none" | "ambiguous" | "explicit";

export type DecodedCharDeskTextRuns = {
  source: string;
  text: string;
  runs: CharDeskTextRun[];
  hasAnsi: boolean;
  ansiEvidence: CharDeskAnsiEvidence;
  diagnostics: CharDeskTextDiagnostic[];
};

export type LayoutCharDeskTextRunsOptions = {
  defaultStyle?: CharDeskTextStyle;
  tabSize?: number;
};

export type CharDeskTextCell = CharDeskTextStyle & {
  x: number;
  y: number;
  width: 1 | 2;
  text: string;
  href?: string;
};

export type CharDeskTextSpan = CharDeskTextStyle & {
  x: number;
  width: number;
  text: string;
  href?: string;
};

export type CharDeskTextRow = {
  y: number;
  spans: CharDeskTextSpan[];
};

export type CharDeskTextDiagnosticCode =
  | "malformed-ansi"
  | "unsupported-control"
  | "unsupported-sgr";

export type CharDeskTextDiagnostic = {
  code: CharDeskTextDiagnosticCode;
  offset: number;
  length: number;
  message: string;
};

export type CharDeskTextSyntax = "auto" | "plain" | "ansi";

export type ParseCharDeskTextOptions = {
  syntax?: CharDeskTextSyntax;
  defaultStyle?: CharDeskTextStyle;
  tabSize?: number;
};

export type ParsedCharDeskText = {
  version: 1;
  source: string;
  plainText: string;
  width: number;
  height: number;
  cells: CharDeskTextCell[];
  hasAnsi: boolean;
  ansiEvidence: CharDeskAnsiEvidence;
  diagnostics: CharDeskTextDiagnostic[];
};

export type ParsedCharDeskTextRows = Omit<ParsedCharDeskText, "cells"> & {
  rows: CharDeskTextRow[];
};

export type CharDeskGeometryCell = Pick<
  CharDeskTextCell,
  "x" | "y" | "width" | "text"
>;

export type CharDeskGeometrySnapshot = {
  version: 1;
  plainText: string;
  width: number;
  height: number;
  cells: CharDeskGeometryCell[];
  signature: string;
  hasAnsi: boolean;
  diagnostics: CharDeskTextDiagnostic[];
};

export type CharDeskGeometryMismatch = {
  code: "plain-text" | "dimensions" | "cell-count" | "cell";
  message: string;
  offset?: number;
  cellIndex?: number;
  expected?: CharDeskGeometryCell;
  actual?: CharDeskGeometryCell;
};

export type CharDeskGeometryComparison = {
  matches: boolean;
  expected: CharDeskGeometrySnapshot;
  actual: CharDeskGeometrySnapshot;
  mismatch?: CharDeskGeometryMismatch;
};

export type CompareCharDeskGeometryOptions = {
  syntax?: CharDeskTextSyntax;
  tabSize?: number;
};
