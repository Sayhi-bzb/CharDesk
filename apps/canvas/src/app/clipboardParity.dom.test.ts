import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { createApplicationEditorHost } from "@/app/compositionRoot";
import { FreeformEditorSession } from "@chardesk/editor-core/runtime";
import { parseCanvasDocument } from "@chardesk/editor-core/documentText";
import {
  buildRichClipboardHtml,
  parseRichClipboardHtml,
} from "@chardesk/editor-core/clipboard/rich";
import { createCanvasVisualThemeFixture } from "@/shared/canvas-appearance/test-theme";
import { toCanvasVisual } from "@/shared/cell-rendering/canvas-drawing";
import codexMarkdownLayout from "../../../../examples/codex-markdown-layout.chardesk?raw";

test("Web copy → native rich paste → native copy → Web paste retains wide glyph styles, links and undo", async () => {
  const host = createApplicationEditorHost(),
    terminal = new FreeformEditorSession();
  const formats = new Map<string, string>();
  let html = "";
  const finish = async (result: ReturnType<typeof terminal.commands.paste>) => {
    if (result.status !== "pending") throw new Error("Expected clipboard continuation");
    expect((await result.completion).succeeded).toBe(true);
  };
  try {
    const cell = {
      char: "🦀",
      color: "#123456",
      bgColor: "#abcdef",
      foregroundRef: "role:link",
      backgroundRef: "role:inline-code",
      attrs: { bold: true as const, underline: true as const },
      href: "https://example.com",
    };
    const canvas = host.canvas;
    canvas.commands.grid.replace([["-3,0", cell]]);
    canvas.commands.staticGrid.setSelectionRange({ start: { x: -2, y: 0 }, end: { x: -2, y: 0 } });
    const availability = vi.spyOn(canvas.queries, "canCopyOrCut");
    const copied = host.editor.commands.execute("copy", {
      clipboardEvent: {
        preventDefault() {},
        clipboardData: { setData: (type: string, value: string) => formats.set(type, value) },
      } as unknown as ClipboardEvent,
    }, "clipboard-event");
    if (copied.status !== "pending") throw new Error("Expected clipboard continuation");
    expect(await copied.completion).toMatchObject({ succeeded: true });
    expect(availability).not.toHaveBeenCalled();
    html = formats.get("text/html")!;
    terminal.configureClipboard({
      read: async () => parseRichClipboardHtml(html) ?? { error: "unsupported-data" },
      write: async (payload) => {
        html = buildRichClipboardHtml(payload)!;
        return { status: "written" };
      },
    });
    await finish(terminal.commands.paste());
    expect(terminal.plane.get({ x: 0, y: 0 })).toEqual(cell);
    expect(terminal.plane.get({ x: 1, y: 0 })).toBeUndefined();
    await finish(terminal.commands.copy({ rich: true }));
    canvas.commands.staticGrid.setActiveCell({ x: 4, y: 2 });
    expect(
      await canvas.commands.selection.paste({
        eventDataTransfer: {
          getData: (type: string) =>
            type === "text/html" ? html : type === "text/plain" ? "🦀" : "",
        } as DataTransfer,
      })
    ).toMatchObject({ status: "applied", changed: true });
    expect(canvas.getState().contentSurface.reader.get({ x: 4, y: 2 })).toEqual(cell);
    expect(canvas.getState().contentSurface.reader.get({ x: 5, y: 2 })).toBeUndefined();
    canvas.commands.history.undo();
    expect(canvas.getState().contentSurface.reader.get({ x: 4, y: 2 })).toBeUndefined();
    expect(canvas.getState().contentSurface.reader.get({ x: -3, y: 0 })).toEqual(cell);
  } finally {
    terminal.dispose();
    await host.dispose();
  }
});

test("Web clipboard availability and preparation stay bounded for billion-row ranges", async () => {
  const host = createApplicationEditorHost();
  try {
    const canvas = host.canvas;
    canvas.commands.grid.replace([["0,0", { char: "A", color: "#000000" }]]);
    canvas.commands.staticGrid.setSelectionRange({
      start: { x: 0, y: 0 },
      end: { x: 0, y: 1_000_000_000 },
    });
    expect(await canvas.commands.selection.copy()).toMatchObject({
      status: "failed",
      reason: "prepare-failed",
    });
    expect(await canvas.commands.selection.cut()).toMatchObject({
      status: "failed",
      reason: "prepare-failed",
    });
    expect(canvas.getState().contentSurface.reader.get({ x: 0, y: 0 })?.char).toBe("A");
  } finally {
    await host.dispose();
  }
});

test("Web Markdown paste fits a CJK table to the configured width and keeps links", async () => {
  const host = createApplicationEditorHost();
  const source = [
    "| Skill 的分支 | 具体借鉴了什么 |",
    "|---|---|",
    `| **找一批 ETF** | ${"确定候选范围 → 规范化条件 → 筛选 → 核验结果。".repeat(4)} [参考链接](https://example.com) |`,
    "| **比较已知几只** | 先看投资敞口和基准，再查收益和风险。 |",
  ].join("\n");
  try {
    const { canvas, textRendering } = host;
    canvas.commands.grid.replace([]);
    const paste = () => canvas.commands.selection.paste({
      eventDataTransfer: {
        getData: (type: string) => type === "text/plain" ? source : "",
      } as DataTransfer,
    });
    for (const width of [80, 60]) {
      textRendering.setProfile({ ...textRendering.getProfile(), markdownWrapWidth: width });
      canvas.commands.staticGrid.setActiveCell({ x: 0, y: 0 });
      expect(await paste()).toMatchObject({ status: "applied", changed: true });
      const reader = canvas.getState().contentSurface.reader;
      const bounds = reader.getContentBounds();
      expect(bounds?.width).toBeLessThanOrEqual(width);
      expect(bounds?.height).toBeGreaterThan(5);
      expect([...reader.materialize().values()].some(cell => cell.href === "https://example.com")).toBe(true);
      canvas.commands.history.undo();
    }
    textRendering.setProfile({ ...textRendering.getProfile(), markdownWrapEnabled: false });
    expect(await paste()).toMatchObject({ status: "applied", changed: true });
    expect(canvas.getState().contentSurface.reader.getContentBounds()?.width).toBeGreaterThan(80);
  } finally {
    await host.dispose();
  }
});

test("Web and Terminal open the same prelaid Codex Markdown grid", async () => {
  const host = createApplicationEditorHost();
  const { document } = parseCanvasDocument(codexMarkdownLayout);
  const terminal = new FreeformEditorSession("", { document });
  try {
    await host.canvas.commands.sessions.import(codexMarkdownLayout);
    const web = host.canvas.getState().contentSurface.reader;
    expect(web.getContentBounds()).toEqual({ x: 0, y: 0, width: 80, height: 16 });
    expect(web.materialize()).toEqual(terminal.plane.materialize());
    terminal.resize(30, 12);
    const frame = terminal.frame();
    expect(frame.viewport).toMatchObject({ width: 30, height: 12 });
    expect(frame.source.get({ x: 42, y: 15 })?.char).toBe("🦀");
    expect(web.materialize()).toEqual(terminal.plane.materialize());
    expect(web.get({ x: 0, y: 15 })).toMatchObject({
      char: "参",
      href: "https://example.com/chardesk",
    });
    expect(web.get({ x: 42, y: 15 })?.char).toBe("🦀");
    expect(document.pages[0]?.anchors?.[0]).toMatchObject({ label: "现在的架构" });
  } finally {
    terminal.dispose();
    await host.dispose();
  }
});

test.each([
  { name: "plain Markdown", carrier: "plain", mode: undefined, wraps: true, markdown: true },
  { name: "plain Markdown with wrapping disabled", carrier: "plain", mode: undefined, wrapEnabled: false, wraps: false, markdown: true },
  { name: "HTML-only preformatted Markdown source", carrier: "html", mode: undefined, wraps: false, markdown: false },
  { name: "matching HTML and plain text with default paste", carrier: "both", mode: undefined, wraps: false, markdown: false },
  { name: "matching HTML and plain text with explicit Auto", carrier: "both", mode: "auto", wraps: true, markdown: true },
  { name: "matching HTML and plain text with explicit Markdown", carrier: "both", mode: "markdown", wraps: true, markdown: true },
] as const)("Web paste handles $name", async (scenario) => {
  const { carrier, mode, wraps, markdown } = scenario;
  const host = createApplicationEditorHost();
  const prose = "这段代码只填了日期、门槛和名次数。".repeat(8);
  const source = [
    "### 现在的架构",
    "",
    "```python",
    'result = etf.board_rank(date="2026-11-26", top_n=3)',
    "````",
    "",
    prose,
  ].join("\n");
  try {
    const { canvas, textRendering } = host;
    const profile = textRendering.getProfile();
    textRendering.setProfile({
      ...profile,
      mode: "auto",
      markdownWrapEnabled: scenario.wrapEnabled ?? true,
      markdownWrapWidth: 80,
    });
    canvas.commands.grid.replace([]);
    canvas.commands.staticGrid.setActiveCell({ x: 0, y: 0 });
    const result = await canvas.commands.selection.paste({
      rendererMode: mode,
      eventDataTransfer: {
        getData: (type: string) => {
          if (type === "text/plain" && carrier !== "html") return source;
          if (type === "text/html" && carrier !== "plain") return `<pre>${source}</pre>`;
          return "";
        },
      } as DataTransfer,
    });
    expect(result).toMatchObject({ status: "applied", changed: true });
    const reader = canvas.getState().contentSurface.reader;
    const bounds = reader.getContentBounds();
    expect(bounds).toBeDefined();
    expect(bounds!.width <= 80).toBe(wraps);
    const cells = [...reader.materialize()];
    expect(cells.some(([, cell]) => cell.char === "`")).toBe(!markdown);
    const proseRows = new Set(cells.filter(([, cell]) => cell.char === "这").map(([key]) => key.split(",")[1]));
    expect(proseRows.size > 1).toBe(wraps);
    const codeRow = cells.find(([, cell]) => cell.char === "=")?.[0].split(",")[1];
    expect(codeRow).toBeDefined();
    const codeColors = new Set(cells.filter(([key]) => key.split(",")[1] === codeRow).map(([, cell]) => cell.color));
    expect(codeColors.size > 1).toBe(markdown);
  } finally {
    await host.dispose();
  }
});

test.each(["text/plain", "text/html"] as const)(
  "Web recolors %s pasted under Light and uses the new theme immediately for another paste",
  async (carrier) => {
    const bytes = await readFile(resolve(process.cwd(), "../../packages/chargraph/src/codex-layout.wasm"));
    const fetchAsset = globalThis.fetch;
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).endsWith("/codex-layout.wasm")
        ? Promise.resolve(new Response(bytes))
        : fetchAsset(input, init)
    );
    const host = createApplicationEditorHost();
    try {
      const { canvas, canvasAppearance, textRendering } = host;
      const waitForTheme = async (background: string) => {
        await vi.waitFor(() => {
          const palette = canvasAppearance.getSnapshot().palette;
          expect(palette.background).toBe(background);
          expect(palette.resolveColor).toBeDefined();
        });
        return canvasAppearance.getSnapshot().palette;
      };
      const lightBackground = "oklch(0.975 0.002 286)";
      canvasAppearance.sync("light", createCanvasVisualThemeFixture({
        canvas: { artifact: { foreground: "oklch(0.141 0.005 286)", background: lightBackground, grid: "#dedede" } },
      }));
      const light = await waitForTheme(lightBackground);
      canvas.commands.grid.replace([["30,0", { char: "A", color: "#ca4832" }]]);
      const source = "Survey **stars**\n\n```python\nfor star in stars:\n    print(star)\n```";
      const rendered = "Survey stars\n\nfor star in stars:\n    print(star)";
      const html = '<p>Survey <strong>stars</strong></p><pre><code class="language-python">for star in stars:\n    print(star)</code></pre>';
      const paste = async (y: number) => {
        canvas.commands.staticGrid.clearSelection();
        canvas.commands.staticGrid.setActiveCell({ x: 0, y });
        return canvas.commands.selection.paste({
          eventDataTransfer: {
            getData: (type: string) => type === "text/plain" ? (carrier === "text/html" ? rendered : source)
              : type === "text/html" && carrier === "text/html" ? html : "",
          } as DataTransfer,
        });
      };

      expect(await paste(0)).toMatchObject({ status: "applied", changed: true });
      const cells = canvas.getState().contentSurface.reader.materialize();
      const prose = cells.get("0,0")!;
      const strong = cells.get("7,0")!;
      const scope = [...cells.values()].find(cell => cell.foregroundRef?.includes("keyword.control"));
      expect(prose.foregroundRef).toBe("role:foreground");
      expect(strong.foregroundRef).toBe(carrier === "text/html" ? "role:graph-strong" : "role:strong");
      expect(prose.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(scope).toBeDefined();

      textRendering.setProfile({
        ...textRendering.getProfile(),
        canvasTheme: { kind: "builtin", id: "catppuccin-mocha" },
      });
      expect(await paste(10)).toMatchObject({ status: "applied", changed: true });
      const dark = await waitForTheme("#1e1e2e");
      expect(canvas.getState().contentSurface.reader.get({ x: 0, y: 10 }))
        .toMatchObject({ char: "S", color: "#cdd6f4", foregroundRef: "role:foreground" });
      expect(toCanvasVisual(prose, light).color).not.toBe("#cdd6f4");
      expect(toCanvasVisual(prose, dark).color).toBe("#cdd6f4");
      expect(toCanvasVisual(strong, dark).color).toBe("#f38ba8");
      expect(toCanvasVisual(scope!, light).color).not.toBe(toCanvasVisual(scope!, dark).color);
      expect(toCanvasVisual(cells.get("30,0")!, dark).color).toBe("#ca4832");
      canvas.commands.history.undo();
      expect(canvas.getState().contentSurface.reader.materialize()).toEqual(cells);
    } finally {
      await host.dispose();
      vi.unstubAllGlobals();
    }
  }
);
