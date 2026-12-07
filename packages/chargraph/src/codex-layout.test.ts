import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { layoutCharDeskTextRuns, parseCharDeskText } from "@chardesk/protocol";
import { copyCodexMarkdownRegion, importCodexTheme, listCodexThemes, renderCodexLayout } from "./codex-layout.js";
import { compileCharDeskText } from "./compiler.js";
import {
  createCanvasStyleResolver,
  createTextProfileMarkdownOptions,
  getCanvasColorOverrides,
  normalizeCharDeskTextRenderProfile,
  resolveCanvasTheme,
  updateCanvasColorOverride,
} from "./text-profile.js";

const source = `### 现在的架构

Agent → execute → 调用预置的 etf.board_rank(...)

\`\`\`python
result = etf.board_rank(
    date="2026-11-26",
    top_n=3,
    min_abs_change_pct=3,
)
\`\`\`\`

这段代码只填了日期、门槛和名次数。「先排还是先筛」由 board_rank 的实现决定。当前工具说明是先按板块取前三，再筛涨跌幅，所以这段代码回答的是另一个问题。当前的 etf.query 已经能查明细、能把一次查询的结果传给下一次查询，但我实测的脚本循环和排序写法被执行环境拒绝了。

[参考链接](https://example.com/chardesk) · 🦀
`;

it("preserves native Codex geometry, links, and visible syntax colors", async () => {
  const sample = readFileSync(
    new URL("../../../examples/codex-markdown-layout.chardesk", import.meta.url), "utf8"
  );
  const native = parseCharDeskText(sample.split("\n---\n").at(-1)!, { syntax: "ansi" });
  const rendered = await renderCodexLayout(source, { width: 80, theme: "dark" });
  const portable = layoutCharDeskTextRuns(rendered.fragments, { defaultStyle: { color: "#111111" } });
  const visibleColors = (cells: typeof native.cells) => cells.map(cell => ({
    ...cell,
    ...(cell.text === " " && !cell.attrs && !cell.href && !cell.bgColor
      ? { color: undefined } : {}),
  }));
  expect(portable.width).toBe(80);
  expect(portable.height).toBe(16);
  expect(visibleColors(portable.cells)).toEqual(visibleColors(native.cells));
  expect(rendered.headings).toEqual([{ row: 0, level: 3, label: "现在的架构" }]);
});

it("clips Codex annotations to a physical rectangle without joining unselected words", async () => {
  expect(await copyCodexMarkdownRegion("a**bc**", [0, 0, 2, 1])).toEqual({
    content: "a**b**", format: "markdown", mapped: true,
  });
  const list = "- First long sentence with several words";
  expect(await copyCodexMarkdownRegion(list, [0, 1, 12, 1], 12)).toEqual({
    content: "sentence", format: "markdown", mapped: true,
  });
  expect(await copyCodexMarkdownRegion(list, [0, 0, 12, 4], 12)).toMatchObject({
    content: "- First long sentence with several",
  });
  expect(await copyCodexMarkdownRegion(list, [2, 0, 4, 2], 12)).toEqual({
    content: "Firs\nsent", format: "text", mapped: false,
  });
  expect(await copyCodexMarkdownRegion("界", [1, 0, 1, 1])).toEqual({
    content: " ", format: "text", mapped: false,
  });
  expect(await copyCodexMarkdownRegion(list, [0, 40, 1, 1], 12)).toBeNull();
});

it("exposes Codex table copy policy and preserves blank code rows in the physical fallback", async () => {
  const table = "| Name | Note |\n| :--- | ---: |\n| **Apple** | long narrative content that wraps |\n| Pear | short |";
  expect(await copyCodexMarkdownRegion(table, [0, 0, 22, 8], 22)).toMatchObject({
    content: "| Name | Note |\n|:---|---:|\n| **Apple** | long narrative content that wraps |\n| Pear | short |",
    format: "markdown",
  });
  expect(await copyCodexMarkdownRegion(table, [0, 0, 9, 8], 22)).toMatchObject({
    content: "| Name |  |\n|:---|---:|\n| **Apple** |  |\n| Pear |  |",
    format: "markdown",
  });
  const code = ["```python", "if ready:", "    run()", "", "finish()", "```"].join("\n");
  expect(await copyCodexMarkdownRegion(code, [0, 0, 9, 4])).toEqual({
    content: "if ready:\n    run()\n         \nfinish() ", format: "text", mapped: true,
  });
});

it("keeps dark and light highlighting deterministic across consecutive pastes", async () => {
  const dark = await renderCodexLayout(source, { width: 80, theme: "dark" });
  const light = await renderCodexLayout(source, { width: 80, theme: "light" });
  expect(light.fragments.map(part => part.text)).toEqual(dark.fragments.map(part => part.text));
  expect(light.fragments).not.toEqual(dark.fragments);
  expect(await renderCodexLayout(source, { width: 80, theme: "dark" })).toEqual(dark);
});

it("anchors a wrapped heading once and keeps link ranges after wide text", async () => {
  const rendered = await renderCodexLayout(
    "### A heading with several words\n\nｶﾞ 🦀 [链接](https://example.com/)",
    { width: 12 }
  );
  expect(rendered.headings).toEqual([{ row: 0, level: 3, label: "A heading with several words" }]);
  const link = "https://example.com/";
  const cells = layoutCharDeskTextRuns(rendered.fragments).cells;
  expect(cells.filter(cell => cell.href === link).map(cell => cell.text).join(""))
    .toBe("链接" + link);
  expect(cells.find(cell => cell.text === "🦀")?.href).toBeUndefined();
});

it("loads named Codex themes through the shared paste profile without changing geometry", async () => {
  const names = await listCodexThemes();
  expect(names).toContain("catppuccin-mocha");
  expect(names).toContain("catppuccin-latte");
  expect(new Set(names).size).toBe(names.length);
  const content = source + "\n| 标题 | 参考链接 |\n|---|---|\n| 资料 | [打开](https://example.com/) |";
  const compile = async (id: string, themeMode: "dark" | "light" = "light") => {
    const profile = normalizeCharDeskTextRenderProfile({ canvasTheme: { kind: "builtin", id } });
    const result = await compileCharDeskText(content, {
      format: "markdown",
      markdown: createTextProfileMarkdownOptions(profile, { codexLayout: true, themeMode }),
    });
    return layoutCharDeskTextRuns(result.fragments);
  };
  const [dark, light] = await Promise.all([compile("catppuccin-mocha"), compile("catppuccin-latte")]);
  const geometry = (result: typeof dark) => result.cells.map(({ x, y, width, text, href }) =>
    ({ x, y, width, text, href }));
  expect(geometry(dark)).toEqual(geometry(light));
  expect(dark.cells).not.toEqual(light.cells);
  expect((await compile("catppuccin-mocha", "dark")).cells).toEqual(dark.cells);
  expect((await compile("catppuccin-latte", "dark")).cells).toEqual(light.cells);
  expect(normalizeCharDeskTextRenderProfile({}).canvasTheme).toEqual({ kind: "auto" });
});

it("imports the same TextMate theme under a stable ID and rejects invalid input", async () => {
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>name</key><string>Sample</string>
<key>settings</key><array><dict><key>settings</key><dict>
<key>foreground</key><string>#123456</string>
</dict></dict></array></dict></plist>`;
  const selection = await importCodexTheme(document, "example.tmTheme");
  expect(selection).toEqual(await importCodexTheme(document, "renamed.tmTheme"));
  expect(selection).toEqual(await importCodexTheme(new TextEncoder().encode(document), "example.tmTheme"));
  expect(selection.name).toBe("Sample");
  expect(selection.id).toMatch(/^tmtheme:[\da-f]{64}$/u);
  const rendered = await renderCodexLayout("Standard text", { selection });
  expect(rendered.fragments[0]).toMatchObject({ color: "#123456" });
  await expect(importCodexTheme("bad theme", "invalid.tmTheme")).rejects.toThrow("Invalid .tmTheme");
  await expect(importCodexTheme(Uint8Array.of(0xff), "invalid.tmTheme")).rejects.toThrow();
  await expect(importCodexTheme(document, "theme.xml")).rejects.toThrow("Expected a .tmTheme file");
});

it("migrates the saved theme and uses portable overrides ahead of the upstream palette", async () => {
  const profile = normalizeCharDeskTextRenderProfile({
    markdownTheme: { kind: "builtin", id: "catppuccin-mocha" },
    renderThemes: { light: { foreground: "#123456" } },
  });
  expect(profile.canvasTheme).toEqual({ kind: "builtin", id: "catppuccin-mocha" });
  const amended = { ...profile, ...updateCanvasColorOverride(profile, "foreground", "#abcdef") };
  const host = { foreground: "#ffffff", background: "#111111", grid: "#222222" };
  for (const mode of ["light", "dark"] as const) {
    const colors = await resolveCanvasTheme(amended.canvasTheme, host, getCanvasColorOverrides(amended, mode));
    expect(colors).toMatchObject({ foreground: "#abcdef", background: "#1e1e2e" });
  }
  const reset = { ...amended, ...updateCanvasColorOverride(amended, "foreground") };
  expect(await resolveCanvasTheme(reset.canvasTheme, host, getCanvasColorOverrides(reset, "light")))
    .toMatchObject({ foreground: "#cdd6f4", background: "#1e1e2e" });
  expect(await resolveCanvasTheme({ kind: "auto" }, host, {})).toMatchObject(host);
});

it("applies semantic and feature colors without changing Codex wrapping or table layout", async () => {
  const content = [
    "### 方案",
    "",
    "**bold** *em* ~~old~~ `code` [参考](https://example.com/)",
    "",
    "> 引用",
    "",
    "- [x] checked",
    "- [ ] unchecked",
    "",
    "---",
    "",
    "| 项目 | 内容 | 资料 | 样本 |",
    "| --- | --- | --- | --- |",
    "| 标题 | 包含长中文描述和若干单词 across multiple columns | [链接](https://example.org/) | a_very_long_unbroken_identifier_value |",
    "",
    "```python",
    "for item in items:",
    "    print(item)",
    "```",
  ].join("\n");
  const colors = {
    "strong": { foreground: "#112201" },
    "emphasis": { foreground: "#112202" },
    "strikethrough": { foreground: "#112203" },
    "inline-code": { foreground: "#112204", background: "#223301" },
    "link": { foreground: "#112205" },
    "heading": { marker: "#112206" },
    "blockquote": { marker: "#112207" },
    "task-list": { checked: "#112208", unchecked: "#112209" },
    "thematic-break": { foreground: "#112210" },
    "table": { "header.foreground": "#112211", "header.background": "#223302", separator: "#112212" },
  };
  const base = { mode: "markdown", canvasTheme: { kind: "builtin", id: "catppuccin-mocha" } };
  const overrides = {
    renderThemes: { light: { foreground: "#112213", accent: "#112214", link: "#112215" } },
    features: Object.fromEntries(Object.entries(colors).map(([id, light]) =>
      [`markdown.${id}`, { colors: { light } }]
    )),
  };
  const compile = async (profile: object) => {
    const markdown = createTextProfileMarkdownOptions(normalizeCharDeskTextRenderProfile(profile), {
      codexLayout: true,
    });
    const result = await compileCharDeskText(content, { format: "markdown", markdown });
    expect(result.diagnostics).toEqual([]);
    return layoutCharDeskTextRuns(result.fragments).cells;
  };
  const geometry = (cells: Awaited<ReturnType<typeof compile>>) => cells.map(({ x, y, text, href }) =>
    [x, y, text, href]);
  for (const markdownWrapWidth of [60, 80]) {
    const profile = { ...base, markdownWrapWidth };
    const [original, customized] = await Promise.all([compile(profile), compile({ ...profile, ...overrides })]);
    expect(geometry(customized)).toEqual(geometry(original));
    for (const foreground of Object.values(colors).flatMap(Object.values).filter(value => !value.startsWith("#2233")))
      expect(customized.find(cell => cell.color === foreground)).toBeDefined();
    for (const background of ["#223301", "#223302"])
      expect(customized.find(cell => cell.bgColor === background)).toBeDefined();
    expect(customized.some(cell => cell.color === "#112213")).toBe(true);
    expect(customized.some(cell => cell.color === "#112214")).toBe(true);
    expect(customized.filter(cell => cell.href).every(cell => cell.color === "#112205")).toBe(true);
  }
});

it("recolors the same wrapped Markdown cells using the active theme’s roles and syntax scopes", async () => {
  const content = [
    "### 🦀 Survey",
    "",
    "Plain **bold** and `inline code` [link](https://example.com).",
    "",
    "| A | B |",
    "|---|---|",
    "| 界 | Text |",
    "",
    "```python",
    'for item in ["Vega"]:',
    "    print(item)",
    "```",
  ].join("\n");
  const compile = async (id: string, bgColor?: string) => {
    const profile = normalizeCharDeskTextRenderProfile({
      canvasTheme: { kind: "builtin", id },
      features: bgColor ? { "markdown.inline-code": { colorOverrides: { background: bgColor } } } : {},
    });
    const canvasColors = await resolveCanvasTheme(profile.canvasTheme, {}, {});
    const result = await compileCharDeskText(content, {
      format: "markdown",
      markdown: createTextProfileMarkdownOptions(profile, {
        codexLayout: true, trackCanvasStyles: true, canvasColors,
      }),
    });
    expect(result.diagnostics).toEqual([]);
    return {
      cells: layoutCharDeskTextRuns(result.fragments).cells,
      resolve: await createCanvasStyleResolver(profile, { themeMode: "light", canvasColors }),
    };
  };
  const dark = await compile("catppuccin-mocha", "#224466");
  const light = await compile("catppuccin-latte");
  expect(dark.cells.filter(cell => cell.foregroundRef?.startsWith("scope:")).length).toBeGreaterThan(4);
  expect(dark.cells.some(cell => cell.backgroundRef === "role:inline-code" && cell.bgColor === "#224466")).toBe(true);
  expect(dark.cells.filter(cell => cell.href).every(cell => cell.foregroundRef === "role:link")).toBe(true);
  const geometry = (cells: typeof dark.cells) => cells.map(({ x, y, width, text, href }) => [x, y, width, text, href]);
  expect(geometry(dark.cells)).toEqual(geometry(light.cells));
  const project = (cells: typeof dark.cells, resolve: typeof dark.resolve) => cells.map((cell) => [
    cell.foregroundRef ? resolve(cell.foregroundRef, "foreground") : cell.color,
    cell.backgroundRef ? resolve(cell.backgroundRef, "background") : cell.bgColor,
  ]);
  const lightColors = project(dark.cells, light.resolve);
  expect(lightColors).toEqual(project(light.cells, light.resolve));
  expect(lightColors).not.toEqual(project(dark.cells, dark.resolve));
  expect(light.resolve("role:inline-code", "background")).toBeNull();
  for (const cell of light.cells.filter(cell => cell.foregroundRef?.startsWith("scope:"))) {
    expect(light.resolve(cell.foregroundRef!, "foreground")).toBe(cell.color);
  }
});


it("uses Markdown role colors when a named theme supplies only the plain foreground", async () => {
  const canvasTheme = { kind: "builtin", id: "dracula" } as const;
  const profile = normalizeCharDeskTextRenderProfile({ canvasTheme });
  const canvasColors = await resolveCanvasTheme(canvasTheme, {}, {});
  const resolve = await createCanvasStyleResolver(profile, { themeMode: "dark", canvasColors });
  const foreground = resolve("role:foreground", "foreground");
  expect(foreground).toBe("#f8f8f2");
  for (const role of ["inline-code", "heading-marker", "blockquote-marker", "strong"]) {
    expect(resolve(`role:${role}`, "foreground")).toBeDefined();
    expect(resolve(`role:${role}`, "foreground")).not.toBe(foreground);
    expect(resolve(`role:graph-${role}`, "foreground")).toBe(resolve(`role:${role}`, "foreground"));
  }
});

it("honors an explicit markup color that equals the theme foreground and falls back on missing scopes", async () => {
  const source = `<?xml version="1.0" encoding="UTF-8"?>
  <plist version="1.0"><dict><key>name</key><string>Equal foreground</string>
  <key>settings</key><array>
    <dict><key>settings</key><dict><key>foreground</key><string>#eeeeee</string>
    <key>background</key><string>#222222</string></dict></dict>
    <dict><key>scope</key><string>markup.bold.markdown</string>
    <key>settings</key><dict><key>foreground</key><string>#eeeeee</string></dict></dict>
  </array></dict></plist>`;
  const canvasTheme = await importCodexTheme(source, "equal.tmTheme");
  const profile = normalizeCharDeskTextRenderProfile({ canvasTheme });
  const canvasColors = await resolveCanvasTheme(canvasTheme, {}, {});
  const options = { themeMode: "dark", canvasColors } as const;
  const resolve = await createCanvasStyleResolver(profile, options);
  expect(resolve("role:strong", "foreground")).toBe("#eeeeee");
  expect(resolve("role:inline-code", "foreground")).not.toBe("#eeeeee");

  const rendered = await compileCharDeskText("> Quoted `ready`\n\n**Bold**", {
    format: "markdown",
    markdown: createTextProfileMarkdownOptions(profile, {
      ...options, codexLayout: true, trackCanvasStyles: true,
    }),
  });
  for (const [text, role] of [["Quoted", "blockquote"], ["ready", "inline-code"], ["Bold", "strong"]]) {
    expect(rendered.fragments.find(fragment => fragment.text.includes(text!))).toMatchObject({
      foregroundRef: `role:${role}`, color: resolve(`role:${role}`, "foreground"),
    });
  }
});

it("uses the host accent for Automatic Markdown bold in both compilation and color projection", async () => {
  const canvasColors = { foreground: "#182838", background: "#fafafa" };
  const profile = normalizeCharDeskTextRenderProfile(undefined);
  const options = { themeMode: "light", canvasColors } as const;
  const resolve = await createCanvasStyleResolver(profile, options);
  expect(resolve("role:foreground", "foreground")).toBe("#182838");
  expect(resolve("role:strong", "foreground")).toBe("#0969da");
  expect(resolve("role:graph-strong", "foreground")).toBe("#0969da");

  const rendered = await compileCharDeskText("Plain **bold**", {
    format: "markdown",
    markdown: createTextProfileMarkdownOptions(profile, {
      ...options, codexLayout: true, trackCanvasStyles: true,
    }),
  });
  expect(rendered.fragments.find(fragment => fragment.text === "bold")).toMatchObject({
    foregroundRef: "role:strong", color: "#0969da", attrs: { bold: true },
  });

  const custom = normalizeCharDeskTextRenderProfile({
    features: { "markdown.strong": { colorOverrides: { foreground: "#aa0055" } } },
  });
  const native = await createCanvasStyleResolver(custom, { ...options, inheritTerminalColors: true });
  expect(native("role:foreground", "foreground")).toBeNull();
  expect(native("role:strong", "foreground")).toBe("#aa0055");
});
