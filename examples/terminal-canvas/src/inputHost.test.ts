import { expect, test } from 'bun:test';
import { createTestRenderer, setRendererCapabilities } from '@opentui/core/testing';
import { createTerminalInput } from '@chardesk/editor-input/terminal';

test('terminal Host observes later capability replies and releases every attachment subscription', async () => {
  const setup = await createTestRenderer({ width: 20, height: 5 });
  try {
    const keys = setup.renderer.keyInput.listenerCount('keypress');
    const capabilities = setup.renderer.listenerCount('capabilities');
    const lifecycle = ['focus', 'blur', 'resize'].map(
      (name) => [name, setup.renderer.listenerCount(name)] as const
    );
    for (let i = 0; i < 2; i++) {
      const input = createTerminalInput(setup.renderer);
      let calls = 0;
      input.keymap.registerLayer({
        bindings: [
          {
            key: 'f2',
            cmd: () => {
              calls++;
            },
          },
        ],
      });
      setup.mockInput.pressKey('F2');
      expect(calls).toBe(1);
      const next = setRendererCapabilities(setup.renderer, {
        kitty_keyboard: true,
        osc52_support: 'supported',
      });
      setup.renderer.emit('capabilities', next);
      expect(input.keymap.getData('terminal.capabilities')).toMatchObject({
        kitty_keyboard: true,
        osc52_support: 'supported',
      });
      input.dispose();
      setup.mockInput.pressKey('F2');
      expect(calls).toBe(1);
      expect(setup.renderer.keyInput.listenerCount('keypress')).toBe(keys);
      expect(setup.renderer.listenerCount('capabilities')).toBe(capabilities);
      for (const [name, count] of lifecycle) expect(setup.renderer.listenerCount(name)).toBe(count);
    }
  } finally {
    await setup.dispose();
  }
});

test('terminal Host routes committed text around key bindings and keeps printable shortcuts', async () => {
  const setup = await createTestRenderer({ width: 40, height: 12, kittyKeyboard: true });
  const input = createTerminalInput(setup.renderer);
  const bindings: string[] = [];
  const commits: string[] = [];
  try {
    input.keymap.registerLayer({
      bindings: [
        { key: 'r', cmd: () => { bindings.push('r'); } },
        { key: 'shift+/', cmd: () => { bindings.push('?'); } },
      ],
    });
    setup.renderer.keyInput.on('keypress', event => {
      if (!event.name && !event.defaultPrevented) commits.push(event.sequence);
    });
    for (const packet of [
      '\x1b[114;1;114u',
      '\x1b[47;2;63u',
      '\x1b[0;;114u',
      '\x1b[13;1;20320:22909u',
      '\x1b[0;3;20013:25991u',
      '\x1b[13;1:3;20320:22909u',
    ]) setup.renderer.stdin.emit('data', Buffer.from(packet));
    expect(bindings).toEqual(['r', '?']);
    expect(commits).toEqual(['r', '你好', '中文']);
  } finally {
    input.dispose();
    await setup.dispose();
  }
});
