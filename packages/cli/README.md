# @chardesk/cli

Bun >=1.3.14 is required. Run `chardesk` to open the terminal Canvas, or
`chardesk tui [files.chardesk…]` to open explicit files. Non-interactive startup requires
a subcommand.

`chardesk --version` prints the distribution version. Interactive release builds
check for updates in the background; see the [terminal update workflow](../../apps/docs/content/manual/terminal.mdx#updates).

Structured operations use `chardesk canvas <manage|read|search|write|erase|fill|history|code>
--file <path> --json` or `--session <id>`. Supply operation parameters as JSON on stdin.
A live TUI owner executes changes in its existing history; unopened files use a temporary
runtime. See [routing and host limits](../local-runtime/README.md).

Use `canvas write` for literal text or formatted material. For Markdown, send
`{"at":[0,0],"content":"**Ready**","format":"markdown","writeMode":"replace"}`.
See the [Canvas writing contract](../../apps/docs/content/docs/development/architecture/canvas-writing.mdx).

Read/search responses include `version`. For a read/modify/write mutation, send it
back as `baseVersion`; add a stable `requestId` when the request may be retried.
Both fields belong in the JSON input. A conflict requires rereading; a lost owner
with no recorded outcome reports `execution_unknown` without replaying a write.
The [content contract](../local-runtime/TRANSACTIONS.md) owns receipt and recovery semantics.

To record a call in the TUI's activity inbox, pass `--agent <stable-id>` and optionally
`--agent-name <display-name>` to a `canvas` command, or set `CHARDESK_AGENT_ID` and
`CHARDESK_AGENT_NAME`. Identity is transport metadata, not a Canvas tool parameter.
See [the activity inbox](../../apps/docs/content/manual/terminal.mdx#agents) for unread and read behavior.

## Replay

Run `chardesk replay` to browse local recordings. See [Record and replay a Canvas](https://docs.chardesk.com/cli/#record-and-replay-a-canvas) for capture, playback, and the scripted demo.

## Native files

```sh
chardesk canvas manage create diagram.chardesk --title "Diagram"
chardesk canvas manage create deck.chardesk --mode slide
chardesk canvas read --source diagram.chardesk --region 0,0,96,32 --styles --json
chardesk export input.md -o output.png --strict --json
```

`canvas manage create` creates a [document/v1 file](../document/README.md),
defaults to Freeform and refuses existing paths. Use the Web app to view Slide decks.

`canvas read --source` inspects the saved grid offline. Use `--file` for live
Canvas operations. `--region x,y,w,h` selects a region, `--no-ruler` hides
coordinates and `--styles` adds style evidence.

Offline reads and exports accept `-` for stdin. They infer Protocol for
`.chardesk` and CharGraph otherwise. Override with `--input chargraph|chardesk`.

| Output | Format |
| --- | --- |
| `.png` | Raster image |
| `.chardesk` | Native Freeform document |
| `.ans` | Terminal ANSI |
| `.txt` | Plain Unicode |

`--format png|chardesk|ansi|text` overrides suffix inference. Stdout requires an
explicit non-PNG format. PNG accepts `--scale 1..4` (default 2) and
`--padding 0..256` (default 16). Export replaces its explicit output atomically;
`--strict` rejects diagnostics before replacement.

Exit codes are 0 for success, 1 for content, runtime or write failure and 2 for invalid arguments.
See [commands](src/command.ts) and [contract tests](src/command.test.ts).
