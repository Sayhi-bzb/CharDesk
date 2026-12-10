export const canvasCodeDraftScript = `
const { matches } = await canvas.search({ query: "警告", bounds: [0, 0, 4, 2] });
for (const { bounds } of matches) {
  await canvas.fill({ bounds, style: { color: "#ff0000" } });
}
const view = await canvas.read({ bounds: [0, 0, 4, 2], include: ["storedStyle"] });
return view.cells().map(({ x, y, char, storedStyle }) => ({ x, y, char, color: storedStyle.color }));
`;

export const canvasCodeDraftCells = [
  { x: 0, y: 0, char: '警', color: '#ff0000' },
  { x: 2, y: 0, char: '告', color: '#ff0000' },
  { x: 0, y: 1, char: '警', color: '#ff0000' },
  { x: 2, y: 1, char: '告', color: '#ff0000' },
];

export const canvasCodeRows = ['  你🦀  ', '        ', ' A      '];
export const canvasCodeRowsScript = `
const source = await canvas.read({ bounds: [-4, -2, 8, 3] });
const { bounds } = await canvas.write({
  at: [10, 6], content: source.rows().join("\\n"), format: "text", writeMode: "replace",
});
const copy = await canvas.read({ bounds });
return { source: source.rows(), copy: copy.rows(), bounds: copy.viewport };
`;

export const canvasCodeConditionalEraseScript = `
const { bounds } = await canvas.write({ at: [20, 5], content: "scratch" });
const rows = (await canvas.read({ bounds })).rows();
if (rows[0] === "scratch") await canvas.erase({ bounds });
const after = await canvas.read({ bounds });
return { before: rows, after: after.rows() };
`;

export const canvasCodeRegionErrorsScript = `
const operations = [
  () => canvas.read({ bounds: [0, 0, 1, 1], viewport: [0, 0, 1, 1] }),
  () => canvas.search({ query: "x", bounds: [0, 0, 1, 1], viewport: [0, 0, 1, 1] }),
  () => canvas.fill({ bounds: [0, 0, 1, 1], at: [0, 0], style: {} }),
  () => canvas.erase({ bounds: [0, 0, 1, 1], size: [1, 1] }),
  async () => (await canvas.read({ bounds: [0, 0, 301, 1] })).rows(),
  () => canvas.read({ bounds: [0, 0, 1, 0] }),
  () => canvas.read({ representation: "rows" }),
  () => canvas.withOrigin([0, 0.5]),
  () => canvas.withOrigin([Number.MAX_SAFE_INTEGER, 0]).write({ at: [1, 0], content: 'X' }),
  () => canvas.withOrigin([-4, 2]).read({ bounds: [0, 0, 1, 0] }),
];
const codes = [];
for (const operation of operations) {
  try { await operation(); }
  catch (error) { codes.push(error.code); }
}
return codes;
`;

export const canvasCodeRegionErrors = [
  'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input',
  'read_limit', 'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input',
];

export const canvasCodeOriginScript = (x: number, y: number) => `
const origin = [${x}, ${y}];
const block = canvas.withOrigin(origin);
const other = canvas.withOrigin([${x} + 10, ${y}]);
origin[0] = 0;
const { bounds } = await block.write({ at: [0, 0], content: '界🦀🦀' });
await other.write({ at: [0, 0], content: '🦀' });
const { matches } = await block.search({ query: '🦀', bounds: [0, 0, 6, 1] });
const resumed = await block.search({ query: '🦀', viewport: [0, 0, 6, 1], after: matches[0].origin });
await block.fill({ bounds: [0, 0, 2, 1], style: { color: '#ff0000' } });
await block.erase({ at: [5, 0], size: [1, 1] });
const local = await block.read({ bounds: [0, 0, 6, 1], include: ['storedStyle'] });
const absolute = await canvas.read({ bounds });
return {
  viewport: local.viewport,
  rows: local.rows(),
  absoluteRows: absolute.rows(),
  color: local.cells()[0].storedStyle.color,
  matchingOrigins: matches.map(match => match.origin),
  resumedOrigins: resumed.matches.map(match => match.origin),
};
`;

export const canvasCodeOriginResult = (x: number, y: number) => ({
  viewport: [x, y, 6, 1],
  rows: ['界🦀  '],
  absoluteRows: ['界🦀  '],
  color: '#ff0000',
  matchingOrigins: [[x + 2, y], [x + 4, y]],
  resumedOrigins: [[x + 4, y]],
});
