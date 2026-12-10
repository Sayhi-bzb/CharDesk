# Live Canvas workflow

Use this reference when the task targets the currently open Canvas rather than
a local file.

## Choose the operation

- If the target Canvas is unknown, call `canvas_manage` with `action: "list"`
  and start from `currentCanvas`; archived Canvases are omitted by default. Pass
  `includeArchived: true` only for explicit archived-Canvas work. Inspect
  `canvases` only for explicit cross-Canvas work.
  `list` returns short persistent `canvasId` values. Omit the ID for the active
  Canvas; pass `canvasId` for another Canvas. IDs remain stable across page
  refreshes and MCP reconnects.
- If a known text fragment needs an exact Cell position, consider
  `canvas_search`: its `origin` gives the match's first Cell. Search for the
  fragment whose start matters; use surrounding context or `bounds` to
  distinguish repeated matches.
- To inspect the current area, omit the viewport for one exact window. The
  window can widen once to cover a Markdown block. Use `scope: "canvas"` for a
  whole-page overview and pass one of its `regions` as `bounds` for an exact read.
- If the task changes content, read the affected area before writing.

Keep operations on the user's target Canvas/page. If that Canvas is known,
reuse it rather than enumerating Canvases. Scope Read or Search to a relevant
region when available.

Pass a returned `v-` version as `baseVersion` when editing from a read or
search. Use the `pg-` page and `op-` undo reference on their original Canvas.
See the [MCP reference contract](https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/mcp/README.md).

For a Slide Canvas, use `canvas_manage` with `list_pages` to discover
stable `pageId` values and names. Pass `pageId` to read, search, write, erase,
or fill when operating on a specific page; omitting it uses the active
page. Page-targeted content operations do not change the user's active page.

Treat the Canvas as a two-dimensional workspace, not an append-only text file.
Use vertical placement for continuity within one content stream. Use horizontal
placement for parallel modules, topics, roles, comparisons, or branches. Before
writing, decide whether new material continues an existing stream or starts a
parallel dimension; do not default to appending below the lowest content.

## Compose operations

Use `canvas_code` when one task needs conditional, repeated, or
clipboard-aware Canvas operations. Use `canvas.withOrigin([x, y])` when drawing
or inspecting several regions from one local origin. Pass search match `bounds`
directly to read, fill, or erase in MCP or Code Mode.
Preview reads changes from its own draft. Use `mode: "apply"` to commit edits
to one Canvas page. See the [Code Mode contract](https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/mcp/README.md#code-mode) for version, bounds, and errors.
Capability arguments and results are ordinary JavaScript objects, so scripts do
not call `JSON.stringify` or `JSON.parse`. It is a Canvas composition tool, not
a shell and not a general MCP dispatcher. If Code Mode reports
`runtime_unavailable`, continue with the primitive tools.

## Edit loop

```text
locate → read context → write → read returned bounds → verify
```

Use `canvas.write` for literal Unicode and formatted material. Set `format` to
`markdown` or `ansi` for material input. Use `writeMode: "replace"` to place
material whitespace or `"patch"` to skip unstyled whitespace. For literal Unicode
strokes, use `text` and `patch`. See the [Canvas writing contract](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/architecture/canvas-writing.mdx).
Use `canvas.erase` for clearing and `canvas.fill` to style existing characters.
Read the returned bounds immediately after the write to verify the
rendered characters. Mutation results also include a compact `impact` summary
(`overwrittenCells`/`overwrittenBounds`, `clearedCells`/`clearedBounds`, and
`styledCells`/`styledBounds`) and, when history is available, an `operationId`.
If the impact is unexpected, call `canvas_history({ action: "undo", operationId })` before making
another edit; undo is only accepted while that operation is still the latest
edit on its Canvas/page.

Keep content production separate from Canvas projection. When an external
artifact already exists, prefer passing its reference so Canvas can consume it
directly; use inline `content` for short, transient input.
Do not reread, copy, or rewrite a complete artifact merely to call a Canvas
tool. Local MCP accepts `sourceRef` or inline `content` for `canvas_write`.
Browser-only WebMCP calls use inline input.

Use `level: "overview"` with `bounds` to inspect a region's layout. Pass the
returned `nextViewport` as `bounds` to continue reading. Use `markdownBlock.clipped`
to decide whether to continue reading a partial block. Exact Code Mode reads support `rows()`, `columns()`, and
`cells()` on the same snapshot.

Use the [Canvas read contract](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/architecture/canvas-reading.mdx)
for formats and fields. Start with Markdown. Use exact text for Unicode and
whitespace checks, image for visual comparison, and optional attributes for
targeted style inspection.

## Read and write discipline

- Read observes the Canvas. Markdown can use retained source for a fully covered, verified block.
- Write sends content to the Canvas renderer; do not manually reproduce the
  rendered appearance.
- Prefer fenced code blocks for content that must be preserved character-for-character.
- Never copy generated rulers, borders, appearance notes, or density symbols into a
  write payload.
- Preserve the user's source syntax when the active renderer supports it.
- Treat read-only or source-backed surfaces according to the capability exposed
  by the tool; do not bypass a rejected write through another surface.

For source-file edits, use the CLI workflow instead. For protocol details,
schemas, coordinate rules, result fields, and renderer behavior, use the linked
Canvas architecture docs and the MCP tool contract rather than this workflow.

## References

- [Canvas reading](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/architecture/canvas-reading.mdx)
- [Canvas searching](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/architecture/canvas-searching.mdx)
- [Canvas writing](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/architecture/canvas-writing.mdx)
