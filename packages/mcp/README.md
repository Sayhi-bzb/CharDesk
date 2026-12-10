# @chardesk/mcp

Local MCP bridge for a CharDesk Canvas.

## Contract ownership

`src/tools.mjs` re-exports the canonical [Canvas capability contract](../canvas-capabilities/README.md). It is exported as
`@chardesk/mcp/contracts` for browser hosts, which may attach an execution
adapter and richer output schemas without redefining names, descriptions, or
input schemas. `sourceRef` and `scriptRef` are local-bridge extensions resolved by this package
before forwarding; browser hosts do not read local file paths.

Browser WebMCP requires inline `content` or `script`. Stdio MCP accepts inline
input or a file reference. `canvas_manage` and `canvas_history` declare required
and optional inputs per action. Undo uses `canvas_history` with
`action: "undo"` and the returned `operationId`. Saved version actions are
available on local Freeform Canvases. A local history revert apply requires the
`baseVersion` returned by preview, even when it includes a `requestId`.

For a read–edit sequence, reuse the returned `canvasId`, Slide `pageId`, and
`bounds` when applicable. Pass the read or search `version` as `baseVersion` to
`canvas_write`, `canvas_fill`, or `canvas_erase`. Reuse the preview `version`
with the same script for `canvas_code` apply. A `version_conflict` means the
edit needs a fresh read. Use the edit's returned Canvas and page to read back
or undo, including when editing Welcome creates a new Canvas.

Web and local writes check the version captured for the call even when
`baseVersion` is omitted. Pass `baseVersion` to protect edits based on an
earlier call. In a content mutation receipt, `version` identifies the result
at commit. When `persistence` is `saved`, the confirmed snapshot is `version`
or the distinct `persistedVersion` if present. The saved snapshot can include
a newer edit. A pending or failed save can follow a successful edit. Web save
confirmation covers browser storage.

Use the returned `v-` version with `baseVersion` or local history, the `pg-`
page from `list_pages`, and the `op-` operation from the mutation receipt.
These references are scoped to the Canvas. Existing long identifiers still
work as input. Agent identities and retry request IDs remain caller-defined.

Each Agent runs a stdio adapter. Adapters send authenticated, bounded HTTP calls
to an independent local bridge; only the bridge maintains a WebSocket to the
paired browser page. Idle adapters hold no bridge connections or session slots.
CharDesk can grant application-scoped access to all Canvases with separate
inspect, read, search, and write permissions; the short persistent `canvasId` selects a target
without changing the human's active Canvas. Get IDs from
`canvas_manage` with the `list` action.
The manage list action omits archived Canvases by default; pass
`includeArchived: true` only when archived pages are explicitly needed. It does
not store documents or relay Canvas content through a server.

Coding agents start it automatically when configured with:

```sh
npx -y @chardesk/mcp
```

The MCP server reports the installed package version during the MCP handshake.
It performs a cached, non-blocking npm check once per day and writes an update
notice to stderr when a newer release is available. Refresh explicitly with:

```sh
npx -y @chardesk/mcp@latest
```

Set `CHARDESK_MCP_UPDATE_CHECK=0` to disable the check. Network failures are
silent and never block Canvas tool calls.

The browser Canvas discovers the local bridge automatically when it is open.
There is no manual pairing step in the normal workflow.
If a Canvas tool is called before a page is open, the broker opens the default
Canvas URL once and returns a retryable connection message. Set
`CHARDESK_CANVAS_URL` to use another Canvas URL, or
`CHARDESK_MCP_OPEN_CANVAS=0` to disable automatic opening.

For local MCP development, use the watcher from the repository root:

```sh
npm run dev:mcp
```

Stop an existing bridge first with `npx -y @chardesk/mcp bridge stop`.
The watcher runs the bridge in the foreground; Agent adapters join it normally.

Advanced clients can print the private pairing URL with:

```sh
npx -y @chardesk/mcp pair
```

Adapters automatically start or reuse the bridge. Concurrent starts elect the
bridge by binding the configured port; only the winner writes credentials and
connection metadata. Startup is bounded to five seconds. The bridge does not
belong to whichever Agent started first.

The browser connects through the fixed loopback bridge without exposing the URL
token. **Agent → Local MCP** is a status and permission panel; the URL form
remains available to legacy/manual clients. Credentials are stored under the
user configuration directory and expire after 30 days. Revoke with:

```sh
npx -y @chardesk/mcp revoke
```

The server binds to `127.0.0.1:9494` by default. Set `CHARDESK_MCP_PORT` and
`CHARDESK_MCP_ORIGINS` when the local environment needs different values.
Adapters cancel their requests and exit within one second when stdio ends.
The bridge remains alive while the page is connected or requests are running;
otherwise it exits after 30 seconds. An existing adapter can start a replacement
bridge before its next call. Port `0` is for isolated tests with a private
connection-metadata directory; shared startup uses a fixed port.

The bridge allows 128 concurrent requests globally and 32 per caller. Completed,
cancelled, disconnected, and timed-out requests release their budget. Ordinary
calls time out after 10 seconds; `canvas_code` after 30 seconds. Writes are never
automatically replayed: a disconnect or timeout after dispatch reports
`execution_unknown`, so inspect the Canvas before retrying.

Tool and bridge failures carry `ok: false`, `code`, and `message` in stdio
`structuredContent`. WebMCP and `chardesk canvas --json` expose the error
object directly. When supplied, `fields` contains JSON Pointers to the input
fields involved in the failure. A `request_cancelled` from the bridge confirms
it stopped before dispatching a write. If the client cannot tell whether the
bridge received a write, it reports `execution_unknown` with any known Canvas
or page ID. For retrying local writes, see the
[request identity contract](../local-runtime/TRANSACTIONS.md#implementation-and-verification).

```sh
npx -y @chardesk/mcp bridge status
npx -y @chardesk/mcp bridge stop
```

`GET http://127.0.0.1:9494/health` reports the bridge protocol/package versions,
instance, page readiness, active requests/callers, and request budgets; it does
not enumerate idle Agents. Set `CHARDESK_MCP_DEBUG=1` for structured lifecycle
events in the private `<pairing-file>.log`. The default metadata file is
`pairing.json` beside the credentials; `CHARDESK_MCP_PAIRING` and
`CHARDESK_MCP_CREDENTIALS` override their paths. Credentials and metadata use
private permissions and atomic publication. Diagnostics never print the token;
the explicit `pair` command prints the private URL.

## Bridge upgrades

Starting an updated adapter automatically replaces an older bridge. The bridge
stops accepting calls, drains active requests for up to 750 ms, and releases its
port before a replacement starts. Pending writes that cannot finish report
`execution_unknown` and are never replayed. The open Canvas reconnects normally.
Instance-scoped shutdown requests cannot stop a replacement by mistake.

Older adapters reuse a newer bridge with the same broker protocol; they never
downgrade it. Unknown protocol or package-version formats remain explicit
`bridge_incompatible` errors. Updating the installed MCP package and restarting
an Agent is still required to update that Agent's adapter; push/deployment does
not download local packages.

The pre-HTTP owner-process bridge has no shutdown endpoint. On macOS/Linux,
automatic migration requires private, current-user metadata and credentials,
an authenticated legacy WebSocket handshake, and matching Node PID, start time,
and loopback listener (`ps` and `lsof`). Migration sends SIGTERM once per process
and waits for exit before publishing metadata. It does not resume old Agent
sessions or replay their calls. If ownership cannot be verified, or the old
process does not exit, migration stops with an explicit error; it never escalates
to SIGKILL. Other platforms require stopping this legacy bridge once manually.

To run the same upgrade without starting an Agent session:

```sh
npx -y @chardesk/mcp@latest bridge upgrade
```

Verification: [bridge upgrades](test/upgrade.test.mjs),
[adapter lifecycle](test/agent-proxy.test.mjs),
[request isolation and budgets](test/multitenant.test.mjs),
[MCP tool integration](test/server.test.mjs),
[real browser lifecycle](../../tests/local-mcp/production-bridge.spec.mjs).

Canvas reads default to semantic Markdown. Use `format: "text"` for exact
spatial text and `format: "image"` for a PNG. Request Cell attributes with
`include: ["semantics", "storedStyle", "appearance"]`.
Stdio MCP and WebMCP advertise the same Read output schema. See the
[Canvas read contract](../../apps/docs/content/docs/development/architecture/canvas-reading.mdx)
for levels, window selection, continuation, and Canvas Code accessors.

Canvas management also exposes Slide pages through `canvas_manage`:
use `list_pages` to discover stable `pageId` and `name` values, then pass
`pageId` to content tools without changing the user's active page.

`canvas_write` accepts inline `content` or a UTF-8 `sourceRef` path. Specify
`format: "markdown"` or `"ansi"` for formatted materials. The default is `text`.
`writeMode` defaults to `patch` and accepts `replace`. The [Canvas writing contract](../../apps/docs/content/docs/development/architecture/canvas-writing.mdx)
defines styles and whitespace.
`canvas_erase` clears a rectangle and `canvas_fill` styles existing characters.


## Code Mode

`canvas_code` accepts exactly one of `script` or `scriptRef`. The bridge reads the
current UTF-8 JavaScript file on each `scriptRef` call and forwards its text; the
browser sandbox gains no filesystem access. Both paths keep the 32768-character
script limit and existing preview/apply, timeout and capability limits. A script
file contains the async function body, with the injected `canvas` API; Node
imports, filesystem calls and module entry points are not supported.

Code Mode uses one draft per Canvas page. `preview` reads its own edits and
returns `changed` and `bounds`. `apply` commits once after checking the live
version. Pass `pageId` to pin a Web Slide page. Search `matches[].bounds` can be
passed directly to `canvas.fill({ bounds, style })` or `canvas.erase({ bounds })`.
Lifecycle changes use `canvas_manage` directly. Clipboard writes, when available,
remain host side effects. Canvas calls check their own permissions and throw an
error with `code` when a tool fails.

Use `canvas.withOrigin([x, y])` to reuse local Cell coordinates across `read`,
`search`, `write`, `fill`, and `erase` in one script:

```js
const block = canvas.withOrigin([10, 5]);
await block.write({ at: [0, 2], content: 'Port' });
return await block.read({ bounds: [0, 2, 4, 1] });
```

The returned viewport is `[10, 7, 4, 1]`. Widths and heights stay the same.
Pass returned bounds to base `canvas` methods. Search `after` consumes the
returned absolute `next` on either object. Omitted read and search regions
keep their normal defaults.

Set `diagnostics: true` to include `scriptHash`, the SHA-256 of the executed UTF-8 source.
Failures preserve `error.name`, `error.message` and available `error.frames`
with one-based user-script `line`/`column`, excluding injected wrapper frames and
host stacks. A capability rejection also preserves `error.code` and available
recovery fields such as `error.nextViewport`. `phase` separates load, evaluate,
capability and runtime failures.
`mutationState` is `none`, `preview` or `inspect`; `inspect` requires reading the
affected state before retrying a dispatched host side effect. Uncommitted draft
edits are discarded. Pending host side effects can also report
`pendingHostCalls` and `executionUnknown`.
No automatic repair or replay occurs.

Embedded brokers may set `startBroker({sourceRoots:[...]})` to restrict all local
file references to canonical directories. Symlink escapes are rejected. Ordinary
CLI brokers retain existing local-file access when this option is omitted.

## Local application backend

`chardesk-mcp --backend local` invokes the installed Bun `chardesk` application through
its JSON command interface. Set `CHARDESK_BINARY` to select its executable. `canvasId`
addresses a local catalog session; manage(list) discovers IDs. The default backend is
`web` and keeps the existing bridge lifecycle. Local mode does not start a browser bridge
or silently install the application. See [local host limits](../local-runtime/README.md).
