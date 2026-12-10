import { callLocal } from './local.mjs';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { BrokerConnection } from './bootstrap.mjs';
import { requestJson } from './http.mjs';
import { BridgeError, cancelled, isWrite, readConfig, requestTimeout, unknownExecution } from './protocol.mjs';
import { browserTools, supportsBrowserToolCall, toolNames, tools } from './tools.mjs';
import { announceUpdateIfAvailable, MCP_NAME, MCP_VERSION } from './version.mjs';
import { canvasFailure, canvasRequestIdentity } from '@chardesk/canvas-capabilities/contracts';

const lifecycle = new AbortController();
const connection = new BrokerConnection(readConfig(), lifecycle.signal);
const clientId = randomUUID();
const mcp = new Server({ name: MCP_NAME, version: MCP_VERSION }, { capabilities: { tools: {} } });
const transport = new StdioServerTransport();
const local = process.env.CHARDESK_MCP_BACKEND === 'local';
const advertisedTools = local ? tools : browserTools;
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  lifecycle.abort();
  const deadline = setTimeout(() => process.exit(0), 1000);
  deadline.unref();
  void mcp.close().catch(() => undefined);
};
process.stdin.once('end', stop);
process.stdin.once('close', stop);
process.stdin.once('error', stop);
process.stdout.once('error', stop);
process.stdout.once('close', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
mcp.onclose = stop;

function toolResult(name, result) {
  const blocks = Array.isArray(result?.contentBlocks)
    ? result.contentBlocks.map(({ type, mimeType, data, text }) =>
        type === 'image' ? { type, mimeType, data } : { type: 'text', text })
    : [{ type: 'text', text: JSON.stringify(result) }];
  const structuredContent = name === 'canvas_read' && Array.isArray(result?.contentBlocks)
    ? Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'contentBlocks'))
    : result;
  return { content: blocks, structuredContent, isError: result?.ok === false };
}

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: advertisedTools }));
mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
  const input = params.arguments || {};
  try {
    if (local ? !toolNames.has(params.name) : !supportsBrowserToolCall(params.name, input))
      throw new BridgeError('invalid_request', 'Unknown Canvas tool.', 400);
    const signal = AbortSignal.any([lifecycle.signal, extra.signal]);
    if (signal.aborted) throw cancelled();
    if (local) {
      const result = await callLocal(params.name, input, signal);
      return toolResult(params.name, result);
    }
    const broker = await connection.ensure(signal);
    if (signal.aborted) throw cancelled();
    let response;
    try {
      response = await requestJson(`${broker.baseUrl}/agent/call`, {
        method: 'POST', headers: broker.headers, body: { clientId, name: params.name, input },
        signal, timeout: requestTimeout(params.name) + 2000,
      });
    } catch (error) {
      if (isWrite(params.name, input)) throw unknownExecution('The local bridge connection was lost.');
      if (signal.aborted) throw cancelled();
      throw error instanceof BridgeError ? error : new BridgeError('bridge_unavailable', 'The local bridge connection was lost. Retry the request.');
    }
    const failure = response.body?.error;
    if (typeof failure?.code === 'string' && typeof failure?.message === 'string') {
      const fields = Array.isArray(failure.fields) && failure.fields.every(field => typeof field === 'string') ? failure.fields : undefined;
      throw new BridgeError(failure.code, failure.message, response.status, fields);
    }
    if (response.status !== 200 || !response.body || !Object.hasOwn(response.body, 'result')) {
      if (isWrite(params.name, input)) throw unknownExecution('The local bridge returned an invalid result.');
      throw new BridgeError('invalid_response', 'Local MCP returned an invalid result.', 502);
    }
    return toolResult(params.name, response.body.result);
  } catch (error) {
    const code = error instanceof BridgeError ? error.code : 'bridge_unavailable';
    const failure = canvasFailure(code, error instanceof Error ? error.message : 'Canvas request failed.', {
      ...(code === 'execution_unknown' ? canvasRequestIdentity(input) : {}),
      ...(error instanceof BridgeError && error.fields ? { fields: error.fields } : {}),
    });
    return { isError: true, structuredContent: failure,
      content: [{ type: 'text', text: `[${failure.code}] ${failure.message}` }] };
  }
});

await mcp.connect(transport);
if (process.stdin.readableEnded || process.stdin.destroyed) stop();
if (!stopping && process.env.CHARDESK_MCP_BACKEND !== 'local') {
  void connection.ensure().then(({ health }) => {
    console.error(JSON.stringify({ event: 'mcp.bridge_ready', instanceId: health.instanceId, pid: health.pid, version: health.version }));
  }, (error) => { if (!stopping) console.error(`[${error.code || 'bridge_unavailable'}] ${error.message}`); });
  void announceUpdateIfAvailable();
}
