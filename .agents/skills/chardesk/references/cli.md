# Local CLI workflow

Use `@chardesk/cli` for native `.chardesk` files and local artifacts. Edit
files with filesystem tools; CLI inspection and preview do not replace the
native source.

```sh
npx -y @chardesk/cli init <name>.chardesk --title "<title>"
npx -y @chardesk/cli inspect <file> --json
npx -y @chardesk/cli open <file.chardesk>
npx -y @chardesk/cli render <input> -o <output> --strict --json
```

`init` refuses existing files. `inspect` returns materialized text; use
`--canvas`, `--region x,y,w,h`, or `--styles` for spatial or style evidence.
CLI inspect/render operate on local artifacts and do not replace the live
Canvas or Slide MCP workflow.

`open` reuses a managed read-only preview and watches its file. `--no-browser`
returns its URL. `render` produces PNG, `.chardesk`, ANSI, or text. Stdin works
for inspect/render, not open. No checkout or dev server is required. The CLI
does not create or edit native Slide pages; use the Slide MCP workflow for
that.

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
