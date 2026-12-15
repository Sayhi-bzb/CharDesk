import { GlobalFonts } from '@napi-rs/canvas';
import { raster, videoViewport } from './replay-video-frame.ts';
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { CanvasHistoryProjection } from '../../packages/local-runtime/src/canvasHistory.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { createReplayEffects } from './replay-effects.ts';
import { readRecording, versionAt, type ReplayRecording } from './replay-recording.ts';

const { values: options } = parseArgs({
  options: {
    case: { type: 'string' },
    all: { type: 'boolean' },
    run: { type: 'string' },
    out: { type: 'string' },
    fps: { type: 'string' },
    codec: { type: 'string' },
    crf: { type: 'string' },
    font: { type: 'string' },
    ffmpeg: { type: 'string' },
    help: { type: 'boolean' },
  },
});
const usage =
  'npm run evals:video -- (--case <id> | --all | --run <directory>) [--out <directory>] [--fps 24] [--codec h264|hevc] [--crf 24] [--font <file>] [--ffmpeg <path>]';
if (options.help) {
  console.log(usage);
  process.exit(0);
}
if ([options.case, options.all, options.run].filter(Boolean).length !== 1) throw Error(usage);
const hevc = options.codec === 'hevc',
  fps = Number(options.fps ?? 24),
  crf = Number(options.crf ?? (hevc ? 28 : 24));
if (
  !['h264', 'hevc'].includes(options.codec ?? 'h264') ||
  !Number.isInteger(fps) ||
  fps < 1 ||
  fps > 60 ||
  !Number.isInteger(crf) ||
  crf < 1 ||
  crf > 51
)
  throw Error(usage);
const encoder = options.ffmpeg ?? process.env.FFMPEG ?? Bun.which('ffmpeg');
if (!encoder) throw Error('Install FFmpeg or pass --ffmpeg <path>.');
const font = options.font ?? join(homedir(), 'Library/Fonts/MapleMonoNL-NF-CN-Regular.ttf');
if ((options.font || existsSync(font)) && !GlobalFonts.registerFromPath(font, 'Replay Mono'))
  throw Error('Invalid font ' + font);
const root = resolve('animation-notes/case'),
  out = resolve(options.out ?? 'test-results/animation-notes/video');
async function render(r: ReplayRecording, file: string, ffmpeg: string) {
  if (!r.versions.length) throw Error('Replay needs Canvas history.');
  const [x, y, cols, rows] = videoViewport(r);
  if (
    ![x, y, cols, rows].every(Number.isSafeInteger) ||
    cols < 1 ||
    rows < 1 ||
    cols > 1200 ||
    rows > 600 ||
    cols * rows > 200000
  )
    throw Error('Unsupported viewport ' + [x, y, cols, rows]);
  const setup = await createTestRenderer({
    width: cols,
    height: rows + 2,
    clock: new ManualClock(),
  });
  const workspace = TerminalWorkspace.empty();
  const projection = new CanvasHistoryProjection(r.versions);
  try {
    const surface = new CanvasSurface(setup.renderer, workspace.model, 'Replay');
    setup.renderer.root.add(surface);
    const effects = createReplayEffects(surface);
    const end = effects.setEvents(
      r.activities ?? [],
      r.calls.map((c) => c.agentId)
    );
    surface.replay = {
      frame: (view, source) =>
        effects.frame(
          view,
          source,
          undefined,
          (v) => projection.includesVersion(v),
          (v, b) => projection.editsAfter(v, b)
        ),
      toggleTimeline: () => {},
      timelineOpen: () => false,
      ownsInput: () => false,
    };
    const origin = r.versions[0]!.timestamp;
    const duration = Math.max(end, r.recordedThrough ?? 0, r.versions.at(-1)!.timestamp) - origin;
    const frames = Math.max(1, Math.ceil((duration * fps) / 1000));
    const { width, height, draw } = raster(cols, rows);
    console.log(file.split('/').at(-1), width + 'x' + height, frames + ' samples');
    const markLastFrameOutsideCanvas = `drawbox=w=16:h=16:y=ih-16:color=white:t=fill:enable='eq(n,${frames - 1})'`;
    const filter = [
      'format=yuv420p',
      'pad=iw:ih+16',
      markLastFrameOutsideCanvas,
      'mpdecimate=hi=1:lo=1:frac=0',
      'crop=iw:ih-16:0:0',
    ].join(',');
    const child = Bun.spawn(
      [
        ffmpeg,
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'rawvideo',
        '-pixel_format',
        'rgba',
        '-video_size',
        width + 'x' + height,
        '-framerate',
        String(fps),
        '-i',
        'pipe:0',
        '-an',
        '-vf',
        filter,
        '-vsync',
        'vfr',
        '-c:v',
        hevc ? 'libx265' : 'libx264',
        '-threads',
        '3',
        ...(hevc ? ['-tag:v', 'hvc1', '-x265-params', 'pools=2:log-level=error'] : []),
        '-crf',
        String(crf),
        '-movflags',
        '+faststart',
        file,
      ],
      { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' }
    );
    const errors = new Response(child.stderr).text();
    try {
      let previous = -1;
      for (let i = 0; i < frames; i++) {
        const time = origin + (i === frames - 1 ? duration : Math.floor((i * 1000) / fps));
        const index = versionAt(r.versions, time);
        if (index !== previous) {
          surface.setInspectionFrame(projection.seek(index));
          workspace.model.viewport = { ...workspace.model.viewport, x, y };
          previous = index;
        }
        effects.seek(time);
        surface.requestRender();
        await setup.renderOnce();
        const area = surface.canvasBounds;
        if (area.width !== cols || area.height !== rows)
          throw Error('Unexpected viewport ' + JSON.stringify(area));
        const pixels = draw(setup.captureSpans().lines.slice(area.y, area.y + rows));
        if (child.exitCode !== null || (await child.stdin.write(pixels)) < 0)
          throw Error('FFmpeg closed the video stream early.');
        await child.stdin.flush();
      }
      await child.stdin.end();
    } catch (error) {
      if (child.exitCode === null) child.kill();
      await child.exited;
      throw Error((await errors).trim() || String(error), { cause: error });
    }
    const code = await child.exited;
    if (code !== 0) throw Error((await errors).trim() || 'FFmpeg exited with code ' + code);
  } finally {
    await setup.dispose();
    projection.dispose();
    workspace.dispose();
  }
}

const cases = options.run
  ? []
  : (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
if (options.case && !cases.includes(options.case))
  throw Error('Unknown case. Choose ' + cases.join(', '));
await mkdir(out, { recursive: true });
for (const id of options.all ? cases : [options.case ?? 'replay']) {
  const dir = await mkdtemp(join(out, '.render-'));
  try {
    if (!options.run)
      await writeFile(
        join(dir, 'recording.json'),
        gunzipSync(await readFile(join(root, id, 'recording.json.gz')))
      );
    const r = await readRecording(options.run ?? dir);
    const file = join(dir, id + '.mp4');
    await render(r, file, encoder);
    const target = join(out, id + '.mp4');
    await rename(file, target);
    console.log(target, (await stat(target)).size, 'bytes');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
