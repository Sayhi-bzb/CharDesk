import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export default function chardesk(pi) {
  const { CHARDESK_HOME: home, CHARDESK_AGENT_ID: agentId } = process.env;
  if (!home || !isAbsolute(home)) {
    throw new Error('Set CHARDESK_HOME to the absolute path of the evaluation runtime.');
  }

  const repo = new URL('../../', import.meta.url);
  pi.registerMcpServer('chardesk-eval', {
    command: 'node',
    args: [fileURLToPath(new URL('packages/mcp/src/server.mjs', repo))],
    cwd: process.cwd(),
    env: {
      CHARDESK_HOME: home,
      CHARDESK_MCP_BACKEND: 'local',
      CHARDESK_BINARY: fileURLToPath(new URL('packages/cli/dist/cli.js', repo)),
      ...(agentId ? { CHARDESK_AGENT_ID: agentId } : {}),
    },
    exposure: 'direct',
  });
}
