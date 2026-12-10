import type { CanvasInteractionState } from '@/domains/editor/public';
import { isPrimaryDragState } from '@/domains/editor/public';
import {
  executeDragEndCommitDecision,
  executeSelectionCommitDecision,
  type DragEndCommitExecutor,
  type SelectionCommitExecutor,
} from '../commit/commitExecution';
import { resolveDragEndCommitDecision } from '../commit/commitInteraction';
import type { SelectionCommitDecision } from '@chardesk/editor-core/interaction/selectionCommit';
import type { SelectionPreviewController } from '../preview/selectionPreviewController';

type PrimaryDragEndExecutor = DragEndCommitExecutor & {
  commitSelection: (decision: SelectionCommitDecision) => void;
  resetDragState: () => void;
};

export const createPrimaryDragEndExecutor = ({
  selectionPreview,
  fillArea,
  setStaticGridActiveCell,
  setStaticGridSelectionRange,
  appendStaticGridSelectionRange,
  clearSelections,
  commitScratch,
  forceHistorySave,
  resetDragState,
}: {
  selectionPreview: SelectionPreviewController;
  fillArea: SelectionCommitExecutor['fillArea'];
  setStaticGridActiveCell: SelectionCommitExecutor['setStaticGridActiveCell'];
  setStaticGridSelectionRange: SelectionCommitExecutor['setStaticGridSelectionRange'];
  appendStaticGridSelectionRange: SelectionCommitExecutor['appendStaticGridSelectionRange'];
  clearSelections: SelectionCommitExecutor['clearSelections'];
  commitScratch: DragEndCommitExecutor['commitScratch'];
  forceHistorySave: DragEndCommitExecutor['forceHistorySave'];
  resetDragState: () => void;
}): PrimaryDragEndExecutor => ({
  commitSelection: (decision) => {
    executeSelectionCommitDecision(decision, {
      fillArea,
      setStaticGridActiveCell,
      setStaticGridSelectionRange,
      appendStaticGridSelectionRange,
      clearSelections,
      clearSelectionPreview: () => selectionPreview.set(null, { immediate: true }),
    });
    resetDragState();
  },
  commitScratch,
  forceHistorySave,
  resetDragState,
});

export const createPrimaryDragEndHandler =
  (executor: PrimaryDragEndExecutor) =>
  ({ state }: { state: CanvasInteractionState }) => {
    if (!isPrimaryDragState(state)) return false;
    executeDragEndCommitDecision(resolveDragEndCommitDecision({ state }), executor);
    executor.resetDragState();
    return true;
  };
