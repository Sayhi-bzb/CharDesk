import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { searchManual } from '../../apps/docs/reader/search.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), 'chardesk-docs-smoke-'));
const artifacts = process.argv[2] ? path.resolve(process.argv[2]) : temporary;
const run = (program, args, cwd = root) => execFileSync(program, args, { cwd, stdio: 'inherit' });
try {
  run(process.execPath, ['scripts/docs/pack-template.mjs', artifacts]);
  const archive = (await readdir(artifacts)).find(file => file.endsWith('.tgz'));
  assert(archive);
  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(path.join(consumer, 'package.json'), '{"name":"docs-smoke","private":true}');
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', path.join(artifacts, archive)], consumer);
  const cli = path.join(consumer, 'node_modules/@chardesk/docs-template/cli.mjs');

  await mkdir(path.join(consumer, 'docs'));
  await writeFile(path.join(consumer, 'docs/index.md'), '# 教师手册\n\n开头唯一内容。\n\n## 初次运行\n\n```sh\n## 代码行\n```\n\n### 独立试跑\n\n中文搜索命中。\n\n[参考](reference.md#用法)');
  await writeFile(path.join(consumer, 'docs/reference.md'), '# 命令参考\n\n## 用法\n\n另一个页面。');
  await writeFile(path.join(consumer, 'docs/plain.md'), '# 无章节\n\n无标题正文。');
  await writeFile(path.join(consumer, 'navigation.json'), JSON.stringify({ groups: [{ title: '入门', pages: ['index', 'reference'] }] }));
  await writeFile(path.join(consumer, 'docs.config.json'), JSON.stringify({ title: '教师手册', language: 'zh-CN',
    content: 'docs', home: 'index', navigation: 'navigation.json', siteUrl: 'https://example.invalid/guide/' }));
  await verifyDevEntry(consumer, cli);
  run(process.execPath, [cli, 'build'], consumer);
  const dist = path.join(consumer, 'dist');
  const index = await readFile(path.join(dist, 'index.html'), 'utf8');
  assert.match(index, /lang="zh-CN"/u);
  assert.match(index, /id="manual-content"/u);
  assert.doesNotMatch(index, /class="manual-fallback"/u);
  await readFile(path.join(dist, 'plain/index.html'), 'utf8');
  await readFile(path.join(dist, 'reference/index.html'), 'utf8');
  const pages = JSON.parse(await readFile(path.join(dist, 'api/search'), 'utf8'));
  assert.equal(searchManual(pages, '中文搜索命中')[0]?.url, '/guide/#独立试跑');
  assert.equal(searchManual(pages, '开头唯一内容')[0]?.url, '/guide/');
  assert.equal(searchManual(pages, '无标题正文')[0]?.url, '/guide/plain/');
  assert(!pages.flatMap(page => page.sections).some(section => section.title === '代码行'));
  assert.match(await readFile(path.join(dist, 'llms.txt'), 'utf8'), /https:\/\/example\.invalid\/guide\/reference\//u);

  const manual = path.join(consumer, 'manual');
  await mkdir(manual);
  for (const entry of ['content/manual', 'public', 'docs.config.json']) {
    await cp(path.join(root, 'apps/docs', entry), path.join(manual, entry), { recursive: true });
  }
  run(process.execPath, [cli, 'build'], manual);
  assert.match(await readFile(path.join(manual, 'dist/index.html'), 'utf8'), /https:\/\/docs\.chardesk\.com\//u);
  console.log('Verified the packaged template with independent Chinese Markdown and the CharDesk manual.');
} finally {
  await rm(temporary, { recursive: true, force: true });
}

async function verifyDevEntry(consumer, cli) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, [cli, 'dev', '--port', String(port)], { cwd: consumer, stdio: 'inherit' });
  const done = once(server, 'exit');
  const url = `http://127.0.0.1:${port}/guide/`;
  try {
    const deadline = Date.now() + 20_000;
    while (true) {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
      if (response?.ok) {
        const html = await response.text();
        const entry = html.match(/import\("([^"]*entry\.client\.tsx)"\)/u)?.[1];
        assert(entry, 'Expected a client entry in the development page.');
        const module = await fetch(new URL(entry, url), { signal: AbortSignal.timeout(5_000) });
        assert.equal(module.status, 200, `Failed to load ${entry}`);
        return;
      }
      if (Date.now() > deadline || server.exitCode !== null) throw new Error(`Docs development server unavailable at ${url}.`);
      await delay(250);
    }
  } finally {
    server.kill();
    await done;
  }
}
