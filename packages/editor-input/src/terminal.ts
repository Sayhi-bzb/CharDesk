import type { CliRenderer, KeyEvent } from '@opentui/core';
import { createKeyInput } from '@chardesk/keyboard';
import { createOpenTuiKeymapHost } from '@opentui/keymap/opentui';
import { registerBaseLayoutFallback } from '@opentui/keymap/addons/opentui';
import { codexControlKeys, codexShiftedAsciiKeys } from './codex-key-normalization.js';
import { createInputSession } from './session.js';

function normalizeTerminalKey(event: KeyEvent) {
  if (event.eventType === 'press' && event.repeated) event.eventType = 'repeat';
  if (event.name.length !== 1) return event;
  const code = event.name.charCodeAt(0);
  const shifted = codexShiftedAsciiKeys[code - 65];
  if (shifted || event.name === '?') {
    event.name = shifted || '/';
    event.shift = true;
  } else if (
    !event.ctrl &&
    !event.shift &&
    !event.meta &&
    !event.option &&
    !event.super &&
    !event.hyper
  ) {
    const control = codexControlKeys[code];
    if (control && control !== '\0') {
      event.name = control === ' ' ? 'space' : control;
      event.ctrl = true;
    }
  }
  return event;
}

export function terminalKeyModifiers(
  event: Pick<KeyEvent, 'ctrl' | 'shift' | 'meta' | 'option' | 'super'>
) {
  return {
    ctrl: event.ctrl,
    shift: event.shift,
    alt: event.meta || event.option,
    meta: event.super ?? false,
  };
}

const isPrintableTerminalText = (text: string) => text.length > 0 && !/\p{Cc}/u.test(text);

export function isTerminalTextKey(key: KeyEvent): boolean {
  return !key.ctrl && !key.meta && !key.super && isPrintableTerminalText(key.sequence);
}

export function isTerminalTextCommit(key: KeyEvent): boolean {
  if (key.source !== 'kitty' || key.eventType === 'release' ||
      !key.raw.startsWith('\x1b[') || !key.raw.endsWith('u') ||
      !isPrintableTerminalText(key.sequence)) return false;
  const [codes, , text, ...extra] = key.raw.slice(2, -1).split(';');
  if (extra.length || !text || !/^\d+(?::\d+)*$/.test(text)) return false;
  const [primary, shifted] = codes!.split(':');
  if (primary === '0') return true;
  if (key.ctrl || key.super || key.hyper || (key.meta && !key.option)) return false;
  const codepoint = Number(primary);
  if (!Number.isInteger(codepoint) || codepoint < 1 || codepoint > 0x10ffff) return false;
  const keyText = String.fromCodePoint(codepoint);
  if (key.sequence === keyText || (key.shift && key.sequence === keyText.toLocaleUpperCase())) return false;
  const alternate = Number(shifted);
  if (Number.isInteger(alternate) && alternate > 0 && alternate <= 0x10ffff &&
      key.sequence === String.fromCodePoint(alternate))
    return false;
  return !(codepoint >= 32 && codepoint <= 126 && /^[ -~]$/.test(key.sequence));
}

export function hasTerminalKeyName(key: KeyEvent): boolean {
  return key.name.trim().length > 0;
}

export function toSingleLineTerminalText(text: string, separator: ' ' | '' = ' ') {
  return text.replace(/[\p{Cc}\u2028\u2029]/gu, separator);
}

export function terminalKeyInput(event: KeyEvent) {
  return createKeyInput({
    key:
      (
        {
          return: 'Enter',
          space: ' ',
          left: 'ArrowLeft',
          right: 'ArrowRight',
          up: 'ArrowUp',
          down: 'ArrowDown',
          escape: 'Escape',
        } as Record<string, string>
      )[event.name] ?? event.name,
    phase: event.eventType === 'release' ? 'up' : 'down',
    repeat: event.eventType === 'repeat',
    modifiers: terminalKeyModifiers(event),
  });
}

export function createTerminalInput(renderer: CliRenderer) {
  const host = createOpenTuiKeymapHost(renderer);
  const dispatchNamedKey = (event: KeyEvent, listener: (event: KeyEvent) => void) => {
    if (isTerminalTextCommit(event)) {
      Object.assign(event, {
        name: '', source: 'raw', ctrl: false, meta: false, option: false,
        shift: false, super: false, hyper: false,
      });
      reset();
      return;
    }
    normalizeTerminalKey(event);
    if (hasTerminalKeyName(event)) {
      listener(event);
    } else if (event.eventType === 'release' || !isTerminalTextKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const session = createInputSession({
    ...host,
    get metadata() {
      return host.metadata;
    },
    get isDestroyed() {
      return host.isDestroyed;
    },
    onKeyPress: (listener) => host.onKeyPress((event) => dispatchNamedKey(event, listener)),
    onKeyRelease: (listener) => host.onKeyRelease((event) => dispatchNamedKey(event, listener)),
  });
  const { keymap } = session;
  registerBaseLayoutFallback(keymap);
  const capabilities = () => keymap.setData('terminal.capabilities', renderer.capabilities);
  const reset = () => keymap.clearPendingSequence();
  renderer.on('capabilities', capabilities);
  renderer.on('blur', reset);
  renderer.on('focus', reset);
  renderer.on('resize', reset);
  capabilities();
  return {
    keymap,
    dispose() {
      reset();
      renderer.off('capabilities', capabilities);
      renderer.off('blur', reset);
      renderer.off('focus', reset);
      renderer.off('resize', reset);
      session.dispose();
    },
  };
}
