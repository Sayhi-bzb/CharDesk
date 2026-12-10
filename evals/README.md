# Agent workflow evaluations

This directory records observed Agent behavior on CharDesk. The [verification guide](../apps/docs/content/docs/development/quality.mdx) routes product checks and deterministic benchmarks.

| Path | One record | What to keep |
| --- | --- | --- |
| `cases/<case-id>.yaml` | Reusable task | Starting Canvas, prompt, allowed capabilities, pass criteria |
| `runs/<run-id>/run.yaml` | One execution | Case ID, build, Agent settings, timings, verdicts, and evidence paths |
| `runs/<run-id>/evidence/` | Evidence for one execution | Final model reply, tool calls, and snapshots needed to check verdicts |
| `series/<series-id>.yaml` | One comparison | Matched cases, run groups, exclusions, findings, and limits |
| `findings/<finding-id>.yaml` | One issue | Expected and observed behavior, supporting runs, attribution, and verification |

Keep IDs stable. A rerun creates a new run directory. Link every finding to its evidence with paths relative to the YAML file. Update the finding as attribution changes, and attach the fixing commit and verification run once confirmed.

Record observed behavior independently of its cause. Use `tentative` for an attribution under investigation, `bounded` when evidence isolates a subsystem, and `confirmed` when evidence identifies the cause. Save evidence from synthetic or approved material. Keep credentials, private Canvas data, and provider reasoning traces out of Git.

Use `deepseek/deepseek-flash` for Pi evaluation runs. Pin the model when launching Pi and verify it in the run evidence. Pause the run if Flash is unavailable.

Build the CLI with `npm run build:cli`. From an isolated evaluation workspace, set `CHARDESK_HOME` to the absolute path of its runtime. Launch Pi with `--no-builtin-tools --no-extensions --no-skills --no-context-files --no-approve --model deepseek/deepseek-flash -e builtin:mcp` and load [the Pi extension](pi/chardesk.mjs) with a second `-e`. The extension exposes the complete local MCP tool catalog through the checkout's CLI build. Use the same runtime directory and Canvas ID for Agents sharing a Canvas, and assign each Agent a distinct `CHARDESK_AGENT_ID`. Record the active tool list in the run evidence and specify any deliberate restrictions in the case.

The primary evaluations run without a human operator. They measure whether an Agent can [resume work from the Canvas](cases/agent-whiteboard-resume.yaml) and whether independent Agents can [coordinate through a shared Canvas](cases/agent-whiteboard-collaboration.yaml). The [human-to-Agent TUI handoff](series/tui-human-handoff-repeated.yaml) remains a regression series.

Run `npm run evals:excel` with `uv` installed to generate `test-results/evals/chardesk-evals.xlsx`. Pass another `.xlsx` path after `--` to change the destination.

## TUI replay

Capture evaluation runs with `evals:record` and review them with `evals:inspect`. This workflow replaces `evals:replay` and its terminal video output. Hand off the run ID and recording directory so a reviewer can open the same Canvas history and seek to the relevant action. The evaluation operator owns capture and review. Include this section in the task brief when a reviewer is launched without repository context.

DevTool projects the committed Canvas version at the playhead into a read-only Canvas. Nearby seeks apply changes, and distant seeks restore a checkpoint. Copy uses the selected frame's Cells and Markdown. Read and search highlight observed ranges, and mutations animate changed cells. Agent numbers and colors connect the Canvas titles to the Timeline tracks. Pan and zoom the Timeline independently of the Canvas viewport. In review evidence, cite the run ID, time or action, and whether the history was captured or reconstructed. [History projection](../packages/local-runtime/src/canvasHistory.ts) · [Animation sampling](../scripts/quality/replay-effects.ts) · [Replay verification](../scripts/quality/replay-recording.test.ts)

Run `npm run evals:inspect` to browse the local replay library at `test-results/recordings`. Replay opens the last recording at its saved position, paused. A fresh workspace starts with the newest recording and **Timeline** visible. Open **Records** to browse recordings with Canvas history, newest start first. The list refreshes while the dialog is open. Opening a recording keeps the dialog open. Press **Esc** to return to the viewport. Press **F4** to archive a recording or restore it from **Archived**. Press **Delete** to open the removal confirmation. Deleting the recording being viewed opens the nearest remaining result at its saved position, paused. On Mac, **⌫** also opens it when the filter is empty. Evaluation evidence and source files stay in place. Filtering ranks matches and keeps the newest recording first within each rank. Open action-only archives directly with `--run`. Click the time ruler or drag the playhead on the ruler or tracks to seek. When zoomed in, holding the dragged playhead at either edge scrolls the timeline. Use the toolbar slider to zoom, then scroll the ruler horizontally or drag it away from the playhead to pan. Click a colored action range to pause at its animation start when recorded. Use **Play**, **Ctrl+Shift+Space**, or **Ctrl+P** to play or pause. Press **Enter** for action details. Use **Hand** to pan and **Select** to drag a rectangle and copy from the read-only frame. Use `--run <directory>` to open a known recording directly or `--root <directory>` to browse an alternate library or a legacy recording root.

The **Timeline** button in the header opens or closes the full-width Timeline at the bottom of the viewport. The Canvas fills the space above it. Click **1×** after the time display to cycle through playback speeds, or press **S** while the Timeline ruler or slider has focus. When **Minimap** and **Timeline** are both open, Minimap sits directly above Timeline. Minimap shows active read and search ranges in the Agent’s color, with an edge arrow for regions outside its bounds. Short windows use a shorter Minimap and fewer visible Timeline tracks. A vertical scrollbar appears when more tracks are available.

With **Calls** on, an action block starts with the tool call and ends when the call and its animation have finished. Failed calls carry a `×` marker. Turn **Calls** off to show only the recorded animation intervals. Action details show the original tool interval.

During an animation, the Canvas shows the same Agent number as the track, such as `001`. Click `◉` next to an Agent number to hide that Agent’s Canvas effects and title. Click `○` to show them again. The committed Canvas history remains visible.

Replay saves the last recording, Timeline visibility, and playback speed under `state/replay/`. It also saves each recording’s playhead, Canvas position, and Timeline view there. Replay preferences use the separate `config/replay.json` file. These paths are relative to `CHARDESK_HOME` when set.

In **Settings → Playback**, turn **Canvas animations** off to inspect committed Canvas frames. The Timeline and action details stay available. Press **r** to open Records, **t** to toggle Timeline, or **F1** to see the current shortcuts. Replay bindings are configurable in **Settings → Shortcuts**.

Each local recording lives at `test-results/recordings/<run-id>/recording.json`. The file holds call intervals, committed Canvas history, and activity events. Keep the evaluation result and original evidence under `evals/runs/<run-id>` using the same run ID.

Use `npm run evals:record` to capture a run. Point each agent's CLI at the printed Canvas file and `CHARDESK_HOME`, with a distinct `--agent` ID. Use `--out test-results/recordings/<run-id>` to choose a run ID. Finish the capture to drain accepted calls and save the recording.

## Import legacy recordings

Preview with `npm run evals:import -- --dry-run`, then omit `--dry-run` to import. Use `--from <run-directory>` for individual runs or `--root <legacy-root>` for a batch. The importer copies existing recordings or converts tool logs into action-only recordings. Existing identical entries are skipped. Naming conflicts are reported without replacing either source.

To reconstruct Canvas history from an approved sequential trace, build the CLI with `npm run build:cli` and run `npm run evals:reconstruct -- --run <run-directory> --out <new-run-directory>`. The source is `evidence/tool-calls.jsonl` with optional `evidence/before.chardesk`. Reconstruction executes the recorded tools in an isolated local runtime. DevTool labels the result as reconstructed and reports the history boundary when a rerun stops early.

Use `npm run evals:recover -- --dry-run` to find action-only recordings with a sequential trace and a starting snapshot. Omit `--dry-run` to reconstruct and upgrade entries whose writes match the recorded bounds and cell counts. An exact `evidence/before.json` can supply a regional starting snapshot. DevTool labels that coverage, and the original tool log remains available under the run's evidence.

## Render an existing terminal cast

Run `npm run evals:render -- <terminal.cast>` to render an existing asciicast v2 or v3 file. The command uses the recorded terminal grid and event timing. It uses the palette in the cast header when available and records when the renderer supplies its default palette. It produces `render/terminal.mp4` and `render/manifest.json` alongside the recording. Use `--out` for a different directory. The manifest records the input hash, fonts, tool versions, and video verification.

The renderer uses ntrecord and FFmpeg with libx264. We verified ntrecord v0.3.0 on macOS. Put both tools on `PATH` or pass `--ntrecord` and `--ffmpeg`. The default font is the installed Maple Mono NL NF CN Regular at 18 px. Use `--font` to choose another local font and repeat `--fallback-font` to supply additional text fallbacks. The encoder receives frames through a pipe. The command removes the temporary directory after completion or failure.

Keep the original tool log and terminal recording with the run. The render manifest describes the video derived from the recording. The run evidence owns when and how the recording was captured.
