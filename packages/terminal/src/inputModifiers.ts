import type { KeyEvent, KittyKeyboardOptions } from '@opentui/core';
import { terminalKeyModifiers } from '@chardesk/editor-input/terminal';
import { mouseModifierSource, type TerminalInputPolicy } from './terminalPolicy.ts';

type MouseModifiers = { shift: boolean; alt: boolean; ctrl: boolean };
type ModifierKeyEvent = Pick<
  KeyEvent,
  'name' | 'source' | 'eventType' | 'ctrl' | 'shift' | 'meta' | 'option' | 'super'
>;
const CTRL_CLICK_FALLBACK_MS = 2_000;

export function terminalKeyboardOptions(terminalProgram: string | undefined): KittyKeyboardOptions {
  return {
    disambiguate: true,
    alternateKeys: true,
    events: true,
    ...(terminalProgram === 'WarpTerminal' ? { allKeysAsEscapes: true, reportText: true } : {}),
  };
}

export class TerminalInputModifiers {
  #pressed = new Set<string>();
  #held: MouseModifiers = { shift: false, alt: false, ctrl: false };
  #ctrlExpiresAt?: number;

  constructor(private readonly now = Date.now) {}

  observeKey(key: ModifierKeyEvent, policy: TerminalInputPolicy) {
    this.#expireCtrl();
    const snapshot = terminalKeyModifiers(key);
    if (key.source !== 'kitty') {
      if (key.name === 'escape' && !Object.values(snapshot).some(Boolean)) this.clear();
      return false;
    }
    const physical = /^(left|right)(shift|alt|ctrl|super|hyper|meta)$/.exec(key.name);
    const own = physical?.[2];
    const keyboardFallback = mouseModifierSource(policy) === 'keyboard-fallback';
    if (own === 'shift' || own === 'alt' || own === 'ctrl') {
      if (key.eventType === 'release') this.#pressed.delete(key.name);
      else this.#pressed.add(key.name);
      if (keyboardFallback) {
        snapshot[own] =
          key.eventType !== 'release' ||
          this.#pressed.has(`left${own}`) ||
          this.#pressed.has(`right${own}`);
      }
    }
    this.#accept(snapshot);
    this.#ctrlExpiresAt = keyboardFallback && snapshot.ctrl ? this.now() + CTRL_CLICK_FALLBACK_MS : undefined;
    return !!physical;
  }

  #accept(snapshot: MouseModifiers) {
    this.#held = { shift: snapshot.shift, alt: snapshot.alt, ctrl: snapshot.ctrl };
    for (const group of ['shift', 'alt', 'ctrl'] as const) {
      if (!snapshot[group]) {
        this.#pressed.delete(`left${group}`);
        this.#pressed.delete(`right${group}`);
      }
    }
  }

  clear() {
    this.#pressed.clear();
    this.#held = { shift: false, alt: false, ctrl: false };
    this.#ctrlExpiresAt = undefined;
  }

  #expireCtrl() {
    if (this.#ctrlExpiresAt === undefined || this.now() < this.#ctrlExpiresAt) return;
    this.#ctrlExpiresAt = undefined;
    this.#held.ctrl = false;
    this.#pressed.delete('leftctrl');
    this.#pressed.delete('rightctrl');
  }

  get held(): MouseModifiers {
    this.#expireCtrl();
    return { ...this.#held };
  }

  resolveMouse(mouse: MouseModifiers, policy: TerminalInputPolicy): MouseModifiers {
    if (mouseModifierSource(policy) === 'mouse') {
      this.#accept(mouse);
      this.#ctrlExpiresAt = undefined;
      return { ...mouse };
    }
    const held = this.held;
    return {
      shift: mouse.shift,
      alt: mouse.alt || held.alt,
      ctrl: mouse.ctrl || held.ctrl,
    };
  }
}
