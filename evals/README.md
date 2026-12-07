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

The primary evaluations run without a human operator. They measure whether an Agent can [resume work from the Canvas](cases/agent-whiteboard-resume.yaml) and whether independent Agents can [coordinate through a shared Canvas](cases/agent-whiteboard-collaboration.yaml). The [human-to-Agent TUI handoff](series/tui-human-handoff-repeated.yaml) remains a regression series.

Run `npm run evals:excel` with `uv` installed to generate `test-results/evals/chardesk-evals.xlsx`. Pass another `.xlsx` path after `--` to change the destination.

## TUI replay

Run `npm run evals:replay -- --run evals/runs/<run-id>` with Bun, FFmpeg with libx264, and the built CLI from `npm run build:cli`. Use `--out test-results/<replay-id>` to write a separate replay. Run `npm run evals:replay -- --help` for viewport, encoder, and font overrides. macOS uses Menlo, Hiragino Sans GB, and Apple Color Emoji by default. Supply local font files on other platforms.

The recorder supports Canvas read, search, write, fill, erase, and Code Mode calls. Use a sequential trace in `evidence/tool-calls.jsonl` with the tool name, inline input, output, exit code, and start and finish times in epoch milliseconds. Include a stable call ID and Agent identity when recording multiple roles. Use `evidence/before.chardesk` or `--initial` for a nonempty starting Canvas. The replay uses an isolated local runtime and executes the recorded tools through the CLI. Replay only traces approved for execution.

`replay/original.mp4` shows the TUI during the rerun. `replay/manifest.json` maps each call to its video time, runtime activity events, and outcome differences. It records the starting and ending Canvas hashes, font hashes, viewport, encoding settings, and capture metrics. Wall-clock gaps are preserved by default. `--idle-ms 750` keeps at least 750 ms between calls where available, preserves the activity window, and records each shortened gap. A failed replay retains its manifest and evidence.

The recorder reuses pixels for unchanged frames and streams to the encoder. Keep the video and manifest with the evidence. Label any derived animation demo separately under `replay/demo.mp4`.

## Render a terminal recording

Run `npm run evals:render -- <terminal.cast>` to render an existing asciicast v2 or v3 file. The command uses the recorded terminal grid and event timing. It uses the palette in the cast header when available and records when the renderer supplies its default palette. It produces `render/terminal.mp4` and `render/manifest.json` alongside the recording. Use `--out` for a different directory. The manifest records the input hash, fonts, tool versions, and video verification.

The renderer uses ntrecord and FFmpeg with libx264. We verified ntrecord v0.3.0 on macOS. Put both tools on `PATH` or pass `--ntrecord` and `--ffmpeg`. The default font is the installed Maple Mono NL NF CN Regular at 18 px. Use `--font` to choose another local font and repeat `--fallback-font` to supply additional text fallbacks. The encoder receives frames through a pipe. The command removes the temporary directory after completion or failure.

Keep the original tool log and terminal recording with the run. The render manifest describes the video derived from the recording. The run evidence owns when and how the recording was captured.
