export type TerminalAction =
  | 'dock-next'
  | 'dock-previous'
  | 'dock-activate'
  | 'confirm-placement'
  | 'cancel-placement'
  | 'characters'
  | 'templates'
  | 'tools'
  | 'edit'
  | 'hand'
  | 'minimap'
  | 'help'
  | 'view-shortcuts'
  | 'feedback-details'
  | 'settings'
  | 'more'
  | 'export'
  | 'sources'
  | 'inspector'
  | 'shape'
  | 'timeline'
  | 'replay-action'
  | 'playback'
  | 'replay-speed'
  | 'replay-calls'
  | 'replay-previous-action'
  | 'replay-next-action'
  | 'replay-start'
  | 'replay-end'
  | 'replay-timeline-help'
  | 'replay-go-live'
  | 'record-archive'
  | 'escape'
  | 'delete'
  | 'backspace'
  | 'Left'
  | 'Right'
  | 'Up'
  | 'Down'
  | 'extend-Left'
  | 'extend-Right'
  | 'extend-Up'
  | 'extend-Down'
  | 'navigation'
  | 'select-row'
  | 'select-column'
  | 'edge-left'
  | 'edge-right'
  | 'edge-start'
  | 'edge-end'
  | 'extend-edge-left'
  | 'extend-edge-right'
  | 'extend-edge-start'
  | 'extend-edge-end'
  | 'page-up'
  | 'page-down'
  | 'extend-page-up'
  | 'extend-page-down'
  | 'boundary-left'
  | 'boundary-right'
  | 'boundary-up'
  | 'boundary-down'
  | 'extend-boundary-left'
  | 'extend-boundary-right'
  | 'extend-boundary-up'
  | 'extend-boundary-down'
  | 'format-bold'
  | 'format-italic'
  | 'format-underline'
  | 'format-strike'
  | 'format-inverse'
  | 'context-menu'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'undo'
  | 'redo'
  | 'select-all'
  | 'save-copy'
  | 'open'
  | 'new'
  | 'documents'
  | 'agents'
  | 'history'
  | 'next-document'
  | 'previous-document'
  | 'search'
  | 'next-match'
  | 'anchors'
  | 'add-anchor'
  | 'close-document'
  | 'quit'
  | 'focus'
  | 'origin'
  | 'pan-left'
  | 'pan-right'
  | 'pan-up'
  | 'pan-down';
export type TerminalShortcut = { keys: readonly string[]; label: string; repeatable: boolean };
import { messages } from './copy.ts';
import type { TerminalInputPolicy } from './terminalPolicy.ts';

export function createTerminalShortcuts(platform: NodeJS.Platform, policy?: TerminalInputPolicy, replay = false) {
  const mac = platform === 'darwin';
  const key = (keys: string[], label = keys.join(' / '), repeatable = false): TerminalShortcut => ({
    keys,
    label,
    repeatable,
  });
  const primary = (letter: string, repeatable = false) =>
    key(
      mac ? [`Meta+${letter}`] : [`Ctrl+${letter}`],
      mac ? `⌘${letter}` : `Ctrl+${letter}`,
      repeatable
    );
  return {
    'dock-next': key(['Tab'], 'Tab', true),
    'dock-previous': key(['Shift+Tab'], 'Shift+Tab', true),
    'dock-activate': key(['Enter', 'Space'], replay ? 'Enter' : undefined),
    edit: key(['i']),
    tools: key(['Shift+F2']),
    shape: key([]),
    timeline: key(replay ? ['t'] : []),
    'replay-action': key([]),
    playback: key(['Ctrl+Shift+Space', 'Ctrl+P'], 'Ctrl+Shift+Space / Ctrl+P'),
    'replay-speed': key(['s']),
    'replay-calls': key(['c']),
    'replay-previous-action': key(['[']),
    'replay-next-action': key([']']),
    'replay-start': key(replay ? ['Home'] : []),
    'replay-end': key(replay ? ['End'] : []),
    'replay-timeline-help': key(['Shift+/'], '?'),
    'replay-go-live': key(['g']),
    'record-archive': key(['F4']),
    escape: key(['Escape'], 'Esc'),
    delete: key(['Delete'], 'Del', true),
    backspace: key(['Backspace'], mac ? '⌫' : 'Backspace', true),
    Left: key(['Left'], '←', true),
    Right: key(['Right'], '→', true),
    Up: key(['Up'], '↑', true),
    Down: key(['Down'], '↓', true),
    'extend-Left': key(['Shift+Left'], 'Shift+←', true),
    'extend-Right': key(['Shift+Right'], 'Shift+→', true),
    'extend-Up': key(['Shift+Up'], 'Shift+↑', true),
    'extend-Down': key(['Shift+Down'], 'Shift+↓', true),
    more: key([]),
    templates: key(['Shift+F4']),
    characters: key(['Shift+F3']),
    'confirm-placement': key([], 'Enter'),
    'cancel-placement': key([], 'Esc'),
    hand: key([]),
    minimap: key([]),
    help: key([]),
    'view-shortcuts': key(['F1', 'Ctrl+/'], 'F1'),
    'feedback-details': key(['Shift+F1']),
    'context-menu': key(['Shift+F10']),
    settings: key([]),
    export: key(['Shift+F7']),
    sources: key(['Shift+F12']),
    inspector: key(['Shift+F11']),
    navigation: key(['Shift+F8']),
    'select-row': key(['Shift+Space']),
    'select-column': key(['Ctrl+Space']),
    'edge-left': key(['Ctrl+Home'], 'Ctrl+Home', true),
    'edge-right': key(['End'], 'End', true),
    'edge-start': key([], '—'),
    'edge-end': key(['Ctrl+End'], 'Ctrl+End', true),
    'extend-edge-left': key(['Shift+Home'], 'Shift+Home', true),
    'extend-edge-right': key(['Shift+End'], 'Shift+End', true),
    'extend-edge-start': key(['Ctrl+Shift+Home'], 'Ctrl+Shift+Home', true),
    'extend-edge-end': key(['Ctrl+Shift+End'], 'Ctrl+Shift+End', true),
    'page-up': key(['PageUp'], 'PageUp', true),
    'page-down': key(['PageDown'], 'PageDown', true),
    'extend-page-up': key(['Shift+PageUp'], 'Shift+PageUp', true),
    'extend-page-down': key(['Shift+PageDown'], 'Shift+PageDown', true),
    ...(Object.fromEntries(
      ['left', 'right', 'up', 'down'].flatMap((direction) =>
        [false, true].map((extend) => {
          const modifier = mac ? 'Meta+' : 'Ctrl+Alt+';
          const arrow = direction[0]!.toUpperCase() + direction.slice(1);
          return [
            `${extend ? 'extend-' : ''}boundary-${direction}`,
            key(
              [`${modifier}${extend ? 'Shift+' : ''}${arrow}`],
              `${mac ? '⌘' : 'Ctrl+Alt+'}${extend ? 'Shift+' : ''}${arrow}`,
              true
            ),
          ];
        })
      )
    ) as Record<`${'' | 'extend-'}boundary-${'left' | 'right' | 'up' | 'down'}`, TerminalShortcut>),
    'format-bold': primary('B'),
    'format-italic': primary('I'),
    'format-underline': primary('U'),
    'format-strike': key(mac ? ['Meta+Shift+X'] : ['Ctrl+Shift+X']),
    'format-inverse': key([], messages.inspector),
    copy: mac
      ? key(['Meta+C', 'Ctrl+Y'], policy?.terminal === 'warp' ? 'Ctrl+Y' : '⌘C / Ctrl+Y')
      : primary('C'),
    cut: primary('X'),
    paste: primary('V'),
    undo: primary('Z', true),
    redo: mac
      ? key(['Meta+Shift+Z'], '⌘⇧Z', true)
      : key(['Ctrl+Y', 'Ctrl+Shift+Z'], 'Ctrl+Y / Ctrl+Shift+Z', true),
    'select-all': primary('A'),
    'save-copy': key([]),
    open: key([...primary('O').keys, 'F10'], `${primary('O').label} / F10`),
    new: primary('N'),
    documents: key(replay ? ['r'] : []),
    agents: key([]),
    history: key([]),
    'next-document': key(['F6']),
    'previous-document': key(['Shift+F6']),
    search: key([...primary('F').keys, 'F8'], primary('F').label),
    'next-match': primary('G', true),
    anchors: key(['F9']),
    'add-anchor': key(['Shift+F9']),
    'close-document': primary('W'),
    quit: key(replay ? ['Ctrl+Q'] : ['q', 'Ctrl+Q']),
    focus: key(['F5']),
    origin: key(['Home']),
    'pan-left': key(['Alt+Left'], mac ? '⌥←' : 'Alt+←', true),
    'pan-right': key(['Alt+Right'], mac ? '⌥→' : 'Alt+→', true),
    'pan-up': key(['Alt+Up'], mac ? '⌥↑' : 'Alt+↑', true),
    'pan-down': key(['Alt+Down'], mac ? '⌥↓' : 'Alt+↓', true),
  } satisfies Record<TerminalAction, TerminalShortcut>;
}
export type TerminalShortcuts = ReturnType<typeof createTerminalShortcuts>;
import type { EditorKeymapSnapshot } from '@chardesk/editor-core/editor/keymap';
import { formatShortcutSequence } from '@chardesk/editor-core/editor/shortcut';

export function effectiveTerminalShortcuts(
  defaults: TerminalShortcuts,
  snapshot: EditorKeymapSnapshot,
  platform: NodeJS.Platform
): TerminalShortcuts {
  const result = { ...defaults };
  for (const entry of snapshot.entries) {
    if (!entry.userDefined || !entry.id.startsWith('terminal.')) continue;
    const action = entry.id.slice('terminal.'.length) as TerminalAction;
    if (!(action in result)) continue;
    result[action] = {
      ...result[action],
      keys: entry.shortcuts.map((sequence) => sequence.join(' ')),
      label:
        entry.shortcuts
          .map((sequence) =>
            formatShortcutSequence(
              sequence,
              platform === 'darwin' ? 'mac' : 'windows',
              platform === 'darwin'
            ).join(' ')
          )
          .join(' / ') || '—',
    };
  }
  return result;
}
