import { expect, test } from "@playwright/test"

for (const theme of ["light", "dark"] as const) {
  for (const [hasSelection, html] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    test(`${html ? "HTML" : "Markdown"} paste keeps its theme color after picking black (${theme}, selection=${hasSelection})`, async ({ page }) => {
      await page.addInitScript((theme) => {
        localStorage.setItem("chardesk-host-theme", theme)
      }, theme)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto("/")
      await expect(page.getByTestId("canvas-editor-surface")).toBeVisible()
      await page.evaluate(async (hasSelection) => {
        const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
        const host = getApplicationEditorHost()
        await host.canvas.ready
        host.canvas.commands.grid.replace([])
        host.canvas.commands.staticGrid.enterTextEdit({ x: 0, y: 0 })
        if (hasSelection) {
          const clipboardData = new DataTransfer()
          clipboardData.setData("text/plain", "**old**")
          await host.canvas.commands.selection.paste({ eventDataTransfer: clipboardData })
        }
      }, hasSelection)

      await page.getByTestId("canvas-inspector-panel")
        .getByRole("button", { name: "Pick ANSI color #000000", exact: true }).click()

      const input = page.getByRole("textbox")
      await input.focus()
      await input.evaluate((element, html) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData("text/plain", html ? "bold" : "**bold**")
        if (html) clipboardData.setData("text/html", '<p><strong style="color: black">bold</strong></p>')
        element.dispatchEvent(new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }))
      }, html)

      await expect.poll(() => page.evaluate(async (theme) => {
        const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
        const { toCanvasVisual } = await import("../src/shared/cell-rendering/canvas-drawing.ts")
        const { canvas, canvasAppearance } = getApplicationEditorHost()
        const { palette } = canvasAppearance.getSnapshot()
        if (!palette.resolveColor) return []
        const expectedColor = theme === "light" ? "#0969da" : "#58a6ff"
        return [...canvas.getState().contentSurface.reader.materialize().values()].map((cell) => ({
          char: cell.char,
          themed: toCanvasVisual(cell, palette).color === expectedColor,
          bold: cell.attrs?.bold,
        }))
      }, theme)).toEqual([..."bold"].map((char) => ({ char, themed: true, bold: true })))
    })
  }
}

test("Inspector consumes the dark preset palette without remapping ANSI colors", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("chardesk-host-theme", "dark")
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")

  await expect(page.locator("html")).toHaveClass(/dark/)
  const inspector = page.getByTestId("canvas-inspector-panel")
  await expect(inspector).toBeVisible()
  await inspector.getByRole("tab", { name: "Presets" }).click()

  const presetSwatches = inspector.locator(
    '[data-testid="color-palette-grid"] [data-slot="swatch-button"]'
  )
  await expect(presetSwatches).toHaveCount(40)
  await expect(presetSwatches.first()).toHaveAttribute(
    "aria-label",
    "Pick preset color #000000"
  )
  await expect(presetSwatches.last()).toHaveAttribute(
    "aria-label",
    "Pick preset color #ffffff"
  )
  const darkPreset = inspector.getByRole("button", {
    name: "Pick preset color #450a0a",
  })
  await expect(darkPreset).toBeVisible()
  await expect(
    inspector.getByRole("button", { name: "Pick preset color #7f1d1d" })
  ).toHaveCount(0)
  await expect(darkPreset.locator('[data-slot="color-swatch"]')).toHaveCSS(
    "border-top-color",
    /0\.2/
  )

  await inspector.getByRole("tab", { name: "ANSI 16" }).click()
  const ansiSwatches = inspector.locator(
    '[data-testid="color-palette-grid"] [data-slot="swatch-button"]'
  )
  await expect(ansiSwatches.nth(0)).toHaveAttribute(
    "aria-label",
    "Pick ANSI color #000000"
  )
  await expect(ansiSwatches.nth(8)).toHaveAttribute(
    "aria-label",
    "Pick ANSI color #808080"
  )
  await expect(
    inspector.getByRole("button", { name: "Pick ANSI color #000000" })
  ).toBeVisible()
  await expect(
    inspector.getByRole("button", { name: "Pick ANSI color #ffffff" })
  ).toBeVisible()
})

test("pasted Markdown changes theme after cell edits without losing manual colors", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByTestId("canvas-editor-surface")).toBeVisible()
  const setTheme = (id?: string) => page.evaluate(async (theme) => {
    const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
    const { textRendering } = getApplicationEditorHost()
    textRendering.setProfile({
      ...textRendering.getProfile(),
      canvasTheme: theme ? { kind: "builtin", id: theme } : { kind: "auto" },
    })
  }, id)
  const pasteAt = (y: number) => page.evaluate(async (row) => {
    const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
    const { canvas } = getApplicationEditorHost()
    await canvas.ready
    canvas.commands.staticGrid.enterTextEdit({ x: 0, y: row })
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", "Plain\n\n> Quoted `Ready`")
    await canvas.commands.selection.paste({ eventDataTransfer: clipboardData })
  }, y)
  const displayed = () => page.evaluate(async () => {
    const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
    const { toCanvasVisual } = await import("../src/shared/cell-rendering/canvas-drawing.ts")
    const { canvas, canvasAppearance } = getApplicationEditorHost()
    const { hostPalette, palette } = canvasAppearance.getSnapshot()
    const cells = canvas.getState().contentSurface.reader.materialize()
    const ink = (key: string) => {
      const cell = cells.get(key)
      return cell ? { char: cell.char, color: toCanvasVisual(cell, palette).color } : null
    }
    return { host: hostPalette.color, old: ink("20,0"), next: ink("0,10"), manual: ink("21,0"),
      background: palette.background, ready: !!palette.resolveColor }
  })

  await setTheme("catppuccin-latte")
  await page.evaluate(async () => {
    const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
    const { canvas } = getApplicationEditorHost()
    await canvas.ready
    canvas.commands.grid.replace([])
  })
  await pasteAt(0)
  await page.evaluate(async () => {
    const { getApplicationEditorHost } = await import("../src/app/compositionRoot.ts")
    const { canvas } = getApplicationEditorHost()
    const cells = new Map(canvas.getState().contentSurface.reader.materialize())
    const first = cells.get("0,0")
    if (!first?.foregroundRef) throw new Error("Expected themed Markdown prose")
    cells.delete("0,0")
    cells.set("20,0", { ...first, char: "M" })
    cells.set("21,0", { char: "X", color: "#ca4832" })
    canvas.commands.grid.replace([...cells])
  })
  await expect.poll(displayed).toMatchObject({ old: { char: "M", color: "#4c4f69" } })
  await setTheme("dracula")
  await pasteAt(10)
  await expect.poll(displayed).toMatchObject({
    old: { char: "M", color: "#f8f8f2" },
    next: { char: "P", color: "#f8f8f2" },
    manual: { char: "X", color: "#ca4832" },
    background: "#282a36",
  })
  await setTheme()
  await expect.poll(async () => {
    const { old, next, host, manual, ready } = await displayed()
    return [old?.color === host, next?.color === host, manual?.color, ready]
  }).toEqual([true, true, "#ca4832", true])
})
