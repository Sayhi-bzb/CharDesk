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
  at: [10, 6], content: source.rows().join("\\n"), format: "raw", writeMode: "replace",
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
  'read_limit', 'invalid_input', 'invalid_input',
];
