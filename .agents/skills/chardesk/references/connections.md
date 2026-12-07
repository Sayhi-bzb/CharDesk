# Tool connections

Choose the connection by the requested Canvas. For editing after connection,
follow [live Canvas](live-canvas.md) or the [local CLI workflow](cli.md).

## ChatGPT Site Tools

Open the requested Canvas in the ChatGPT desktop app's built-in browser. Check
the address bar's Site tools control for available tools.

See the [OpenAI Site Tools documentation](https://learn.chatgpt.com/docs/webmcp).

## Chrome WebMCP

Open the requested Canvas in the Chrome instance connected to your Agent. For
local development, Chrome documents an experimental flag and relaunch step.

See the [Chrome WebMCP documentation](https://developer.chrome.com/docs/ai/webmcp).

## Local MCP

- **Web Canvas.** Launch `npx -y @chardesk/mcp` in the Agent client and open the
  requested Canvas page. Check connection status and grants in **Agent → Local
  MCP**. See the [Web connection manual](https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/manual/agents/connect.mdx).
- **Local Freeform session.** Launch `npx -y @chardesk/mcp --backend local` in the
  Agent client. Discover session IDs with `canvas_manage` and `action: "list"`.
  See the [local backend contract](https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/mcp/README.md#local-application-backend)
  and [host limits](https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/local-runtime/README.md).

If the connection fails, keep the requested target and report which connection
failed.
