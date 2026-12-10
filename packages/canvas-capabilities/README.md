# Canvas capabilities

Transport-neutral Canvas contracts and execution helpers for browser and local hosts.
Only `@chardesk/canvas-capabilities/contracts` is a published consumer interface;
execution modules are workspace source bundled into their hosts.

`src/contracts.mjs` owns tool names, descriptions, input schemas and shared
output schemas for read, search, manage, Code Mode and undo. The MCP package
re-exports that contract for existing clients. `createCanvasCapabilities(host)` dispatches
host-provided tools; `projection`, `readViewport`, `textRegion` and `code` own shared
Unicode stroke preparation, coordinate reads and bounded QuickJS execution.

Hosts supply lifecycle, rendering, persistence and clipboard implementations. The
browser adapters remain under `app/site-tools`; the Bun adapter lives in local-runtime.
Unsupported host capabilities return `unsupported_capability`.

The [read contract](../../apps/docs/content/docs/development/architecture/canvas-reading.mdx#implementation-ownership)
maps input rules and host responsibilities. [`readImage.ts`](src/readImage.ts) owns viewport clipping,
detail and message budgets, and paints through the shared
[`rendering` Cell painter](../rendering/src/canvas.ts).

Web MCP/WebMCP and local CLI/MCP call that same read pipeline. Hosts only resolve
the target and appearance, load fonts and encode PNG:
[browser](../../apps/canvas/src/app/site-tools/canvasReadImage.ts),
[native](../local-runtime/src/readImage.ts).
Image bytes occur in `contentBlocks`; `structuredContent` contains read metadata.
PNG export remains a file delivery workflow, independent of agent read budgets.

Verification: [shared contracts and bounds](../../apps/canvas/src/app/site-tools/canvasRead.test.ts),
[browser and WebMCP](../../apps/canvas/src/app/site-tools/canvasReadImage.dom.test.ts),
[offline/live PNG pixels](../../examples/terminal-canvas/src/localCapabilities.test.ts),
[MCP transport](../mcp/test/server.test.mjs).

Mutation counts use the units defined in the [tool contract](src/contracts.mjs).
Use `impact.styledBounds` to locate styled Cells on either host. Use `changed`
from the editor-core checkpoint receipt to detect net changes. Hosts include
`operationId` only for a retained undoable edit. Browser and Bun hosts
forward the same receipt to atomic tools and Code Mode. See
[checkpoint receipts](../editor-core/src/CanvasDocumentRegistry.ts),
[atomic/Code Mode regression](../../apps/canvas/src/app/site-tools/canvasMutationReceipt.test.ts),
[local host regression](../local-runtime/src/capabilities.test.ts),
and the published [tool descriptions](src/contracts.mjs) for whitespace semantics.
