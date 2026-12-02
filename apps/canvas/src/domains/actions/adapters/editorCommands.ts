import type { CanvasRuntime } from "@/domains/canvas/public";
import type { ClipboardCommandResult } from "@/domains/canvas/public";
import type { TextRendererMode } from "@/domains/document/public";
import type { ActionId, ActionSource } from "@/domains/actions/core/types";
import {
  shouldIgnoreEditorCommandByFocus,
} from "@/domains/actions/input-arbiter";
import { getFirstGrapheme } from "@/shared/utils/characters";
import {
  getStaticGridSelection,
  hasGridRangeSelection,
} from "@/domains/selection/public";

type EditorCommand = Extract<
  ActionId,
  "undo" | "redo" | "copy" | "copy-rich" | "copy-ansi" | "copy-markdown" | "cut" | "paste" | "fill-selection-char"
>;
type CommandSource = ActionSource;

type RunEditorCommandOptions = {
  source?: CommandSource;
  managedTextarea?: HTMLTextAreaElement | null;
  clipboardEvent?: ClipboardEvent;
  rendererMode?: TextRendererMode;
  fillChar?: string;
  onUndo?: () => boolean | void;
  onRedo?: () => boolean | void;
};

export const runEditorCommand = (
  canvas: Pick<CanvasRuntime, "commands" | "queries" | "getState">,
  command: EditorCommand,
  options: RunEditorCommandOptions = {}
): boolean | Promise<ClipboardCommandResult> => {
  const source = options.source ?? "global-hotkey";
  if (shouldIgnoreEditorCommandByFocus(source, options.managedTextarea)) return false;

  const state = canvas.getState();

  switch (command) {
    case "undo":
      return options.onUndo ? options.onUndo() !== false : canvas.commands.history.undo();
    case "redo":
      return options.onRedo ? options.onRedo() !== false : canvas.commands.history.redo();
    case "copy":
    case "copy-rich":
    case "copy-ansi":
    case "copy-markdown":
      if (!canvas.queries.canCopyOrCut()) return false;
      return canvas.commands.selection.copy({
        event: options.clipboardEvent,
        rich: command === "copy" || command === "copy-rich",
        ansi: command === "copy-ansi",
        markdown: command === "copy-markdown",
      });
    case "cut":
      if (!canvas.queries.canCopyOrCut()) return false;
      return canvas.commands.selection.cut({ event: options.clipboardEvent });
    case "paste":
      return canvas.commands.selection.paste({
        eventDataTransfer: options.clipboardEvent?.clipboardData || undefined,
        rendererMode: options.rendererMode,
      });
    case "fill-selection-char": {
      const fillChar = options.fillChar ? getFirstGrapheme(options.fillChar) : "";
      if (!fillChar) return false;
      if (
        state.interaction.staticGrid.mode === "text-edit"
        || !hasGridRangeSelection(getStaticGridSelection(state.interaction.staticGrid))
      ) return false;
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return false;
      canvas.commands.selection.fillWithChar(fillChar);
      return true;
    }
    default:
      return false;
  }
};
