async function paintBand([left, top, width, height], draw) {
  const sgr = (rgb) => rgb.map(v => Math.round(Math.min(255, Math.max(0, v)))).join(';');
  let ansi = "";
  for (let y = 0; y < height; y++) {
    if (y) ansi += "\n";
    let style = "";
    for (let x = 0; x < width; x++) {
      const upper = draw(x, y * 2, width, height * 2);
      const lower = draw(x, y * 2 + 1, width, height * 2);
      const next = sgr(upper) + ";48;2;" + sgr(lower);
      if (next !== style) ansi += "\x1b[38;2;" + next + "m";
      style = next;
      ansi += "▀";
    }
    ansi += "\x1b[0m";
  }
  const result = await canvas.write({ at: [left, top], format: "ansi", content: ansi, writeMode: "patch" });
  return { bounds: result.bounds, writtenCells: result.writtenCells };
}
