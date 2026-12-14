import { TerminalTextSettings } from './textSettings.ts';
import { TerminalKeymapSettings } from './keymapSettings.ts';
import { TerminalMarkdownThemeSettings } from './markdownThemeSettings.ts';
import type { KeyEvent } from '@opentui/core';
import type { CanvasSurface, TerminalPanel } from './surface.ts';
import { TERMINAL_SETTING_DEFINITIONS, type SettingsSection } from './settings.ts';
import type { TerminalUpdates } from './updates.ts';
import type { TerminalClipboardAccess } from './clipboard.ts';

type SettingsTab = { id: SettingsSection | 'playback'; label: string };

const editorSections: readonly SettingsTab[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'navigation', label: 'Navigation' },
  { id: 'paste', label: 'Paste' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'rendering', label: 'Rendering' },
  { id: 'updates', label: 'Updates' },
];

const replaySections: readonly SettingsTab[] = [
  { id: 'appearance', label: 'View' },
  { id: 'playback', label: 'Playback' },
  { id: 'shortcuts', label: 'Shortcuts' },
];

const replayPlaybackOptions = [
  { label: 'Canvas animations', key: 'replayAnimations', set: 'setReplayAnimations' },
  { label: 'Tool calls', key: 'replayToolCalls', set: 'setReplayToolCalls' },
  { label: 'Timeline animations', key: 'replayTimelineAnimations', set: 'setReplayTimelineAnimations' },
] as const;

export class TerminalSettingsDialog {
  #section = 0;
  #closingKey: string | null = null;
  #detach: () => void;
  #detachAppearance: () => void;
  #detachKeymap: () => void;
  #detachUpdates: () => void;
  #installer = 0;
  readonly #shortcuts: TerminalKeymapSettings;
  readonly #text: TerminalTextSettings;
  readonly #markdownTheme: TerminalMarkdownThemeSettings;
  #cancelRecording = () => {
    const panel = this.#panel;
    if (panel) this.#shortcuts.cancelRecording(panel);
  };
  constructor(
    private surface: CanvasSurface,
    private updates?: TerminalUpdates,
    private clipboard?: TerminalClipboardAccess
  ) {
    this.#shortcuts = new TerminalKeymapSettings(surface);
    this.#text = new TerminalTextSettings(surface);
    this.#markdownTheme = new TerminalMarkdownThemeSettings(surface, () => {
      this.#markdownTheme.leave();
      if (this.#panel) this.#panel.selected = this.#definitions().length;
      this.#refresh();
    });
    this.#detachKeymap = surface.model.editor.keymap.subscribe(() => this.#refresh());
    this.#detachUpdates = updates?.subscribe(() => this.#refresh()) ?? (() => {});
    this.#detach = surface.settings.subscribe(() => this.#refresh());
    this.#detachAppearance = surface.appearance.subscribe(() => {
      if (this.isOpen && this.#markdownTheme.active) this.#markdownTheme.refreshAppearance();
      else this.#refresh();
    });
    surface.renderer.on('blur', this.#cancelRecording);
    surface.renderer.on('resize', this.#cancelRecording);
  }
  get #panel() { return this.surface.input.ownedPanel(this); }
  get isOpen() { return this.#panel !== null; }
  get recordingShortcut() {
    return this.isOpen && this.#shortcuts.recording;
  }
  get #sections() {
    return this.surface.replay ? replaySections : editorSections;
  }
  get #sectionId() {
    return this.#sections[this.#section]!.id;
  }
  #definitions() {
    if (this.surface.replay && this.#sectionId === 'appearance')
      return TERMINAL_SETTING_DEFINITIONS.filter(({ id }) =>
        id === 'selectionColor' || id === 'language' || id === 'panStep'
      );
    return TERMINAL_SETTING_DEFINITIONS.filter(({ section }) => section === this.#sectionId);
  }
  open() {
    this.#markdownTheme.leave();
    this.surface.clearDockFocus();
    this.surface.cancelGesture();
    this.surface.model.cancelPendingPaste();
    this.surface.help = false;
    const panel: TerminalPanel = {
      dialog: true,
      title: '',
      hint: '',
      items: [],
      selected: 0,
      tabs: [],
      selectedTab: this.#section,
      onTab: (index) => {
        this.#shortcuts.leave();
        this.#text.leave();
        this.#section = index;
        if (this.#panel) this.#panel.selected = 0;
        this.#refresh();
      },
      onPick: (index) => {
        if (this.#panel) this.#panel.selected = index;
        this.#change(1);
      },
      onClose: () => this.close(),
    };
    this.surface.input.openPanel(panel, this, new Set());
    this.#refresh();
  }
  openUpdates() {
    const index = this.#sections.findIndex((section) => section.id === 'updates');
    if (index < 0) return;
    this.#section = index;
    this.open();
  }
  close() {
    this.#markdownTheme.leave();
    this.surface.input.closePanel(this);
    this.#shortcuts.leave();
    this.#text.leave();
    this.surface.requestRender();
  }
  #refresh() {
    const panel = this.#panel;
    if (!panel) return;
    if (this.#markdownTheme.active) {
      this.#markdownTheme.refresh();
      return;
    }
    panel.itemValues = undefined;
    panel.activeItem = undefined;
    panel.title = this.surface.t('Settings');
    panel.hint = this.surface.t('Tab section · Enter change');
    panel.tabs = this.#sections.map((section) => this.surface.t(section.label));
    panel.selectedTab = this.#section;
    if (this.#sectionId === 'updates') {
      this.#refreshUpdates(panel);
      return;
    }
    if (this.#sectionId === 'rendering') {
      this.#text.refresh(panel);
      return;
    }
    if (this.#sectionId === 'shortcuts') {
      this.#shortcuts.refresh(panel);
      return;
    }
    panel.input = undefined;
    panel.onInput = undefined;
    panel.onPick = (index) => {
      panel.selected = index;
      this.#change(1);
    };
    if (this.#sectionId === 'playback') {
      panel.items = replayPlaybackOptions.map(({ label }) => this.surface.t(label));
      const values = replayPlaybackOptions.map(({ key }) =>
        `‹ ${this.surface.t(this.surface.settings[key] ? 'On' : 'Off')} ›`);
      const replay = this.surface.replay;
      if (replay?.actionOpen && replay.commands?.['replay-action']) {
        panel.items.push(this.surface.t('Action'));
        values.push(`‹ ${this.surface.t(replay.actionOpen() ? 'On' : 'Off')} ›`);
      }
      panel.itemValues = values;
      panel.status = undefined;
      panel.error = undefined;
      this.surface.requestRender();
      return;
    }
    const definitions = this.#definitions();
    panel.items = definitions.map((def) => this.surface.t(def.label));
    const values = definitions.map((def) => {
      const choice = def.choices.find(
        (option) => option.value === this.surface.settings.values[def.id]
      )!;
      return `‹ ${this.surface.t(choice.label)} ›`;
    });
    if (this.#sectionId === 'appearance') {
      panel.items.push(this.surface.t('Theme'), this.surface.t('Refresh terminal colors'));
      values.push(this.#markdownTheme.label());
    }
    panel.itemValues = values;
    panel.items.push(this.surface.t('Reset this section'));
    const store = this.surface.settings;
    const appearance = this.surface.appearance.getSnapshot();
    panel.status =
      this.#sectionId === 'appearance'
        ? appearance.status === 'refreshing'
          ? this.surface.t('Refreshing colors…')
          : appearance.status === 'unavailable'
            ? this.surface.t('Terminal colors unavailable')
            : undefined
        : undefined;
    panel.error = store.error || undefined;
    this.surface.requestRender();
  }
  #refreshUpdates(panel: TerminalPanel) {
    const { t } = this.surface;
    const state = this.updates?.state;
    panel.input = undefined;
    panel.onInput = undefined;
    panel.itemHints = undefined;
    panel.error =
      state?.phase === 'error' ? t('Could not check for updates. Try again.') : undefined;
    panel.status =
      !state || state.phase === 'development'
        ? t('Development build · automatic checks disabled')
        : t`Current ${state.current}${state.latest ? ` · ${t('Latest')} ${state.latest}` : ''}`;
    const auto = this.surface.settings.values.autoCheckUpdates ? t('On') : t('Off');
    panel.items = [
      t('Automatically check for updates'),
      state?.phase === 'checking' ? t('Checking for updates…') : t('Check for updates'),
    ];
    if (state?.phase === 'current') panel.status += ` · ${t('Latest version installed')}`;
    const choice = this.updates?.commands[this.#installer];
    panel.itemValues = [`‹ ${auto} ›`, undefined, choice && `‹ ${t(choice.label)} ›`, choice?.command];
    if (choice)
      panel.items.push(
        t('Installation method'),
        t('Copy command'),
        t('Release notes')
      );
    panel.onPick = (index) => {
      panel.selected = index;
      this.#change(1);
    };
    panel.hint = t('Use your installation method · restart after upgrading');
    this.surface.requestRender();
  }
  #changeUpdate(panel: TerminalPanel, direction: number) {
    const updates = this.updates;
    switch (panel.selected) {
      case 0:
        this.surface.settings.set(
          'autoCheckUpdates',
          !this.surface.settings.values.autoCheckUpdates
        );
        break;
      case 1:
        if (updates) void updates.check();
        break;
      case 2:
        if (updates)
          this.#installer =
            (this.#installer + direction + updates.commands.length) % updates.commands.length;
        break;
      case 3: {
        const command = updates?.commands[this.#installer]?.command;
        if (command && this.clipboard)
          void this.clipboard
            .write({ plain: command, rich: null }, { rich: false, ansi: false })
            .then((result) => {
              if (this.#panel !== panel) return;
              if (result.status === 'written')
                this.surface.feedback.show(() => this.surface.messages.copied);
              else if (result.status === 'dispatched')
                this.surface.feedback.show(() => this.surface.messages.copyDispatched, 'warning');
              else this.surface.feedback.show(() => this.surface.messages.clipboardFailed, 'error');
            })
            .catch(() => {
              if (this.#panel === panel)
                this.surface.feedback.show(() => this.surface.messages.clipboardFailed, 'error');
            });
        break;
      }
      case 4:
        void updates?.openReleaseNotes().catch(() => {
          if (this.#panel === panel) {
            panel.error = this.surface.t('Could not open release notes');
            this.surface.requestRender();
          }
        });
        break;
    }
  }
  #change(direction: number) {
    const panel = this.#panel;
    if (!panel) return;
    const section = this.#sectionId;
    if (section === 'playback') {
      const option = replayPlaybackOptions[panel.selected];
      const settings = this.surface.settings;
      if (option) settings[option.set](!settings[option.key]);
      else if (panel.selected === replayPlaybackOptions.length) {
        const toggle = this.surface.replay?.commands?.['replay-action'];
        if (toggle) {
          this.close();
          toggle();
        }
      }
      return;
    }
    if (section === 'updates') {
      this.#changeUpdate(panel, direction);
      this.#refresh();
      return;
    }
    const definitions = this.#definitions(),
      definition = definitions[panel.selected];
    if (section === 'appearance' && panel.selected === definitions.length) {
      this.#markdownTheme.open(panel);
      return;
    }
    if (
      !definition &&
      section === 'appearance' &&
      panel.selected === definitions.length + 1
    )
      void this.surface.appearance.refresh();
    else if (!definition) {
      this.surface.settings.reset(section);
      if (this.surface.replay && section === 'appearance') this.surface.settings.reset('navigation');
    }
    else {
      const index = definition.choices.findIndex(
        (choice) => choice.value === this.surface.settings.values[definition.id]
      );
      const next =
        definition.choices[
          (index + direction + definition.choices.length) % definition.choices.length
        ]!;
      this.surface.settings.set(definition.id, next.value);
    }
    this.#refresh();
  }
  key(key: KeyEvent) {
    const panel = this.#panel;
    if (!panel) {
      if (key.eventType === 'repeat' && key.name === this.#closingKey) return true;
      this.#closingKey = null;
      return false;
    }
    if (
      key.name !== 'escape' &&
      (this.surface.panelLayout.height < 8 || this.surface.panelLayout.width < 20)
    )
      return true;
    if (this.#markdownTheme.active) {
      this.#markdownTheme.key(key);
      if (key.name === 'escape') this.#closingKey = key.name;
      return true;
    }
    if (key.eventType === 'repeat' && key.name === this.#closingKey) return true;
    this.#closingKey = null;
    if (
      this.#sectionId === 'rendering' &&
      key.name !== 'tab' &&
      this.#text.key(panel, key)
    )
      return true;
    if (
      this.#sectionId === 'shortcuts' &&
      (this.#shortcuts.recording || (key.name !== 'escape' && key.name !== 'tab'))
    ) {
      this.#shortcuts.key(panel, key);
      return true;
    }
    if (
      key.name === 'escape' &&
      this.#sectionId === 'shortcuts' &&
      this.#shortcuts.editing
    ) {
      this.#shortcuts.key(panel, key);
      return true;
    }
    if (key.name === 'escape') {
      this.close();
      this.#closingKey = key.name;
    } else if (this.surface.panelLayout.height < 8 || this.surface.panelLayout.width < 20)
      return true;
    else if (key.name === 'tab') {
      this.#shortcuts.leave();
      this.#text.leave();
      this.#section = (this.#section + (key.shift ? -1 : 1) + this.#sections.length) % this.#sections.length;
      panel.selected = 0;
      this.#refresh();
    } else if (key.name === 'up' || key.name === 'down') {
      panel.selected =
        (panel.selected + (key.name === 'up' ? -1 : 1) + panel.items.length) % panel.items.length;
      this.#refresh();
    } else if (['left', 'right', 'return', 'enter', 'space'].includes(key.name)) {
      this.#change(key.name === 'left' ? -1 : 1);
      if (!this.#panel) this.#closingKey = key.name;
    }
    return true;
  }
  paste(text: string) {
    const panel = this.#panel;
    if (!panel) return;
    if (this.#markdownTheme.active) {
      this.#markdownTheme.paste(text);
      return;
    }
    if (this.#sectionId === 'rendering') this.#text.paste(panel, text);
    if (this.#sectionId === 'shortcuts') this.#shortcuts.paste(panel, text);
  }
  dispose() {
    this.close();
    this.#detach();
    this.#detachAppearance();
    this.#detachKeymap();
    this.#detachUpdates();
    this.surface.renderer.off('blur', this.#cancelRecording);
    this.surface.renderer.off('resize', this.#cancelRecording);
  }
}
