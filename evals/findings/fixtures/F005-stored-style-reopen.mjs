import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCharDeskDocumentEnvelope, serializeCharDeskDocumentEnvelope } from '@chardesk/document';
import { parseCanvasDocument } from '@chardesk/editor-core/documentText';
import { resolveAppPaths } from '../../../packages/local-runtime/src/appPaths.ts';
import { localCapabilities } from '../../../packages/local-runtime/src/capabilities.ts';
import { LocalSessions } from '../../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../../packages/local-runtime/src/workspace.ts';

const dir = await mkdtemp(join(tmpdir(), 'chardesk-F005-'));
const paths = resolveAppPaths({ environment: { CHARDESK_HOME: join(dir, 'home') } });
const viewport = [0, 0, 4, 2];
const read = async (tools) => {
  const result = await tools.execute('canvas_read', {
    viewport, level: 'exact', format: 'text', include: ['storedStyle', 'semantics', 'appearance'],
  });
  assert.ok(result.spans, JSON.stringify(result));
  return { content: result.content, spans: result.spans };
};
const row = (grid) => [0, 1, 2, 3].map(x => grid.get(`${x},1`) ?? null);
const coverage = (read, y, x) => read.spans.find(span => span.y === y && span.x <= x && x < span.x + span.width)?.attributes;

async function auditRun002() {
  const evidence = new URL('../../runs/pi-tui-human-handoff-002/evidence/', import.meta.url);
  const load = async name => JSON.parse(await readFile(new URL(`${name}.json`, evidence), 'utf8'));
  const [before, human, live, reopened] = await Promise.all(['before', 'human-live', 'live', 'reopened'].map(load));
  for (const x of [4, 5, 6, 7]) {
    assert.equal(coverage(before, 3, x).storedStyle.foregroundMode, undefined);
    assert.equal(coverage(human, 3, x).storedStyle.foregroundMode, 'theme');
    assert.equal(coverage(live, 3, x).storedStyle.foregroundMode, 'theme');
  }
  assert.equal(reopened.content, live.content);
  const modeAdded = [], coverageLost = [];
  for (const { x, y, width } of live.spans) {
    for (let column = x; column < x + width; column++) {
      const previous = coverage(live, y, column);
      const next = coverage(reopened, y, column);
      if (next === undefined) {
        assert.deepEqual(previous.storedStyle, { color: '#000000' });
        coverageLost.push([column, y]);
      } else if (previous.storedStyle.foregroundMode !== next.storedStyle.foregroundMode) {
        assert.equal(previous.storedStyle.foregroundMode, undefined);
        assert.deepEqual(next, { ...previous, storedStyle: { ...previous.storedStyle, foregroundMode: 'theme' } });
        modeAdded.push([column, y]);
      }
    }
  }
  assert.equal(modeAdded.length, 161);
  assert.deepEqual(coverageLost, Array.from({ length: 20 }, (_, i) => [8 + i, 8]));
  const calls = (await readFile(new URL('tool-calls.jsonl', evidence), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const lastWrite = calls.findLast(call => call.tool === 'canvas_write');
  assert.equal(lastWrite.code, 0);
  assert.deepEqual(lastWrite.input, { at: [8, 8], content: ' '.repeat(20), format: 'raw', writeMode: 'replace' });
  return { themeModeBeforeAgent: { x: 4, y: 3, width: 4 }, modeAddedColumns: modeAdded.length, coverageLost: { x: 8, y: 8, width: coverageLost.length }, lastWrite: lastWrite.input };
}

async function exercise(name, { type = false, style } = {}) {
  const path = join(dir, `${name}.chardesk`);
  const initial = 'H\nA';
  await writeFile(path, serializeCharDeskDocumentEnvelope({ mode: 'freeform', title: name, body: initial }));
  const sessions = await LocalSessions.open(paths);
  const workspace = TerminalWorkspace.empty();
  let reopened;
  try {
    await sessions.attach(workspace);
    await sessions.openPath(path);
    const tools = localCapabilities(workspace, sessions);
    if (type) {
      assert.deepEqual(workspace.model.cursor, { x: 0, y: 0 });
      workspace.model.beginInsert();
      workspace.model.insert('H');
      assert.equal(workspace.model.plane.get({ x: 0, y: 0 }).foregroundMode, 'theme');
    }
    const written = await tools.execute('canvas_write', {
      at: [1, 1], content: '   ', format: 'text', writeMode: 'replace', ...(style ? { style } : {}),
    });
    assert.equal(written.persistence, 'saved', JSON.stringify(written));
    const liveGrid = new Map(workspace.model.documents.getDocumentDraft().pages[0].grid);
    const liveRead = await read(tools);
    const source = await readFile(path, 'utf8');
    const envelope = parseCharDeskDocumentEnvelope(source, { allowCanvasMetadata: true });
    const decodedGrid = new Map(parseCanvasDocument(source).document.pages[0].grid);
    reopened = await TerminalWorkspace.open(path);
    const reopenedRead = await read(localCapabilities(reopened, sessions));
    assert.equal(reopenedRead.content, liveRead.content);
    return {
      typedCell: liveGrid.get('0,0'),
      liveCells: row(liveGrid), liveRead,
      encoded: { version: envelope.canvas.version, body: envelope.body },
      decodedCells: row(decodedGrid), reopenedRead,
    };
  } finally {
    reopened?.dispose();
    await sessions.dispose();
    workspace.dispose();
  }
}

try {
  const v1 = await exercise('raw-spaces-v1');
  const v2 = await exercise('same-body-with-typed-theme-cell', { type: true });
  const styled = await exercise('bold-spaces-v2', { type: true, style: { attrs: { bold: true } } });
  for (const result of [v1, v2, styled]) {
    assert.equal(result.liveCells[0].foregroundMode, undefined);
    assert.deepEqual(result.liveCells.slice(1).map(cell => cell.char), [' ', ' ', ' ']);
    assert.deepEqual(coverage(result.liveRead, 1, 3).storedStyle, {
      color: '#000000', ...(result === styled ? { attrs: { bold: true } } : {}),
    });
    const before = coverage(result.liveRead, 1, 0);
    const after = coverage(result.reopenedRead, 1, 0);
    assert.equal(before.storedStyle.foregroundMode, undefined);
    assert.equal(after.storedStyle.foregroundMode, result.decodedCells[0].foregroundMode);
    assert.deepEqual(after.appearance, before.appearance);
    assert.deepEqual(after.semantics, before.semantics);
  }
  assert.deepEqual(v1.encoded, { version: 1, body: 'H\nA' });
  assert.deepEqual(v2.encoded, { version: 2, body: v1.encoded.body });
  assert.equal(v1.typedCell.foregroundMode, undefined);
  assert.equal(v2.typedCell.foregroundMode, 'theme');
  assert.equal(v1.decodedCells[0].foregroundMode, undefined);
  assert.equal(v2.decodedCells[0].foregroundMode, 'theme');
  for (const result of [v1, v2]) {
    assert.deepEqual(result.decodedCells.slice(1), [null, null, null]);
    assert.equal(coverage(result.reopenedRead, 1, 3), undefined);
  }
  assert.equal(styled.encoded.version, 2);
  assert.equal(styled.decodedCells[0].foregroundMode, 'theme');
  assert.match(styled.encoded.body, /\[1m {3}/);
  assert.deepEqual(styled.decodedCells.slice(1).map(cell => cell.attrs?.bold), [true, true, true]);
  assert.deepEqual(coverage(styled.reopenedRead, 1, 3).storedStyle, {
    ...coverage(styled.liveRead, 1, 3).storedStyle, foregroundMode: 'theme',
  });
  console.log(JSON.stringify({ run002: await auditRun002(), v1, v2, styled }, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
