import { captureSelectionSnapshot, renderSelectionSnapshot } from './snapshot.ts';
import { KeyEvent, type PasteEvent } from '@opentui/core';
import { connectBindings } from '@chardesk/editor-input';
import { createTerminalInput, hasTerminalKeyName, isTerminalTextKey } from '@chardesk/editor-input/terminal';
import type { TerminalClipboardAccess } from './clipboard.ts';
import type {
  EditorCommandResult,
  EditorCommandCompletion,
} from '@chardesk/editor-core/editor/types';
import { TerminalSettingsDialog } from './settingsDialog.ts';
import { TerminalContextMenu } from './contextMenu.ts';
import type { TerminalAction } from './shortcuts.ts';
import type { CanvasSurface } from './surface.ts';
import type { LocalSessions } from '@chardesk/local-runtime/sessions';
import type { TerminalWorkspace } from '@chardesk/local-runtime/workspace';
import { WorkspaceControls } from './workspaceControls.ts';
import { textAttributeNames } from '@chardesk/editor-core/selection/style';
import { navigationActions } from './navigation.ts';
import { TerminalInspector } from './inspector.ts';
import type { TerminalUpdates } from './updates.ts';
import { TerminalAgentsPanel } from './agentsPanel.ts';
import { withHistoryActor } from '@chardesk/local-runtime/canvasHistory';
import { TerminalActivityEffects } from './activityEffects.ts';
import { isApplicationCommand } from './inputContext.ts';

const unavailableClipboard: TerminalClipboardAccess = {
  canRead: () => false,
  read: async () => ({ error: 'clipboard-failed' }),
  write: async () => ({ status: 'unavailable' }),
};

function isUnmodifiedKey(key: KeyEvent, name: string) {
  return (
    key.name === name &&
    !key.ctrl &&
    !key.shift &&
    !key.meta &&
    !key.option &&
    !key.super &&
    !key.hyper
  );
}

export function attachControls(
  surface: CanvasSurface,
  quit: () => void,
  clipboard: TerminalClipboardAccess = unavailableClipboard,
  workspace?: TerminalWorkspace,
  sessions?: LocalSessions,
  updates?: TerminalUpdates
) {
  const { model, renderer, shortcuts } = surface;
  const clipboardPort = clipboard;
  const copy = surface.messages,
    editor = model.editor;
  const detachClipboard = model.configureClipboard(clipboardPort);
  const disposers: Array<() => void> = [];
  if (sessions && workspace) {
    const effects = new TerminalActivityEffects(surface, sessions.agents, () =>
      workspace.active ? sessions.forFile(workspace.active)?.id : undefined
    );
    surface.activityEffects = effects;
    disposers.push(() => {
      effects.dispose();
      surface.activityEffects = undefined;
    });
  }
  const settingsDialog = new TerminalSettingsDialog(surface, updates, clipboardPort);
  disposers.push(() => settingsDialog.dispose());
  if (updates) {
    let removeUpdate = () => {};
    const refreshUpdate = () => {
      removeUpdate();
      if (updates.state.latest && updates.state.available)
        removeUpdate = surface.viewStatus.set({
          id: 'updates',
          align: 'right',
          text: () => surface.t`Update available v${updates.state.latest}`,
          compactText: () => surface.t`Update v${updates.state.latest}`,
          onPick: () => {
            menu.close();
            inspector.blur();
            workspaceControls?.dismiss();
            settingsDialog.openUpdates();
          },
        });
    };
    const configure = () => updates.setAutomatic(surface.settings.values.autoCheckUpdates);
    disposers.push(updates.subscribe(refreshUpdate), surface.settings.subscribe(configure), () => {
      removeUpdate();
      updates.setAutomatic(false);
    });
    refreshUpdate();
    configure();
  }
  const menu = new TerminalContextMenu(surface);
  surface.contextMenu = menu;
  disposers.push(() => {
    menu.close();
    surface.contextMenu = null;
  });
  const inspector = new TerminalInspector(surface, clipboardPort);
  surface.inspector = inspector;
  disposers.push(() => {
    inspector.dispose();
    surface.inspector = null;
  });
  const workspaceControls = workspace
    ? new WorkspaceControls(
        surface,
        workspace,
        clipboardPort,
        () => {
          editor.commands.execute('terminal.quit', undefined, 'workspace');
        },
        sessions
      )
    : null;
  if (workspaceControls) disposers.push(() => workspaceControls.dispose());
  if (workspaceControls) {
    surface.onFeedbackAction = (notice) => {
      settingsDialog.close();
      menu.close();
      inspector.blur();
      if (notice.action) notice.action.run();
      else workspaceControls.showFeedback(notice);
    };
    disposers.push(() => {
      surface.onFeedbackAction = undefined;
    });
  }
  disposers.push(
    model.subscribe(() => {
      menu.validate();
      surface.requestRender();
    })
  );
  disposers.push(editor.keymap.subscribe(() => surface.requestRender()));
  let active = true,
    clipboardRequest = 0;
  let dockClosingKey: string | null = null;
  const dockActions = new Set(['dock-next', 'dock-previous', 'dock-activate']);
  const replayWorkspaceActions = new Set(['documents', 'timeline', 'replay-action', 'replay-go-live']);
  const dockKeys = new Set([...dockActions, 'escape', 'help', 'quit',
    ...(surface.replay ? replayWorkspaceActions : [])]);
  const timelineCommand = (id: string) =>
    surface.replay?.ownsInput() ? surface.replay.commands?.[id as TerminalAction] : undefined;
  const replayCommandFromCanvas = (id: string) => {
    if (surface.panel || surface.help || surface.contextMenu?.isOpen) return undefined;
    if (id === 'escape' || (id === 'dock-activate' && !surface.focusedDockControl &&
      !(surface.canvasEditable && surface.tool === 'edit')))
      return surface.replay?.commands?.[id];
  };
  const focusedCommand = (id: string) =>
    workspaceControls?.recordCommand(id) ?? timelineCommand(id) ?? replayCommandFromCanvas(id);
  const editOnly = () => surface.tool === 'edit';
  const canEdit = () => surface.canvasEditable;
  const canEditInPlace = () => canEdit() && editOnly();
  const panelActions = new Set(['copy', 'cut', 'paste', 'select-all']);
  const runInput = (run: () => void | EditorCommandResult) => {
    surface.activityEffects?.finishMutations();
    try {
      return run();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      surface.feedback.show(() => surface.t('Canvas limit'), 'warning', error.message);
      surface.requestRender();
      return { handled: true as const, status: 'rejected' as const, reason: 'operation-limit' };
    }
  };
  const emptyActions = new Set([
    ...dockActions,
    'help',
    'settings',
    'more',
    'quit',
    'open',
    'new',
    'documents',
    'timeline',
    'replay-action',
    'escape',
  ]);
  const bind = (
    id: string,
    keys: readonly string[],
    run: (() => void | EditorCommandResult) | undefined,
    enabled = () => true,
    repeatable = true
  ) => {
    const commandId = `terminal.${id}`;
    const application = isApplicationCommand(id);
    const available = () => {
      if (!surface.input.admit('command', id)) return false;
      if (focusedCommand(id)) return true;
      return run !== undefined && enabled() &&
        (application || surface.hasDocument || emptyActions.has(id) ||
          Boolean(surface.panel && panelActions.has(id)));
    };
    disposers.push(
      editor.commands.register('terminal', {
        id: commandId,
        canExecute: available,
        execute: () => {
          keymap.clearPendingSequence();
          const command = focusedCommand(id) ?? run;
          if (id !== 'playback') {
            menu.close();
            if (!dockActions.has(id) && id !== 'escape') surface.clearDockFocus();
          }
          return (command && runInput(command)) ?? { handled: true, status: 'succeeded' };
        },
      })
    );
    disposers.push(
      editor.keymap.register('terminal', {
        id: commandId,
        label: id === 'edit' && !canEdit() ? 'Select' : id === 'inspector' ? 'Style' :
          id === 'documents' && surface.replay ? 'Records' : id === 'replay-action' ? 'Action' : undefined,
        shortcuts: keys,
        target: { type: 'command', id: commandId },
        scope: application ? 'application' : 'canvas',
        repeat: repeatable ? 'allow' : 'ignore',
        when: available,
      })
    );
  };
  const action = (
    id: TerminalAction,
    run?: () => void | EditorCommandResult,
    enabled = () => true
  ) => bind(id, shortcuts[id].keys, run, enabled, shortcuts[id].repeatable);
  action(
    'feedback-details',
    () => {
      const notice = surface.footerNotice;
      if (notice) surface.onFeedbackAction?.(notice);
    },
    () => Boolean(surface.feedbackControl?.action)
  );
  for (const [id, direction] of [
    ['dock-next', 1],
    ['dock-previous', -1],
  ] as const)
    action(
      id,
      () => surface.moveDockFocus(direction),
      () => surface.focusableDockControls.length > 0
    );
  action(
    'dock-activate',
    () => surface.activateDock(),
    () => Boolean(surface.focusedDockControl)
  );
  const clipboardAction = (kind: 'copy' | 'cut' | 'paste', providedText?: string, format?: 'ansi' | 'markdown') => {
    if (inspector.clipboardAction(kind)) return;
    if (surface.panel) {
      workspaceControls?.clipboardAction(kind);
      return;
    }
    if (kind !== 'copy' && !canEdit()) return;
    surface.settleGesture();
    const request = ++clipboardRequest;
    let result: ReturnType<typeof model.commands.copy>;
    if (providedText !== undefined) result = model.commands.pasteProvided(providedText);
    else if (kind === 'copy') result = model.commands.copy({ ansi: format === 'ansi', markdown: format === 'markdown', rich: !format });
    else result = model.commands[kind]();
    if (result.status === 'pending') {
      surface.feedback.show(() => copy.clipboardWorking, 'progress');
      void result.completion
        .then((completion) => {
          if (!active || request !== clipboardRequest) return;
          const data = completion.succeeded ? completion.data : undefined;
          if (!completion.succeeded) {
            const failures: Record<string, string> = {
              'stale-target': copy.clipboardStale,
              'prepare-failed': copy.pasteFailed,
            };
            surface.feedback.show(failures[completion.reason] ?? copy.clipboardFailed, 'error');
          } else if (data?.status === 'dispatched')
            surface.feedback.show(
              () => (kind === 'cut' ? copy.cutDispatched : copy.copyDispatched),
              'warning',
              kind === 'cut' ? () => surface.t('Copy is unconfirmed; selection kept.') : undefined
            );
          else if (data?.status === 'noop') surface.feedback.show(() => copy.clipboardEmpty);
          else
            surface.feedback.show(
              () => copy[kind === 'copy' ? 'copied' : kind === 'cut' ? 'cut' : 'pasted']
            );
          if (data?.status === 'applied' && data.warning === 'plain-fallback')
            surface.feedback.show(() => surface.t('Pasted as text'), 'warning');
          const diagnostics = model.getSnapshot().pasteDiagnostics;
          if (kind === 'paste' && completion.succeeded && diagnostics.length)
            surface.feedback.show(
              () => surface.t('Pasted with warnings'),
              'warning',
              diagnostics.map((item) => item.message).join('\n')
            );
          surface.requestRender();
        })
        .catch(() => {
          if (active && request === clipboardRequest) {
            surface.feedback.show(() => copy.clipboardFailed, 'error');
            surface.requestRender();
          }
        });
    } else if (result.status === 'rejected')
      surface.feedback.show(() => copy.clipboardFailed, 'error');
  };
  action('settings', () => {
    inspector.blur();
    workspaceControls?.dismiss();
    settingsDialog.open();
  });
  action('more', () => menu.openMore(), () => surface.headerOverflow.length > 0);
  action('edit', () => surface.setTool('edit'));
  action('hand', () => surface.setTool('hand'));
  action('shape', () => surface.shape.toggle(), () => surface.editToolsAvailable);
  action('inspector', () => inspector.toggle(), () => surface.editToolsAvailable);
  if (surface.replay) {
    action('timeline', () => surface.replay?.toggleTimeline(), () => !surface.placement);
    action('replay-action', () => surface.replay?.commands?.['replay-action']?.(),
      () => Boolean(surface.replay?.commands?.['replay-action']));
    if (surface.replay.togglePlayback) action('playback', () => surface.replay?.togglePlayback?.());
    if (surface.replay.goLive) action('replay-go-live', () => surface.replay?.goLive?.()?.(),
      () => Boolean(surface.replay?.goLive?.()));
    for (const id of ['replay-speed', 'replay-calls', 'replay-previous-action',
      'replay-next-action', 'replay-start', 'replay-end', 'replay-timeline-help'] as const)
      action(id);
  }
  action(
    'context-menu',
    () => menu.open(),
    () => !surface.placement
  );
  for (const [id, dx, dy] of [
    ['pan-left', -1, 0],
    ['pan-right', 1, 0],
    ['pan-up', 0, -1],
    ['pan-down', 0, 1],
  ] as const) {
    action(id, () =>
      model.editor.transact(() => {
        surface.cancelGesture();
        model.pan(dx * surface.settings.values.panStep, dy * surface.settings.values.panStep);
      })
    );
  }

  action('minimap', () => {
    surface.cancelGesture();
    surface.minimapOpen = !surface.minimapOpen;
  });
  action('help', () => {
    surface.cancelGesture();
    surface.help = !surface.help;
  });
  action('view-shortcuts', () => {
    if (surface.help) {
      surface.help = false;
      return;
    }
    const openTimelineHelp = timelineCommand('replay-timeline-help');
    if (openTimelineHelp) return openTimelineHelp();
    settingsDialog.close();
    workspaceControls?.dismiss();
    inspector.blur();
    return editor.commands.execute('terminal.help', undefined, 'terminal-view');
  });
  disposers.push(
    surface.viewStatus.set({
      id: 'shortcuts',
      text: () => {
        const shortcut = surface.shortcuts['view-shortcuts'];
        return shortcut.keys.length
          ? surface.t`${shortcut.label} for shortcuts`
          : surface.t('Shortcuts');
      },
      compactText: () => surface.shortcuts['view-shortcuts'].label || surface.t('Shortcuts'),
      onPick: () =>
        editor.commands.execute('terminal.view-shortcuts', undefined, 'terminal-view-status'),
    })
  );
  action('quit', quit);
  const agentsPanel =
    sessions && workspace
      ? new TerminalAgentsPanel(
          surface,
          sessions.agents,
          () => (workspace.active ? sessions.forFile(workspace.active)?.id : undefined),
          () => {
            menu.close();
            settingsDialog.close();
            inspector.blur();
            workspaceControls?.dismiss();
          },
          clipboardPort,
          (canvasId, activityId) => {
            const version = sessions.content.history.versionForActivity(canvasId, activityId);
            return version && workspaceControls ? () => workspaceControls.history(version) : undefined;
          }
        )
      : undefined;
  if (agentsPanel) {
    disposers.push(() => agentsPanel.dispose());
    action('agents', () => agentsPanel.open());
  }
  if (surface.replay?.sessions && workspaceControls) {
    action('documents', () => {
      inspector.blur();
      settingsDialog.close();
      workspaceControls.documents();
    });
    action('record-archive');
  } else if (workspace && workspaceControls && !surface.replay) {
    surface.historyAvailable = !!sessions;
    action('history', () => workspaceControls.history(), () => !!workspace.active && !!sessions);
    for (const id of [
      'tools',
      'export',
      'sources',

      'navigation',
      'templates',
      'characters',
      'confirm-placement',
      'cancel-placement',
      'open',
      'new',
      'save-copy',
      'documents',
      'next-document',
      'previous-document',
      'search',
      'next-match',
      'anchors',
      'add-anchor',
      'close-document',
    ] as const)
      action(id, () => workspaceControls.action(id));
  }
  for (const attribute of textAttributeNames)
    action(
      `format-${attribute}`,
      () => {
        const style = model.selectionStyle;
        if (style.attributes)
          return model.commands.style({
            kind: 'attributes',
            attributes: { [attribute]: style.attributes[attribute] !== 'on' },
          });
      },
      () => surface.editToolsAvailable && Boolean(model.selectionStyle.attributes)
    );
  const cancelCanvas = () => {
    if (surface.clearDockFocus()) return true;
    if (surface.hasActiveGesture) {
      surface.cancelGesture();
      return true;
    }
    if (model.selection || model.inserting) {
      model.commands.escape();
      return true;
    }
    return false;
  };
  action(
    'escape',
    () => {
      if (!cancelCanvas() && editOnly()) surface.setTool('hand');
    }
  );
  for (const kind of ['copy', 'cut'] as const)
    action(
      kind,
      () => clipboardAction(kind),
      () => Boolean(inspector.colorInput || surface.panel || (kind === 'copy' ? model.canCopy : canEdit() && model.selection))
    );
  action(
    'paste',
    () => clipboardAction('paste'),
    () => Boolean(canEdit() || surface.panel) && clipboardPort.canRead?.() !== false
  );
  bind(
    'delete-selection',
    [],
    () => model.commands.erase(),
    () => canEdit() && Boolean(model.selection)
  );
  bind('copy-markdown', [], () => clipboardAction('copy', undefined, 'markdown'), () => model.canCopy);
  bind(
    'copy-ansi',
    [],
    () => clipboardAction('copy', undefined, 'ansi'),
    () => model.canCopy
  );
  bind(
    'snapshot-png',
    [],
    () => {
      surface.settleGesture();
      model.cancelPendingPaste();
      const request = ++clipboardRequest;
      const source = model.contentReadIdentity;
      const selection = JSON.stringify(model.getSnapshot().interaction);
      let appearanceRevision: number | null = null;
      const current = () =>
        active &&
        surface.input.admit('command', 'snapshot-png') &&
        request === clipboardRequest &&
        source === model.contentReadIdentity &&
        selection === JSON.stringify(model.getSnapshot().interaction) &&
        (appearanceRevision === null ||
          appearanceRevision === surface.appearance.getSnapshot().revision);
      surface.feedback.show(() => copy.clipboardWorking, 'progress');
      const completion: Promise<EditorCommandCompletion> = (async () => {
        let copying = false;
        try {
          const { revision, palette } = await surface.appearance.capturePngPalette();
          appearanceRevision = revision;
          if (!current()) throw new Error('stale-target');
          const snapshot = captureSelectionSnapshot(model, surface.contentReader, palette.resolveColor);
          const image = renderSelectionSnapshot(snapshot, palette);
          if (!current()) throw new Error('stale-target');
          copying = true;
          const result = await clipboardPort.writeImage!(image, current);
          if (!current()) throw new Error('stale-target');
          if (result.status !== 'written') throw new Error('clipboard-failed');
          surface.feedback.show(() => copy.pngCopied);
          surface.requestRender();
          return { succeeded: true, changed: false };
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'clipboard-failed';
          if (active && request === clipboardRequest) {
            const failures: Record<string, string> = {
              'stale-target': copy.clipboardStale,
              'image-too-large': copy.pngTooLarge,
            };
            surface.feedback.show(
              failures[reason] ?? (copying ? copy.clipboardFailed : copy.pngFailed),
              'error'
            );
            surface.requestRender();
          }
          return { succeeded: false, changed: false, reason };
        }
      })();
      return { handled: true, status: 'pending', completion };
    },
    () =>
      Boolean(
        model.selection && clipboardPort.writeImage && clipboardPort.canWriteImage?.() !== false
      )
  );
  action(
    'undo',
    () => {
      surface.cancelGesture();
      return withHistoryActor({ action: 'undo' }, () => model.commands.undo());
    },
    () => canEdit() && model.canUndo
  );
  action(
    'redo',
    () => {
      surface.cancelGesture();
      return withHistoryActor({ action: 'redo' }, () => model.commands.redo());
    },
    () => canEdit() && model.canRedo
  );
  action(
    'select-all',
    () => {
      if (inspector.clipboardAction('select-all')) return;
      if (surface.panel) {
        workspaceControls?.clipboardAction('select-all');
        return;
      }
      surface.cancelGesture();
      return model.commands.selectAll();
    },
    () => Boolean(inspector.colorInput || surface.panel || model.plane.getContentBounds())
  );
  for (const entry of navigationActions(model))
    action(entry.id, entry.run, () => !surface.placement);
  action('delete', () => model.commands.erase(), canEditInPlace);
  action('backspace', () => model.commands.deleteBackward(), canEditInPlace);
  bind(
    'newline',
    ['Enter'],
    () => model.commands.insert('\n'),
    () => canEditInPlace() && !surface.focusedDockControl
  );
  for (const [name, x, y] of [
    ['Left', -1, 0],
    ['Right', 1, 0],
    ['Up', 0, -1],
    ['Down', 0, 1],
  ] as const) {
    action(
      name,
      () => {
        surface.settleGesture();
        return model.commands.navigate(x, y);
      },
      editOnly
    );
    action(
      `extend-${name}`,
      () => {
        surface.settleGesture();
        return model.commands.navigate(x, y, true);
      },
      editOnly
    );
    bind(
      `move-${name}`,
      [`Ctrl+${name}`],
      () => {
        surface.settleGesture();
        return model.commands.moveSelection(x, y);
      },
      canEditInPlace
    );
  }
  editor.keymap.hydrateUserBindings(surface.settings.keybindings);
  disposers.push(
    editor.keymap.subscribe(() => surface.settings.setKeybindings(editor.keymap.getUserBindings()))
  );
  const inputHost = createTerminalInput(renderer);
  const keymap = inputHost.keymap;
  const targetKey = () => JSON.stringify([model.documents.getActiveAddress(), model.currentTool]);
  let target = targetKey();
  disposers.push(
    model.subscribe(() => {
      const next = targetKey();
      if (next !== target) {
        target = next;
        keymap.clearPendingSequence();
        surface.clearDockFocus();
      }
    })
  );
  const handCanvasHasFocus = () =>
    surface.tool === 'hand' &&
    !surface.panel &&
    !surface.placement &&
    !menu.isOpen &&
    !surface.input.dockFocus &&
    !surface.input.focusOwner &&
    !surface.hasActiveGesture;
  const replayCanvasHasTextFocus = () =>
    canEditInPlace() && surface.hasDocument &&
    !surface.panel && !surface.help && !surface.placement && !menu.isOpen &&
    !surface.focusedDockControl && !surface.input.focusOwner &&
    !surface.replay?.ownsInput();
  const insertKeyText = (key: KeyEvent) => {
    surface.settleGesture();
    runInput(() => model.commands.insert(key.sequence));
    surface.requestRender();
  };
  const acceptsDefaultKey = (binding: { id: string; userDefined?: boolean }, key: KeyEvent) =>
    binding.userDefined ||
    !(
      (binding.id === 'terminal.edit' && isUnmodifiedKey(key, 'i')) ||
      (binding.id === 'terminal.quit' && isUnmodifiedKey(key, 'q'))
    ) ||
    (handCanvasHasFocus() && !surface.replay?.ownsInput());
  const showQuitShortcut = () => {
    const shortcut = surface.shortcuts.quit;
    if (shortcut.keys.length) {
      const label = shortcut.keys.includes('Ctrl+Q') ? 'Ctrl+Q' : shortcut.label;
      surface.feedback.show(() => surface.t`${label} to quit`);
    }
  };
  const routeKey = (event: KeyEvent, consume: () => void, named: boolean) => {
    if (surface.replay && (event.defaultPrevented || surface.replay.ownsInput())) return;
    surface.activityEffects?.finishMutations();
    if (surface.inputModifiers.observeKey(event, surface.inputPolicy)) {
      consume();
      return;
    }
    const binding = named ? bindings.resolveEvent(event) : undefined;
    const unboundCtrlC =
      !binding &&
      event.ctrl &&
      event.name === 'c' &&
      !event.shift &&
      !event.meta &&
      !event.option &&
      !event.super &&
      !event.hyper &&
      !surface.closing &&
      !settingsDialog.recordingShortcut;
    const interrupt = unboundCtrlC && surface.platform === 'darwin';
    if (event.eventType === 'repeat' && (interrupt || isUnmodifiedKey(event, 'escape'))) {
      consume();
      return;
    }
    const key = interrupt ? new KeyEvent({ ...event, name: 'escape', ctrl: false }) : event;
    if (binding?.id !== 'terminal.quit' && surface.historyKey(key.name)) {
      consume();
      return;
    }
    if (key.eventType === 'repeat' && key.name === dockClosingKey) {
      consume();
      return;
    }
    dockClosingKey = null;
    if (unboundCtrlC) keymap.clearPendingSequence();
    if (unboundCtrlC && !interrupt && surface.shortcuts.quit.keys.length) {
      showQuitShortcut();
      consume();
      return;
    }
    if (!surface.input.admit('key', binding?.id.replace(/^terminal\./, '') ?? key.name)) {
      consume();
      return;
    }
    if (binding?.scope === 'application') return;
    if (menu.key(key)) {
      consume();
      return;
    }
    if (binding && workspaceControls?.recordCommand(binding.id.slice('terminal.'.length))) return;
    if (agentsPanel?.key(key) || settingsDialog.key(key)) {
      consume();
      return;
    }
    if (surface.help) {
      if (binding?.id === 'terminal.help') return;
      surface.shortcutsDialog.key(key);
      consume();
      return;
    }
    if (inspector.key(key, binding?.id.replace(/^terminal\./, '')) || surface.shape.key(key)) {
      consume();
      return;
    }
    if (interrupt) {
      if (!workspaceControls?.key(key) && !cancelCanvas()) showQuitShortcut();
      consume();
      return;
    }
    if (!surface.panel && !surface.help) {
      const id = binding?.id.replace(/^terminal\./, '');
      if (surface.focusedDockControl) {
        if (id && dockKeys.has(id)) return;
        consume();
        return;
      }
      if (id && dockActions.has(id)) return;
    }
    if (
      surface.panel &&
      binding?.id.startsWith('terminal.') &&
      panelActions.has(binding.id.slice('terminal.'.length))
    )
      return;
    if (workspaceControls?.key(key)) {
      consume();
      return;
    }
  };
  const detachIntercept = keymap.intercept('key', ({ event, consume }) => {
    if (surface.replay && !event.defaultPrevented && replayCanvasHasTextFocus() &&
        surface.input.admit('command', 'type') && !event.option && !event.hyper && isTerminalTextKey(event)) {
      surface.inputModifiers.observeKey(event, surface.inputPolicy);
      keymap.clearPendingSequence();
      consume();
      insertKeyText(event);
      return;
    }
    routeKey(event, consume, true);
  });
  const bindings = connectBindings(keymap, editor.keymap, {
    context: () => ({
      state: model.getSnapshot(),
      targetKind: 'canvas-surface' as const,
      phase: 'keydown' as const,
    }),
    acceptsEvent: (binding, key) => {
      if (!acceptsDefaultKey(binding, key)) return false;
      if (!surface.replay) return true;
      if (key.defaultPrevented) return false;
      const id = binding.id.slice('terminal.'.length);
      if (id === 'dock-activate' && isUnmodifiedKey(key, 'space') &&
          (surface.replay.ownsInput() || workspaceControls?.recordCommand(id) || replayCommandFromCanvas(id))) return false;
      return !surface.replay.ownsInput() || binding.scope === 'application' ||
        replayWorkspaceActions.has(id) || Boolean(timelineCommand(id));
    },
    repeat: (key) => key.eventType === 'repeat',
    execute: (binding, key) => {
      if (key.eventType === 'repeat' &&
          (binding.id === 'terminal.delete' || binding.id === 'terminal.backspace') &&
          workspaceControls?.recordCommand(binding.id.slice('terminal.'.length))) return true;
      if (
        surface.focusedDockControl &&
        (binding.id === 'terminal.dock-activate' || binding.id === 'terminal.escape')
      )
        dockClosingKey = key.name;
      if (binding.target.type === 'command') {
        const result = editor.commands.execute(binding.target.id, undefined, 'terminal-keyboard');
        surface.requestRender();
        return result.handled;
      }
      return model.setTool(binding.target.id);
    },
  });
  const keypress = (key: KeyEvent) => {
    if (surface.replay && (key.defaultPrevented || surface.replay.ownsInput())) return;
    if (!hasTerminalKeyName(key)) {
      routeKey(key, () => {
        key.preventDefault();
        key.stopPropagation();
      }, false);
      if (key.propagationStopped) return;
    }
    if (!surface.input.admit('key', key.name)) return;
    if (key.eventType === 'release') return;
    key.preventDefault();
    if (
      surface.input.admit('command', 'type') &&
      !surface.focusedDockControl &&
      surface.hasDocument &&
      canEditInPlace() &&
      isTerminalTextKey(key)
    ) insertKeyText(key);
    else surface.requestRender();
  };
  const paste = (event: PasteEvent) => {
    if (surface.replay?.ownsInput()) return;
    event.preventDefault();
    if (surface.viewingHistory) return;
    surface.activityEffects?.finishMutations();
    if (!surface.input.admit('paste')) return;
    menu.validate();
    const text = new TextDecoder().decode(event.bytes);
    if (settingsDialog.isOpen) {
      settingsDialog.paste(text);
      return;
    }
    if (inspector.paste(text) || workspaceControls?.paste(text)) return;
    if (!surface.hasDocument) return;
    clipboardAction('paste', text);
    surface.requestRender();
  };
  const keyrelease = (key: KeyEvent) => {
    surface.inputModifiers.observeKey(key, surface.inputPolicy);
  };
  const cancelGesture = () => {
    menu.close();
    inspector.blur();
    surface.clearDockFocus();
    surface.inputModifiers.clear();
    surface.cancelGesture();
  };
  renderer.keyInput.on('keypress', keypress);
  renderer.keyInput.on('keyrelease', keyrelease);
  renderer.keyInput.on('paste', paste);
  renderer.on('blur', cancelGesture);
  renderer.on('focus', cancelGesture);
  renderer.on('resize', cancelGesture);
  return () => {
    active = false;
    surface.dismissHistory();
    detachIntercept();
    bindings.dispose();
    inputHost.dispose();
    surface.clearDockFocus();
    surface.inputModifiers.clear();
    detachClipboard();
    surface.cancelGesture();
    disposers.reverse().forEach((dispose) => dispose());
    renderer.keyInput.off('keypress', keypress);
    renderer.keyInput.off('keyrelease', keyrelease);
    renderer.keyInput.off('paste', paste);
    renderer.off('blur', cancelGesture);
    renderer.off('focus', cancelGesture);
    renderer.off('resize', cancelGesture);
  };
}
