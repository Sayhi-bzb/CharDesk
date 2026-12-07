---
name: chardesk
description: Use CharDesk to inspect, compose, or edit a Canvas or Slide scene, work with a local CharDesk file or TUI session, or configure the CharDesk TUI.
---

# CharDesk

CharDesk is the shared spatial workspace between humans and agents. It turns
generated material, structured findings, and visual composition into a readable
Canvas or Slide scene that both sides can inspect and edit. The rendered Cell
surface is the working result; user direction and the existing document
establish the scene, so stay on the requested target.

Use CharDesk when the task benefits from spatial organization, visible
composition, or a persistent shared scene—when relationships, placement, or
simultaneous inspection matter and the result should be read as a surface
rather than as a one-dimensional file. Use ordinary file or shell tools when
the task is only to generate or transform source material; pass an existing
artifact into Canvas by reference when it is ready for projection.

Editable Freeform and native Slide pages own rendered Cell content. Markdown
writes can also retain verified blocks for export. Use the
[read and edit workflow](references/live-canvas.md) to inspect the result. Use MCP to create
and edit native Slides.

## Routing

- Create or style content with [materials](references/materials.md).
- Generate editable Cell pictures from code or generator output with
  [procedural art](references/procedural-art.md).
- Read context, locate text precisely, or edit the current live surface with
  [Canvas tools](references/live-canvas.md).
- Read or edit local canvases and TUI sessions with the [CLI](references/cli.md).
- Configure TUI preferences or shortcuts with the [local settings workflow](references/cli.md#configure-the-tui).
- Manage native Slide pages through the MCP lifecycle in
  [Slides](references/slides.md).
- Discover or repair tool access with [connections](references/connections.md).

Stay on the requested target. New local documents default to one Freeform
`.chardesk` file. Do not create Blackboard packages or substitute a new Canvas
for a requested edit.

## Delivery

Perform available Agent actions. Hand off the result and only permission or
restart actions that require the human.
