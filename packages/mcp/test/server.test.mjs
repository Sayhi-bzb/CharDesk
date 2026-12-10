import assert from 'node:assert/strict';
import { writeFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, readResult } from './fixture.mjs';
import { MCP_NAME, MCP_VERSION } from '../src/version.mjs';

test('stdio preserves tools, sourceRef and visual content through HTTP', async (t) => {
  const f = await fixture(t);
  await f.page();
  const client = await f.client();
  assert.deepEqual(client.getServerVersion(), { name: MCP_NAME, version: MCP_VERSION });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name), [
    'canvas_code', 'canvas_erase', 'canvas_fill',
    'canvas_manage', 'canvas_read', 'canvas_search', 'canvas_write', 'canvas_history',
  ]);
  const history = tools.find(({ name }) => name === 'canvas_history');
  assert.deepEqual(history.inputSchema.properties.action.enum, ['undo']);
  assert.equal(history.annotations.readOnlyHint, false);
  for (const action of ['list', 'show', 'revert']) {
    const rejected = await client.callTool({ name: 'canvas_history', arguments: { action } });
    assert.equal(rejected.structuredContent.code, 'invalid_request');
  }
  const oldUndo = await client.callTool({ name: 'canvas_undo', arguments: { operationId: 'op-old' } });
  assert.equal(oldUndo.structuredContent.code, 'invalid_request');
  const writeTool = tools.find(({name}) => name === 'canvas_write');
  assert.deepEqual(writeTool.inputSchema.properties.format.enum, ['text', 'markdown', 'ansi']);
  assert.equal(writeTool.inputSchema.properties.format.default, 'text');
  const readTool = tools.find(({name}) => name === 'canvas_read');
  assert.equal(readTool.inputSchema.properties.version, undefined);
  assert.deepEqual(readTool.inputSchema.properties.format.enum, ['markdown', 'text', 'image']);
  assert.equal(readTool.inputSchema.properties.format.default, 'markdown');
  assert.ok(readTool.inputSchema.properties.viewport);
  assert.deepEqual(readTool.inputSchema.properties.scope.enum, ['canvas']);
  assert.deepEqual(readTool.outputSchema.oneOf[0].properties.level.enum, ['exact', 'overview']);
  assert.ok(readTool.outputSchema.oneOf[0].properties.regions);
  assert.ok(readTool.outputSchema.oneOf[0].properties.markdownBlock);
  for (const name of ['canvas_read', 'canvas_search', 'canvas_fill', 'canvas_erase']) {
    assert.equal(tools.find(tool => tool.name === name).inputSchema.properties.bounds.minItems, 4);
  }
  assert.ok(writeTool.inputSchema.properties.sourceRef);
  assert.ok(writeTool.inputSchema.properties.baseVersion);
  const search = tools.find(tool => tool.name === 'canvas_search');
  assert.ok(search.outputSchema.oneOf[0].properties.version);
  assert.ok(search.outputSchema.oneOf[0].properties.canvasId);
  assert.deepEqual(writeTool.inputSchema.oneOf.map(branch => branch.required), [['content'], ['sourceRef']]);
  assert.equal(writeTool.inputSchema.properties.requestId, undefined);
  const codeDescription = tools.find(({name}) => name === 'canvas_code').description;
  assert.match(codeDescription, /canvas\.read\([^\n]*bounds\?: Bounds[^\n]*rows\(\): string\[\]/);
  assert.match(codeDescription, /canvas\.search\([^\n]*bounds\?: Bounds/);
  assert.match(codeDescription, /canvas\.write\([^\n]*content: string/);
  assert.doesNotMatch(codeDescription, /canvas\.write\([^\n]*sourceRef/);
  assert.deepEqual(writeTool.inputSchema.properties.writeMode.enum, ['replace', 'patch']);
  assert.equal(writeTool.inputSchema.properties.writeMode.default, 'patch');
  const removed = await client.callTool({ name: 'canvas_render', arguments: { at: [0, 0], source: 'old' } });
  assert.equal(removed.isError, true);
  assert.match(JSON.stringify(removed.content), /Unknown Canvas tool/);
  const sourcePath = join(f.directory, 'source.txt');
  await writeFile(sourcePath, 'script output\nsecond line');
  for (const [name, input, resolved] of [
    ['canvas_write', { at: [4, 2], content: 'GPU' }, { at: [4, 2], content: 'GPU' }],
    ['canvas_write', { at: [4, 3], sourceRef: sourcePath }, { at: [4, 3], content: 'script output\nsecond line' }],
    ['canvas_write', { at: [4, 3], sourceRef: sourcePath, format: 'markdown', writeMode: 'replace', style: { color: '#aabbcc' } }, { at: [4, 3], content: 'script output\nsecond line', format: 'markdown', writeMode: 'replace', style: { color: '#aabbcc' } }],
  ]) {
    const result = await client.callTool({ name, arguments: input });
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent, { ok: true, echoed: { name, input: resolved } });
  }
  assert.equal((await f.health()).activeRequests, 0);
  assert.equal((await f.health()).activeCallers, 0);
});

test('local stdio advertises Canvas history and historical reads', async (t) => {
  const f = await fixture(t, { start: false });
  f.env.CHARDESK_MCP_BACKEND = 'local';
  const client = await f.client();
  const { tools } = await client.listTools();
  const history = tools.find(({ name }) => name === 'canvas_history');
  const read = tools.find(({ name }) => name === 'canvas_read');
  assert.deepEqual(history.inputSchema.properties.action.enum, ['undo', 'list', 'show', 'revert']);
  assert.ok(history.inputSchema.properties.baseVersion);
  assert.ok(history.inputSchema.properties.bounds);
  assert.ok(read.inputSchema.properties.version);
  for (const name of ['canvas_write', 'canvas_fill', 'canvas_erase', 'canvas_history', 'canvas_code']) {
    const { properties } = tools.find(tool => tool.name === name).inputSchema;
    assert.ok(properties.baseVersion);
    assert.ok(properties.requestId);
  }
  for (const name of ['canvas_read', 'canvas_search', 'canvas_write', 'canvas_fill', 'canvas_erase', 'canvas_history', 'canvas_code']) {
    assert.equal(tools.find(tool => tool.name === name).inputSchema.properties.pageId, undefined);
  }
  assert.match(history.description, /requires a running local session/i);
  assert.equal(tools.some(tool => tool.name === 'canvas_undo'), false);
  assert.doesNotMatch(tools.find(tool => tool.name === 'canvas_code').description, /pageId/);
  const manage = tools.find(tool => tool.name === 'canvas_manage');
  assert.deepEqual(manage.inputSchema.properties.action.enum, ['list', 'create', 'duplicate', 'rename', 'archive']);
  assert.deepEqual(manage.inputSchema.properties.mode.enum, ['freeform']);
});

test('MCP reports page readiness errors without closing its transport', async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const unavailable = await client.callTool({ name: 'canvas_manage', arguments: { action: 'list' } });
  assert.equal(unavailable.isError, true);
  assert.match(unavailable.content[0].text, /page_unavailable/);
  assert.deepEqual(unavailable.structuredContent, {
    ok: false, code: 'page_unavailable', message: unavailable.content[0].text.replace(/^\[page_unavailable\] /, ''),
  });
  await f.page({ reply: () => ({ ...readResult, viewport: [0, 0, 1, 1], format: 'image', image: { width: 9, height: 20, mimeType: 'image/png', scale: 1 }, contentBlocks: [
    { type: 'note', text: 'visible note' }, { type: 'text', text: 'exact text' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=', width: 9, height: 20, scale: 1 },
  ] }) });
  const result = await client.callTool({ name: 'canvas_read', arguments: {} });
  assert.deepEqual(result.content, [
    { type: 'text', text: 'visible note' }, { type: 'text', text: 'exact text' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
  ]);
  assert.equal(result.structuredContent.image.width, 9);
});


test('stdio carries Markdown, clipping notes and attribute spans through the public read contract', async t => {
  const f = await fixture(t);
  const viewport = [3, 2, 1, 1];
  const nextViewport = [3, 3, 1, 1];
  const rightViewport = [3, 2, 2, 1];
  const content = '**A**';
  const spans = [{ x: 3, y: 2, width: 1, attributes: { semantics: { bold: true } } }];
  const resultData = { ...readResult, viewport, nextViewport, clipped: { right: true }, rightViewport, content, spans };
  const note = '… Content continues to the right. Read with viewport=[3,2,2,1].';
  const overflow = { ok: false, code: 'read_limit', message: 'Read a smaller viewport.', nextViewport: viewport };
  await f.page({ reply: ({ params }) => params.input.viewport[2] > 300
    ? overflow
    : { ...resultData, contentBlocks: [{ type: 'text', text: content }, { type: 'note', text: note }] } });
  const client = await f.client();
  await client.listTools();
  const result = await client.callTool({ name: 'canvas_read', arguments: { level: 'exact', viewport, include: ['semantics'] } });
  assert.deepEqual(result.content, [{ type: 'text', text: content }, { type: 'text', text: note }]);
  assert.deepEqual(result.structuredContent, resultData);
  const failed = await client.callTool({ name: 'canvas_read', arguments: { level: 'exact', viewport: [3, 2, 301, 1] } });
  assert.equal(failed.isError, true);
  assert.deepEqual(failed.structuredContent, overflow);
});

test('scriptRef resolves current file contents and rejects conflicting or invalid inputs', async t => {
  const f=await fixture(t);
  const page=await f.page({ reply: ({ params }) => ({
    mode: 'apply', scriptHash: 'test', result: params.input, changed: false, bounds: null, version: 'v1',
    operations: 0, writes: 0, durationMs: 0, truncated: false, persistence: 'saved',
  }) });
  const client=await f.client();
  const file=join(f.directory,'script.js');
  const contract=(await client.listTools()).tools.find(tool=>tool.name==='canvas_code');
  assert.ok(contract.inputSchema.properties.scriptRef);
  for(const script of ['return 1;','return 2;']){
    await writeFile(file,script);
    const result=await client.callTool({name:'canvas_code',arguments:{scriptRef:file,mode:'apply'}});
    assert.equal(result.isError,false);
    assert.deepEqual(result.structuredContent.result,{script,mode:'apply'});
  }
  const before=page.calls.length;
  const conflict = await client.callTool({
    name: 'canvas_code', arguments: { scriptRef: file, script: 'return 3;' },
  });
  assert.deepEqual(conflict.structuredContent.fields, ['/script', '/scriptRef']);
  for(const input of [{scriptRef:file,script:'return 3;'},{scriptRef:f.directory},{scriptRef:join(f.directory,'missing')}]){
    assert.equal((await client.callTool({name:'canvas_code',arguments:input})).isError,true);
  }
  await writeFile(file,'x'.repeat(32769));
  assert.equal((await client.callTool({name:'canvas_code',arguments:{scriptRef:file}})).isError,true);
  await writeFile(file,Buffer.from([0xff]));
  assert.equal((await client.callTool({name:'canvas_code',arguments:{scriptRef:file}})).isError,true);
  assert.equal(page.calls.length,before);
  assert.equal((await f.health()).activeRequests,0);
});

test('configured source roots reject outside files and symlink escapes for every file tool', async t => {
  const owner=await fixture(t,{sourceRoots:[]});
  const allowed=join(owner.directory,'allowed');await mkdir(allowed);
  const f=await fixture(t,{sourceRoots:[allowed]});await f.page();const client=await f.client();
  const inside=join(allowed,'script.js'),outside=join(owner.directory,'outside.js'),link=join(allowed,'escape.js');
  await writeFile(inside,'return 1;');await writeFile(outside,'not allowed');await symlink(outside,link);
  assert.equal((await client.callTool({name:'canvas_code',arguments:{scriptRef:inside}})).isError,false);
  for(const file of [outside,link])for(const [name,key] of [['canvas_code','scriptRef'],['canvas_write','sourceRef']]){
    const result=await client.callTool({name,arguments:{[key]:file,at:[0,0]}});
    assert.equal(result.isError,true);assert.match(result.content[0].text,/outside the configured source roots/);
  }
});

test('shared style contract declares fields instead of forcing schema guesses', async t=>{
  const f=await fixture(t);const client=await f.client();const {tools}=await client.listTools();
  for(const name of ['canvas_write','canvas_fill']){
    const style=tools.find(t=>t.name===name).inputSchema.properties.style;
    assert.equal(style.properties.color.type,'string');assert.equal(style.properties.bgColor.type,'string');
    assert.equal(style.properties.attrs.properties.bold.type,'boolean');
  }
});
