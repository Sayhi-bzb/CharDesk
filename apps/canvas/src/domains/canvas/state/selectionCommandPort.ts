import type { Point } from "@/shared/types";
import type { TextRendererMode } from "@/domains/document/public";
import type { CanvasInteractionUpdate } from "./canvasInteractionState";
import type {
  CanvasState,
  ClipboardCommandResult,
} from "./interfaces";
import type {
  RichTextCell,
  RichTextRow,
  TextPasteOptions,
} from "./textCommandTypes";

export type SelectionMutationPort = {
  transact: <Result>(fn: () => Result) => Result;
  deleteSelection: () => void;
  erasePoints: (points: Point[], shouldSaveHistory?: boolean) => void;
  pasteRichData: (
    cells: RichTextCell[],
    startPos?: Point,
    options?: TextPasteOptions
  ) => void;
  pasteRichRows: (
    rows: readonly RichTextRow[],
    startPos?: Point,
    options?: TextPasteOptions
  ) => void;
  updateInteraction: (update: CanvasInteractionUpdate) => void;
};

export type SelectionCommands = {
  canCopyOrCut: () => boolean;
  copySelection: (options?: {
    rich?: boolean;
    ansi?: boolean;
    markdown?: boolean;
    event?: ClipboardEvent;
  }) => Promise<ClipboardCommandResult>;
  cutSelection: (options?: {
    event?: ClipboardEvent;
  }) => Promise<ClipboardCommandResult>;
  pasteFromClipboard: (options?: {
    eventDataTransfer?: DataTransfer;
    rendererMode?: TextRendererMode;
  }) => Promise<ClipboardCommandResult>;
  copySelectionAsPng: (withGrid: boolean) => Promise<void>;
};

export type SelectionCommandContext = {
  isActive?: () => boolean;
  getState: () => CanvasState;
  getMarkdownBlocks?: () => readonly import('@chardesk/editor-core/markdownBlocks').MarkdownBlock[];
  mutations: SelectionMutationPort;
};

export type SelectionCommandFactory = (
  context: SelectionCommandContext
) => SelectionCommands;
