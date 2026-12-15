import { FreeformEditorSession } from '@chardesk/editor-core/runtime';
import { parseCanvasDocument, serializeCanvasDocument } from '@chardesk/editor-core/documentText';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCliArguments, runCli } from './command.js';

const temporaryDirectories: string[] = [];

const temporaryDirectory = async () => {
  const path = await mkdtemp(join(tmpdir(), 'chardesk-cli-'));
  temporaryDirectories.push(path);
  return path;
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

const capture = () => {
  let text = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
};

const streams = (input: Uint8Array | string = '') => {
  const stdout = capture();
  const stderr = capture();
  return {
    value: {
      stdin: (async function* () {
        yield input;
      })(),
      stdout: stdout.stream,
      stderr: stderr.stream,
    },
    stdout: stdout.text,
    stderr: stderr.text,
  };
};

describe('chardesk file commands', () => {
  it('initializes one native document without overwriting it', async () => {
    const cwd = await temporaryDirectory();
    expect(
      await runCli(['canvas', 'manage', 'create', 'demo.chardesk', '--title', 'GPU Notes'], streams().value, cwd)
    ).toBe(0);
    const source = await readFile(join(cwd, 'demo.chardesk'), 'utf8');
    expect(source).toContain('chardesk: document/v1');
    expect(source).toContain('mode: freeform');
    const conflict = streams();
    expect(await runCli(['canvas', 'manage', 'create', 'demo.chardesk'], conflict.value, cwd)).toBe(1);
    expect(conflict.stderr()).toContain('create-conflict');
    expect(await readFile(join(cwd, 'demo.chardesk'), 'utf8')).toBe(source);
  });

  it('initializes a native slide deck', async () => {
    const cwd = await temporaryDirectory();
    expect(await runCli(['canvas', 'manage', 'create', 'deck.chardesk', '--mode', 'slide'], streams().value, cwd)).toBe(
      0
    );
    const source = await readFile(join(cwd, 'deck.chardesk'), 'utf8');
    expect(source).toContain('mode: slide');
    expect(source).toContain('## Opening');
  });

  it('rejects mixed Canvas targets and export options', () => {
    expect(() => parseCliArguments(['canvas', 'read', '--source', '-', '--file', 'x'])).toThrow();
    expect(() => parseCliArguments(['canvas', 'manage', 'create', 'x.chardesk', '--source', '-'])).toThrow();
    expect(() => parseCliArguments(['export', 'x.md', '--source', '-', '-o', 'x.png'])).toThrow();
  });

  it('parses the stable first-version command contract', () => {
    expect(parseCliArguments(['export', 'input.md', '-o', 'output.png', '--strict'])).toEqual({
      help: false,
      command: {
        kind: 'export',
        input: 'input.md',
        output: 'output.png',
        format: 'png',
        inputMode: 'auto',
        scale: 2,
        padding: 16,
        strict: true,
        json: false,
      },
    });
  });

  it('infers render formats and parses inspect options', () => {
    expect(parseCliArguments(['export', 'input.md', '-o', 'board.chardesk'])).toMatchObject({
      command: { kind: 'export', format: 'chardesk' },
    });
    expect(parseCliArguments(['export', 'input.md', '-o', '-', '--format', 'text'])).toMatchObject({
      command: { kind: 'export', output: '-', format: 'text' },
    });
    expect(() =>
      parseCliArguments(['export', 'input.md', '-o', '-', '--format', 'text', '--json'])
    ).toThrow('--json cannot be combined');
    expect(() =>
      parseCliArguments(['export', 'input.md', '-o', 'output.txt', '--scale', '2'])
    ).toThrow('apply only to PNG');
    expect(() =>
      parseCliArguments(['export', 'input.md', '-o', 'output.txt', '--no-ruler'])
    ).toThrow('does not apply to export');
    expect(
      parseCliArguments(['canvas', 'read', '--source', 'input.chardesk', '--region', '2,3,40,20', '--no-ruler'])
    ).toEqual({
      help: false,
      command: {
        kind: 'read',
        input: 'input.chardesk',
        inputMode: 'auto',
        json: false,
        canvas: true,
        region: { x: 2, y: 3, columns: 40, rows: 20 },
        ruler: false,
        styles: false,
      },
    });
    expect(() => parseCliArguments(['canvas', 'read', '--source', 'demo.chardesk', '--panel', 'details'])).toThrow(
      'Unknown option'
    );
    expect(parseCliArguments(['canvas', 'read', '--source', 'input.md', '--canvas'])).toMatchObject({
      command: { kind: 'read', canvas: true },
    });
    expect(() => parseCliArguments(['canvas', 'read', '--source', '-', '--region', '1,2,0,4'])).toThrow(
      'positive safe integers'
    );
  });

  it('prints a bounded materialized grid inspect view without style controls', async () => {
    const io = streams('[31mA[0m \u754c\nCD');
    expect(await runCli(['canvas', 'read', '--source', '-', '--input', 'chardesk'], io.value)).toBe(0);

    expect(io.stdout()).toContain('read: valid');
    expect(io.stdout()).toContain('projection: canvas');
    expect(io.stdout()).toContain('grid: 4 cols × 2 rows');
    expect(io.stdout()).toContain('0 │ A 界');
    expect(io.stdout()).toContain('1 │ CD');
    expect(io.stdout()).not.toContain('[31m');
    expect(io.stderr()).toBe('');
  });

  it('keeps retired layout boundaries in the inspect grid', async () => {
    const io = streams('aa\n|||\nbb');
    expect(
      await runCli(['canvas', 'read', '--source', '-', '--input', 'chargraph', '--no-ruler', '--json'], io.value)
    ).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({
      projection: 'canvas',
      columns: 3,
      rows: 3,
      text: 'aa\n|||\nbb',
    });
  });

  it('adds style evidence only when explicitly requested', async () => {
    const plain = streams('[31;1mStyled[0m plain');
    expect(await runCli(['canvas', 'read', '--source', '-', '--input', 'chardesk', '--no-ruler'], plain.value)).toBe(
      0
    );
    expect(plain.stdout()).not.toContain('styles:');

    const styled = streams('[31;1mStyled[0m plain');
    expect(
      await runCli(['canvas', 'read', '--source', '-', '--input', 'chardesk', '--no-ruler', '--styles'], styled.value)
    ).toBe(0);
    expect(styled.stdout()).toContain('styles:\n  0:0-5{fg:#800000;bold}');
    expect(styled.stdout()).not.toContain('[31;1m');
  });

  it('supports absolute inspect regions and reports invalid fallback projections', async () => {
    const region = streams('0123456789\nabcdefghij');
    expect(
      await runCli(
        ['canvas', 'read', '--source', '-', '--input', 'chardesk', '--region', '5,1,4,1', '--no-ruler'],
        region.value
      )
    ).toBe(0);
    expect(region.stdout()).toContain('view: x=5..8, y=1..1 · 4×1 cells');
    expect(region.stdout()).toContain('\nfghi\n');

    const invalid = streams('```mermaid\nnot-a-diagram\n```');
    expect(await runCli(['canvas', 'read', '--source', '-'], invalid.value)).toBe(1);
    expect(invalid.stdout()).toContain('read: invalid');
    expect(invalid.stderr()).toContain('warning');
  });

  it('rejects retired Blackboard input without writing a converted file', async () => {
    const cwd = await temporaryDirectory();
    await mkdir(join(cwd, 'gpu'));
    await writeFile(join(cwd, 'gpu/blackboard.yaml'), 'chardesk: blackboard/v1');
    for (const input of ['gpu', 'gpu/blackboard.yaml']) {
      const io = streams();
      expect(await runCli(['canvas', 'read', '--source', input], io.value, cwd)).toBe(1);
      expect(io.stderr()).toContain('retired-format');
      expect(io.stderr()).not.toContain('migrate');
    }
    expect(await runCli(['migrate', 'gpu', '-o', 'gpu.chardesk'], streams().value, cwd)).toBe(2);
    await expect(access(join(cwd, 'gpu.chardesk'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('renders stdin to an atomically replaceable PNG and reports JSON', async () => {
    const cwd = await temporaryDirectory();
    const io = streams('# Agent\n\n**Ready** 中文🙂');
    const args = ['export', '-', '-o', 'result.png', '--json'];

    await expect(runCli(args, io.value, cwd)).resolves.toBe(0);
    await expect(runCli(args, streams('# Updated').value, cwd)).resolves.toBe(0);
    const result = JSON.parse(io.stdout());
    expect(result).toMatchObject({
      status: 'rendered',
      inputMode: 'chargraph',
      renderer: 'markdown',
      diagnostics: [],
    });
    expect(Array.from((await readFile(join(cwd, 'result.png'))).slice(0, 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
  });

  it('detects .chardesk inputs and rejects diagnostics in strict mode', async () => {
    const cwd = await temporaryDirectory();
    await writeFile(join(cwd, 'board.chardesk'), '[31mRed[0m', 'utf8');
    const board = streams();
    expect(
      await runCli(['export', 'board.chardesk', '-o', 'board.png', '--json'], board.value, cwd)
    ).toBe(0);
    expect(JSON.parse(board.stdout())).toMatchObject({ inputMode: 'chardesk' });

    await writeFile(
      join(cwd, 'canonical.chardesk'),
      ['---', 'chardesk: document/v1', 'mode: freeform', '---', '[32mCanonical[0m'].join('\n'),
      'utf8'
    );
    const canonical = streams();
    expect(
      await runCli(
        ['export', 'canonical.chardesk', '-o', 'canonical.txt', '--json'],
        canonical.value,
        cwd
      )
    ).toBe(0);
    expect(await readFile(join(cwd, 'canonical.txt'), 'utf8')).toBe('Canonical');

    const invalid = streams('```mermaid\nnot-a-diagram\n```');
    expect(
      await runCli(['export', '-', '-o', 'invalid.png', '--strict', '--json'], invalid.value, cwd)
    ).toBe(1);
    expect(JSON.parse(invalid.stdout())).toMatchObject({ status: 'rejected' });
    await expect(access(join(cwd, 'invalid.png'))).rejects.toThrow();
  });

  it('recognizes unsupported canonical document modes', async () => {
    const io = streams(
      ['---', 'chardesk: document/v1', 'mode: slide', '---', '## Intro'].join('\n')
    );

    expect(await runCli(['canvas', 'read', '--source', '-', '--input', 'chardesk', '--json'], io.value)).toBe(1);
    expect(JSON.parse(io.stdout())).toMatchObject({
      status: 'error',
      code: 'unsupported-document-mode',
    });
  });

  it('writes inferred text formats and supports plain text on stdout', async () => {
    const cwd = await temporaryDirectory();
    for (const [filename, marker] of [
      ['result.chardesk', 'Ready'],
      ['result.ans', '\u001b['],
      ['result.txt', 'Ready 界'],
    ] as const) {
      const io = streams('**Ready** 界');
      expect(await runCli(['export', '-', '-o', filename, '--strict'], io.value, cwd)).toBe(0);
      expect(await readFile(join(cwd, filename), 'utf8')).toContain(marker);
    }
    const source = await readFile(join(cwd, 'result.chardesk'), 'utf8');
    expect(source).not.toContain('\u001b');
    expect(source).toContain('chardesk: document/v1');
    const document = parseCanvasDocument(source).document;
    expect(new Map(document.pages[0]!.grid).get('0,0')).toMatchObject({
      char: 'R', color: '#0969da', attrs: { bold: true },
    });

    const stdout = streams('**Ready** 界');
    expect(
      await runCli(['export', '-', '-o', '-', '--format', 'text', '--strict'], stdout.value, cwd)
    ).toBe(0);
    expect(stdout.stdout()).toBe('Ready 界');
    expect(stdout.stderr()).toBe('');
  });

  it('keeps usage and content failures on distinct exit codes', async () => {
    const usage = streams();
    expect(await runCli(['export', 'input.md'], usage.value)).toBe(2);
    expect(usage.stderr()).toContain('requires -o');

    const invalidUtf8 = streams(new Uint8Array([0xff]));
    expect(await runCli(['export', '-', '-o', 'unused.png', '--json'], invalidUtf8.value)).toBe(1);
    expect(JSON.parse(invalidUtf8.stdout())).toMatchObject({
      status: 'error',
      code: 'invalid-utf8',
    });
  });
});

it('inspects the document/v2 format saved by the terminal runtime', async () => {
  const cwd = await temporaryDirectory();
  const model = new FreeformEditorSession('A🦀界');
  try {
    await writeFile(
      join(cwd, 'terminal.chardesk'),
      serializeCanvasDocument(model.documents.getDocumentDraft()!, 'Terminal')
    );
    const output = streams();
    expect(await runCli(['canvas', 'read', '--source', 'terminal.chardesk', '--json'], output.value, cwd)).toBe(0);
    expect(output.stdout()).toContain('A🦀界');
  } finally {
    model.dispose();
  }
});

it('renders styled document/v2 cells saved by the terminal runtime to PNG', async () => {
  const cwd = await temporaryDirectory();
  const model = new FreeformEditorSession('\u001b[31mA🦀界\u001b[m');
  try {
    await writeFile(
      join(cwd, 'styled.chardesk'),
      serializeCanvasDocument(model.documents.getDocumentDraft()!, 'Styled')
    );
    const output = streams();
    expect(
      await runCli(
        ['export', 'styled.chardesk', '-o', 'styled.png', '--strict', '--json'],
        output.value,
        cwd
      )
    ).toBe(0);
    expect(JSON.parse(output.stdout())).toMatchObject({
      status: 'rendered',
      inputMode: 'chardesk',
      columns: 5,
      rows: 1,
      diagnostics: [],
    });
    expect(Array.from((await readFile(join(cwd, 'styled.png'))).slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  } finally {
    model.dispose();
  }
});
