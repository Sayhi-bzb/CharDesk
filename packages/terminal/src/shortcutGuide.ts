import { english, type Translate } from './i18n.ts';
import { terminalActionLabels } from './actionLabels.ts';
import type { TerminalAction, TerminalShortcuts } from './shortcuts.ts';
import type { TerminalInputPolicy } from './terminalPolicy.ts';

export type ShortcutGuideRow = { label: string; keys: string; detail?: string; actionId?: TerminalAction };
export type ShortcutGuideSection = { label: string; rows: ShortcutGuideRow[] };

export function shortcutSections(
  s: TerminalShortcuts,
  policy?: TerminalInputPolicy,
  hyperlinks?: boolean,
  panStep = 10,
  t: Translate = english,
  canvasEditable = true
): ShortcutGuideSection[] {
  const action = (id: TerminalAction, detail?: string, fallback = '—'): ShortcutGuideRow => ({
    actionId: id,
    label: t(terminalActionLabels[id] ?? id),
    keys: s[id].keys.length ? s[id].label : t(fallback),
    detail,
  });
  const row = (label: string, keys: string, detail?: string): ShortcutGuideRow => ({
    label: t(label),
    keys,
    detail,
  });
  const keys = (...ids: TerminalAction[]) =>
    ids.filter((id) => s[id].keys.length).map((id) => s[id].label).join(' / ') || '—';
  const rangeClick =
    policy?.terminal === 'warp'
      ? t('Option(Alt)+click')
      : policy?.shiftClick === 'requested'
        ? t('Shift+click / Option(Alt)+click')
        : t('Option(Alt)+click / Shift+click (if forwarded)');
  const terminalNotes =
    policy?.terminal === 'warp'
      ? [
          t('Warp: Shift+click selects terminal text; Option+click extends the canvas range.'),
          t`Warp: ⌘C forwarding issue; use ${s.copy.label} or context-menu Copy.`,
        ]
      : policy?.shiftClick === 'requested'
        ? [
            t('Ghostty: Shift+click requested; terminal overrides can block it.'),
            t('Ghostty: ⌘C needs terminal forwarding; context-menu Copy also works.'),
          ]
        : [t('Key/click forwarding depends on the terminal and multiplexer.')];
  if (!canvasEditable) return [{
    label: t('Timeline'),
    rows: [
      action('timeline'),
      action('playback'),
      action('replay-go-live'),
      action('replay-speed'),
      row('Seek or adjust zoom', keys('Left', 'Right')),
      row('Pan the ruler', keys('extend-Left', 'extend-Right')),
      action('replay-start'),
      action('replay-end'),
      action('replay-calls'),
      row('Previous or next action', keys('replay-previous-action', 'replay-next-action')),
      row('Action details', keys('dock-activate')),
      row('Switch focus', keys('dock-next', 'dock-previous')),
      row('Close panel', keys('escape')),
      action('replay-timeline-help'),
    ],
  }, {
    label: t('Select'),
    rows: [
      { ...action('edit', undefined, 'Header'), label: t('Select') },
      action('hand', undefined, 'Header'),
      row('Select a range', t('Drag')),
      row('Move cursor', keys('Left', 'Up', 'Down', 'Right')),
      row('Extend selection', `${keys('extend-Left', 'extend-Up', 'extend-Down', 'extend-Right')} / ${rangeClick}`),
      action('select-all'),
      action('copy'),
      action('context-menu'),
    ],
  }, {
    label: t('Records'),
    rows: [
      row('Open Records', keys('documents')),
      row('Switch tabs', keys('dock-next', 'dock-previous')),
      row('Select a recording', keys('Up', 'Down')),
      row('Open recording', keys('dock-activate')),
      action('record-archive'),
      row('Delete recording', keys('delete', 'backspace'), t('Backspace deletes only when the filter is empty.')),
      row('Close panel', keys('escape')),
    ],
  }, {
    label: t('App'),
    rows: [
      row('Shortcuts', s['view-shortcuts'].label === 'F1'
        ? s['view-shortcuts'].keys.join(' / ') : keys('view-shortcuts')),
      action('settings', undefined, 'Header'),
      action('quit', s.quit.keys.includes('q') ? t('q works in Hand') : undefined),
    ],
  }];
  return [
    {
      label: t('Edit'),
      rows: [
        action('copy'),
        action('cut'),
        action('paste', t('Paste detects format by default; --paste-mode plain preserves source')),
        action('select-all'),
        action('undo'),
        action('redo'),
        row('Select a range', t('Drag'), t('Edit: click and type; drag to select a rectangle')),
        row(
          'Extend selection',
          rangeClick,
          t`${rangeClick}: extend selection · Ctrl+click: append selection`
        ),
        row('Move selection', t('Drag'), t('Drag selection: preview movement; release to commit')),
        row('Fill selection', t('Type'), t('Type one character in a selection: fill')),
        row('Newline', 'Enter', t('Enter: newline')),
        row('Delete', 'Delete / Backspace', t('Delete / Backspace: erase grapheme or selection')),
        action('format-bold'),
        action('format-italic'),
        action('format-underline'),
        action('format-strike'),
      ],
    },
    {
      label: t('Canvas'),
      rows: [
        action('edit', s.edit.keys.includes('i') ? t('i works in Hand') : undefined, 'Header'),
        action(
          'hand',
          t('From Edit, press Esc after clearing the current interaction'),
          'Esc / Header'
        ),
        action('tools'),
        action('inspector'),
        action('characters'),
        action('templates'),
        action('search'),
        action('next-match'),
        action('anchors'),
        action('add-anchor'),
        action('navigation'),
        row(
          'Pan',
          `${s['pan-left'].label} / ${s['pan-right'].label} / ${s['pan-up'].label} / ${s['pan-down'].label}`,
          t`${s['pan-left'].label} / ${s['pan-right'].label} / ${s['pan-up'].label} / ${s['pan-down'].label}: pan ${panStep} cells`
        ),
        row('Move cursor', '← ↑ ↓ →', t('Arrows: move cursor · Ctrl+arrows: move selection')),
        row('Extend selection', 'Shift+← ↑ ↓ →', t('Shift+arrows: extend selection')),
        row('Select current row', s['select-row'].label),
        row('Select current column', s['select-column'].label),
        row('Page up', s['page-up'].label),
        row('Page down', s['page-down'].label),
        action('origin'),
        action('focus'),
        action('context-menu'),
      ],
    },
    {
      label: t('App'),
      rows: [
        action('view-shortcuts'),
        action('settings', undefined, 'Header'),
        action('documents', undefined, 'Header'),
        action('agents', undefined, 'Footer'),
        action('new'),
        action('open'),
        action('close-document'),
        action('next-document'),
        action('previous-document'),
        action('minimap', undefined, 'Header'),
        action('export'),
        action('sources'),
        action('feedback-details'),
        action(
          'quit',
          [
            s.quit.keys.includes('q') ? t('q works in Hand') : '',
            t('Changes save automatically; closing and quitting wait for saving.'),
          ]
            .filter(Boolean)
            .join(' · ')
        ),
        row(
          'Links',
          '—',
          hyperlinks === false
            ? t('Link opening is not enabled in this terminal')
            : t(
                'Links: use the terminal open-link gesture (Warp macOS: ⌘+click); plain clicks edit'
              )
        ),
        ...terminalNotes.map((detail) => row('Terminal', policy?.terminal ?? '—', detail)),
      ],
    },
  ];
}
