import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { prepareCastFonts } from './cast-fonts.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    font: { type: 'string' },
    'fallback-font': { type: 'string', multiple: true, default: [] },
    'font-size': { type: 'string', default: '18' },
    fps: { type: 'string', default: '30' },
    ntrecord: { type: 'string' },
    ffmpeg: { type: 'string' },
    help: { type: 'boolean' },
  },
});

if (values.help) {
  console.log('npm run evals:render -- <terminal.cast> [--out <directory>] [--font <file>]');
  console.log(
    'Options: --fallback-font <file> --font-size <px> --fps <rate> --ntrecord <path> --ffmpeg <path>'
  );
  process.exit(0);
}
if (positionals.length !== 1) throw new Error('Supply one local terminal.cast file.');

const cast = resolve(positionals[0]!);
const output = resolve(values.out ?? join(dirname(cast), 'render'));
const font = resolve(values.font ?? join(homedir(), 'Library/Fonts/MapleMonoNL-NF-CN-Regular.ttf'));
const fallbackFonts = values['fallback-font']!.map((path) => resolve(path));
const fontSize = positiveNumber(values['font-size']!, 'font-size');
const fps = positiveNumber(values.fps!, 'fps');
if (fps < 1 || fps > 120) throw new Error('--fps must be between 1 and 120.');

const ntrecord = executable(values.ntrecord, 'ntrecord');
const ffmpeg = executable(values.ffmpeg, 'ffmpeg');

function executable(path: string | undefined, name: string) {
  const binary = path ? resolve(path) : Bun.which(name);
  if (!binary) throw new Error(`Install ${name} or provide its path with --${name}.`);
  return binary;
}

function positiveNumber(value: string, name: string) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0)
    throw new Error(`--${name} must be a positive number.`);
  return number;
}

async function sha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function describeFont(path: string) {
  if (!(await Bun.file(path).exists())) {
    throw new Error(
      `Font file unavailable: ${path}. Supply a local font with --font or --fallback-font.`
    );
  }
  return { path, sha256: await sha256(path) };
}

type CastHeader = {
  version?: number;
  width?: number;
  height?: number;
  theme?: unknown;
  term?: { cols?: number; rows?: number; theme?: unknown };
};

async function readHeader(path: string) {
  const input = createReadStream(path);
  const reader = createInterface({ input, crlfDelay: Infinity });
  try {
    const first = await reader[Symbol.asyncIterator]().next();
    if (first.done) throw new Error('The terminal recording is empty.');
    const header: CastHeader = JSON.parse(first.value);
    if (header.version !== 2 && header.version !== 3)
      throw new Error('Expected asciicast v2 or v3.');
    const columns = header.version === 3 ? header.term?.cols : header.width;
    const rows = header.version === 3 ? header.term?.rows : header.height;
    if (
      !columns ||
      !rows ||
      !Number.isInteger(columns) ||
      !Number.isInteger(rows) ||
      columns < 1 ||
      rows < 1
    )
      throw new Error('The terminal record does not specify a valid grid size.');
    return {
      version: header.version,
      columns,
      rows,
      theme: (header.version === 3 ? header.term?.theme : header.theme) ?? null,
    };
  } finally {
    reader.close();
    input.destroy();
  }
}

let active: ReturnType<typeof Bun.spawn> | undefined;
let cancelled = false;
const cancel = () => {
  cancelled = true;
  active?.kill();
};
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);

async function run(command: string[], env = process.env) {
  if (cancelled) throw new Error('Terminal rendering cancelled.');
  const child = Bun.spawn(command, { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  active = child;
  try {
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (cancelled) throw new Error('Terminal rendering cancelled.');
    if (status !== 0)
      throw new Error(
        `${command[0]} exited with status ${status}: ${stderr.trim() || stdout.trim()}`
      );
    return stdout.trim();
  } finally {
    active = undefined;
  }
}

async function render() {
  const [header, castHash, primaryFont, fallbacks] = await Promise.all([
    readHeader(cast),
    sha256(cast),
    describeFont(font),
    Promise.all(fallbackFonts.map(describeFont)),
  ]);
  const recorderVersion = await run([ntrecord, '--version']);
  const encoderVersion = (await run([ffmpeg, '-version'])).split('\n')[0];
  const alreadyExists = await stat(output).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }
  );
  if (alreadyExists) throw new Error(`Output directory already exists: ${output}`);
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(join(parent, '.cast-render-'));
  try {
    const bin = join(scratch, 'bin');
    await mkdir(bin);
    await symlink(ffmpeg, join(bin, 'ffmpeg'));
    const { subsets, missing } = await prepareCastFonts(cast, [font, ...fallbackFonts], scratch);
    if (missing.length) console.warn(`${missing.length} code points lack configured glyphs. Check the render manifest.`);
    const env = {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      TMPDIR: scratch,
      NTRECORD_FONT_PATH: [...fallbackFonts, ...subsets.map(subset => subset.path)].join(delimiter),
    };
    const video = join(scratch, 'terminal.mp4');
    const started = performance.now();
    await run(
      [
        ntrecord,
        'render',
        cast,
        '-o',
        video,
        '-font',
        font,
        '-font-size',
        String(fontSize),
        '-fps',
        String(fps),
      ],
      env
    );
    const renderMs = Math.round(performance.now() - started);
    await run(
      [ffmpeg, '-v', 'error', '-xerror', '-i', video, '-map', '0:v:0', '-f', 'null', '-'],
      env
    );
    if ((await sha256(cast)) !== castHash)
      throw new Error('The terminal recording changed during rendering.');
    const manifest = {
      schemaVersion: 1,
      kind: 'terminal-cast-render',
      source: { path: relative(output, cast), sha256: castHash, ...header },
      rendering: {
        recorderVersion,
        encoderVersion,
        paletteSource: header.theme ? 'cast' : 'renderer-default',
        primaryFont,
        fallbacks,
        bundledFallbacks: await Promise.all(subsets.map(async ({ source, path }) => ({
          source, sha256: await sha256(path),
        }))),
        uncoveredCodePoints: missing,
        fontSize,
        fps,
        playbackSpeed: 1,
      },
      video: { path: 'terminal.mp4', sha256: await sha256(video), bytes: (await stat(video)).size },
      verification: { decoded: true, renderMs, intermediateFrameFiles: 0 },
    };
    const manifestPath = join(scratch, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    if (cancelled) throw new Error('Terminal rendering cancelled.');
    await mkdir(output);
    await rename(video, join(output, 'terminal.mp4'));
    await rename(manifestPath, join(output, 'manifest.json'));
    console.log(join(output, 'terminal.mp4'));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

try {
  await render();
} finally {
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
}
