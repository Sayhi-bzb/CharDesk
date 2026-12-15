import argparse
import errno
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import pty
import re
import select
import signal
import statistics
import struct
import tempfile
import termios
import time


ROOT = Path(__file__).resolve().parents[2]
INSPECTOR = ROOT / 'scripts/quality/replay-inspector.ts'
WIDTH, HEIGHT = 132, 34
MARKER = re.compile(rb'Z([A-P]{4})|z([a-p]{4})')
ESCAPE = re.compile(rb'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')
START_MS = 45000
STEPS = 20


def instrument(source, target):
    source = re.sub(
        r"(from ')(\.{1,2}/[^']+)",
        lambda match: match[1] + str((INSPECTOR.parent / match[2]).resolve()),
        source,
    )
    marker = 'const lastRecording = savedWorkspace.lastRecording;'
    if source.count(marker) != 1:
        raise ValueError('Could not find replay startup for viewport presentation probe')
    source = source.replace(
        marker,
        """let markerX: number | undefined;
let markerUpper = false;
renderer.addPostProcessFn((buffer) => {
  if (!canvas.hasDocument) return;
  const x = model.viewport.x;
  if (x !== markerX) {
    markerUpper = !markerUpper;
    markerX = x;
  }
  const marker = 'z' + [...(x + 32768).toString(16).padStart(4, '0')]
    .map(digit => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
  buffer.drawText(markerUpper ? marker.toUpperCase() : marker, 0, renderer.height - 1,
    canvas.colors.foreground, canvas.colors.background);
});""" + '\n' + marker,
    )
    if 'export async function inspectReplay(' in source:
        source += "\nawait inspectReplay({ run: process.argv[3] }, 'test-results/recordings');\n"
    target.write_text(source)


def drag(entry, recording, playing, initial_x, phase, timeline, interval, tsconfig):
    with tempfile.TemporaryDirectory(prefix='chardesk-replay-pan-') as home:
        state = Path(home, 'state/replay/recordings', hashlib.sha256(os.fsencode(recording)).hexdigest() + '.json')
        state.parent.mkdir(parents=True)
        state.write_text(json.dumps(dict(
            schemaVersion=1, playheadOffset=START_MS, canvasX=initial_x, canvasY=8,
            timelineOffset=START_MS, zoom=.5,
        )))
        state.parent.parent.joinpath('workspace.json').write_text(json.dumps(dict(
            schemaVersion=1, timelineOpen=timeline, playbackRate=1,
        )))
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(ROOT)
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', HEIGHT, WIDTH, 0, 0))
            os.environ.update(CHARDESK_HOME=home, TERM='xterm-256color', TERM_PROGRAM='ReplayBenchmark')
            os.execlp('bun', 'bun', '--tsconfig-override', str(tsconfig),
                      str(entry), '--run', str(recording))

        output = bytearray()
        tail = b''
        current_x = None
        sent = {}
        latencies = {}
        presented = {}
        exited = False
        reaped = False

        def pump(seconds):
            nonlocal tail, current_x, exited
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline and not exited:
                if not select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
                    break
                try:
                    data = os.read(fd, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    data = b''
                if not data:
                    exited = True
                    break
                received = time.monotonic()
                output.extend(data)
                for match in MARKER.finditer(tail + data):
                    encoded = (match[1] or match[2]).lower()
                    current_x = sum((digit - 97) * 16 ** (3 - i) for i, digit in enumerate(encoded)) - 32768
                    if current_x in sent:
                        presented.setdefault(current_x, received)
                    for x, started in sent.items():
                        if x <= current_x:
                            latencies.setdefault(x, (received - started) * 1000)
                tail = (tail + data)[-4:]

        def mouse(code, x, suffix='M'):
            os.write(fd, f'\x1b[<{code};{x};5{suffix}'.encode())

        try:
            for _ in range(40):
                pump(.2)
                if current_x == initial_x:
                    break
            if current_x != initial_x:
                visible = ESCAPE.sub(b'\n', output).decode(errors='replace')
                raise RuntimeError(f'Replay failed to open at {initial_x}, received {current_x}\n{visible[-2500:]}')
            pump(phase)
            if playing:
                os.write(fd, b'\x10')
            mouse(0, 50)
            for step in range(1, STEPS + 1):
                pump(interval)
                sent[initial_x + step] = time.monotonic()
                mouse(32, 50 - step)
            mouse(0, 50 - STEPS, 'm')
            pump(.25)
            os.write(fd, b'\x11')
            pump(4)
            if not exited:
                raise RuntimeError('Replay quit timed out')
            status = os.waitpid(pid, 0)[1]
            reaped = True
            saved = json.loads(state.read_text())
            if status or saved['canvasX'] - initial_x != STEPS or saved['canvasY'] != 8 or len(latencies) != STEPS:
                raise RuntimeError(f'Incomplete drag: {saved}, {len(latencies)} steps presented, exit {status}')
            if (saved['playheadOffset'] > START_MS) != playing:
                raise RuntimeError(f'Unexpected playback state: {saved}')
            samples = [round(latencies[x], 2) for x in sent]
            distinct = [presented[x] for x in sent if x in presented]
            gaps = [(later - earlier) * 1000 for earlier, later in zip(distinct, distinct[1:])]
            return dict(samplesMs=samples, presentedPositions=len(distinct),
                        longestFrameGapMs=round(max(gaps, default=0), 2),
                        finalDisplacement=saved['canvasX'] - initial_x, endPlaybackMs=saved['playheadOffset'])
        finally:
            os.close(fd)
            if not reaped:
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                os.waitpid(pid, 0)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--recording', type=Path, default=ROOT / 'test-results/recordings/great-wave-simulation')
    parser.add_argument('--source', type=Path, default=INSPECTOR)
    parser.add_argument('--tsconfig', type=Path, default=ROOT / 'packages/cli/tsconfig.json')
    parser.add_argument('--repeats', type=int, default=4)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--input-interval-ms', type=float, default=48)
    parser.add_argument('--hide-animations', action='store_true')
    parser.add_argument('--hide-timeline', action='store_true')
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be positive')
    if not math.isfinite(args.input_interval_ms) or args.input_interval_ms <= 0:
        parser.error('--input-interval-ms must be positive and finite')
    with tempfile.TemporaryDirectory(prefix='replay-pan-', dir=ROOT / 'test-results') as scratch:
        entry = Path(scratch, 'replay-inspect.ts')
        source = args.source.read_text()
        if args.hide_animations:
            source = source.replace('canvas.focusable = true;', 'canvas.focusable = true;\nsettings.setReplayAnimations(false);')
        instrument(source, entry)
        result = {'terminal': [WIDTH, HEIGHT], 'startMs': START_MS, 'inputIntervalMs': args.input_interval_ms,
                  'animations': not args.hide_animations, 'timeline': not args.hide_timeline, 'scenarios': {}}
        for playing in (False, True):
            for cross, x in ((False, 20), (True, -16)):
                key = f'{"playing" if playing else "paused"}-{"cross" if cross else "within"}'
                runs = [drag(entry, args.recording.resolve(), playing, x, phase * .009,
                             not args.hide_timeline, args.input_interval_ms / 1000, args.tsconfig.resolve())
                        for phase in range(args.repeats)]
                samples = sorted(value for run in runs for value in run['samplesMs'])
                result['scenarios'][key] = dict(
                    p50=round(statistics.median(samples), 2),
                    p95=samples[math.ceil(len(samples) * .95) - 1], longestMs=max(samples), runs=runs,
                )
        report = json.dumps(result, indent=2) + '\n'
        if args.output:
            args.output.write_text(report)
        else:
            print(report, end='')


if __name__ == '__main__':
    main()
