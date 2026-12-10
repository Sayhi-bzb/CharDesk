# Local CLI workflow

Use `chardesk canvas read`, `write`, or `code` for native `.chardesk` files and
local TUI sessions. Pass `--file` or use the `canvasId` from `canvas manage` with
`--session` to target the requested Canvas.
If a running TUI owns the target, it handles the operation in that session.
Follow the [CLI manual](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/manual/cli.mdx#read-and-write-canvas-content)
for JSON input, version checks, and safe retries. For browser Canvas and native
Slides, use the [live Canvas workflow](live-canvas.md).

```sh
npx -y @chardesk/cli init <name>.chardesk --title "<title>"
npx -y @chardesk/cli inspect <file> --json
npx -y @chardesk/cli open <file.chardesk>
npx -y @chardesk/cli render <input> -o <output> --strict --json
```

`init` refuses existing files. `inspect` returns materialized text; use
`--canvas`, `--region x,y,w,h`, or `--styles` for spatial or style evidence.

`open` reuses a managed read-only preview and watches its file. `--no-browser`
returns its URL. `render` produces PNG, `.chardesk`, ANSI, or text. Stdin works
for `inspect` and `render`. No checkout or dev server is required.

Legacy files are outside normal authoring; do not create or edit them through
the CLI workflow.

## Configure the TUI

When the user asks to change CharDesk TUI preferences, edit the effective
`terminal.json`. Resolve its path from the launch configuration:

1. Use the file passed to `chardesk tui --settings <path>`, if present.
2. Otherwise, an absolute `CHARDESK_HOME` uses `$CHARDESK_HOME/config/terminal.json`.
3. Otherwise, use the platform's configuration directory. On macOS the file
   is `~/Library/Preferences/chardesk/terminal.json`. See the
   [application directories](https://github.com/Sayhi-bzb/CharDesk/blob/main/examples/terminal-canvas/WORKSPACE.md#application-directories)
   for Linux, Windows, and legacy preferences.

Read the existing file and change only the requested fields. The version-1
envelope uses `values` for TUI preferences, `shortcuts` for key bindings, and
`textProfile` for Markdown rendering settings. For example, a pan step of 20
is `values.panStep: 20`. Check allowed values in the
[Settings implementation](https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/terminal/src/settings.ts).
Preserve other fields and validate the JSON after editing. If the current file
is invalid or uses an unfamiliar version, report that before changing it.

Edit while the TUI is closed. A running instance loads settings at startup
and can overwrite external edits when it saves. Reopen the TUI with the same
launch options to load the changes. To try an independent profile, launch
with `--settings <path>`.
