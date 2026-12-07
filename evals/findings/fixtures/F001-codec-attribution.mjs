import assert from 'node:assert/strict';
import { createGridMapSource } from '@chardesk/cell-plane/grid-source';
import { exportToCharDesk } from '@chardesk/cell-plane/text';
import { parseCharDeskDocumentEnvelope } from '@chardesk/document';
import { parseCanvasDocument, serializeCanvasDocument } from '@chardesk/editor-core/documentText';
import { parseCharDeskText } from '@chardesk/protocol';

const input = [
  ['0,0', { char: 'A', color: '#000000', attrs: { bold: true } }],
  ['5,0', { char: 'B', color: '#000000' }],
];
const summarizeGrid = grid => grid.map(([key, cell]) => [key, cell.char, cell.attrs?.bold === true]);
const summarizeProtocol = body => parseCharDeskText(body, { syntax: 'ansi' }).cells
  .map(cell => [`${cell.x},${cell.y}`, cell.text, cell.attrs?.bold === true]);

const draft = {
  id: 'F001',
  mode: 'freeform',
  activePageId: 'page',
  pages: [{ id: 'page', kind: 'cell-plane', grid: input }],
};
const emittedByCellPlane = exportToCharDesk(createGridMapSource(new Map(input)));
const nativeSource = serializeCanvasDocument(draft);
const nativeBody = parseCharDeskDocumentEnvelope(nativeSource, { allowCanvasMetadata: true }).body;
const decodedProtocol = summarizeProtocol(nativeBody);
const restored = summarizeGrid(parseCanvasDocument(nativeSource).document.pages[0].grid);
const resetBeforeGap = '[1mA[0m    B';
const protocolControl = summarizeProtocol(resetBeforeGap);

assert.deepEqual(summarizeGrid(input), [['0,0', 'A', true], ['5,0', 'B', false]]);
assert.equal(emittedByCellPlane, '[1mA    [0mB');
assert.equal(nativeBody, emittedByCellPlane);
assert.deepEqual(restored, decodedProtocol);
assert.deepEqual(restored.filter(([, , bold]) => bold).map(([key]) => key), [
  '0,0', '1,0', '2,0', '3,0', '4,0',
]);
assert.deepEqual(protocolControl.filter(([, , bold]) => bold).map(([key]) => key), ['0,0']);

console.log(JSON.stringify({
  input: summarizeGrid(input),
  emittedByCellPlane,
  nativeBody,
  decodedProtocol,
  restored,
  resetBeforeGap,
  protocolControl,
}, null, 2));
