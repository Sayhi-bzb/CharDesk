"""Built CLI acceptance on a POSIX PTY; not physical-terminal evidence."""

import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time


ROOT = Path(__file__).resolve().parents[3]
BUN = shutil.which("bun")
assert BUN, "Bun must be on PATH"
CLI = [BUN, str(ROOT / "packages/cli/dist/cli.js")]


class Terminal:
    def __init__(self, directory, settings=None, workspace=None):
        self.directory = Path(directory)
        self.target = self.directory / "shared.chardesk"
        self.target.write_text("---\nchardesk: document/v1\nmode: freeform\ntitle: Shared\n---\n")
        self.env = dict(os.environ, CHARDESK_HOME=str(self.directory / "home"),
                        TERM="xterm-256color", COLORTERM="truecolor",
                        TERM_PROGRAM="WarpTerminal", LC_ALL="C.UTF-8")
        for name in ("TMUX", "STY", "ZELLIJ", "CHARDESK_TRACE_INPUT"):
            self.env.pop(name, None)
        self.wire = bytearray()
        self.master, self.slave = pty.openpty()
        fcntl.ioctl(self.slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
        self.modes = termios.tcgetattr(self.slave)
        args = ["tui", str(self.target)]
        if workspace is not None:
            args += ["--workspace", str(workspace)]
        if settings is not None:
            config = self.directory / "terminal.json"
            config.write_text(json.dumps(settings))
            args += ["--settings", str(config)]
        self.child = subprocess.Popen(CLI + args, stdin=self.slave,
                                      stdout=self.slave, stderr=self.slave,
                                      env=self.env, cwd=self.directory, close_fds=True)

    def drain(self, seconds=0.05):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if select.select([self.master], [], [], 0.01)[0]:
                self.wire.extend(os.read(self.master, 65536))

    def until(self, predicate, label):
        end = time.monotonic() + 10
        while not predicate():
            self.drain()
            assert self.child.poll() is None, (label, self.wire[-1500:])
            assert time.monotonic() < end, (label, self.wire[-1500:])

    def send(self, data):
        os.write(self.master, data)
        self.drain()

    def click(self, x, y):
        self.send(f"\x1b[<0;{x+1};{y+1}M\x1b[<0;{x+1};{y+1}m".encode())

    def click_edit(self):
        control = re.compile(rb"\x1b\[1;(\d+)H(?:\x1b\[[0-9;]*m)*" + re.escape(b"[Edit]"))
        self.until(lambda: control.search(self.wire), "Edit in header")
        self.click(int(control.search(self.wire).group(1)) - 1, 0)

    def call(self, operation, payload, success=True):
        with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
            command = subprocess.Popen(CLI + ["canvas", operation, "--file", str(self.target), "--json"],
                                       stdin=subprocess.PIPE, stdout=output, stderr=errors,
                                       env=self.env, cwd=self.directory)
            command.stdin.write(json.dumps(payload).encode())
            command.stdin.close()
            end = time.monotonic() + 15
            try:
                while command.poll() is None:
                    self.drain()
                    assert time.monotonic() < end, "CLI request timed out"
                output.seek(0)
                errors.seek(0)
                data = json.loads(output.read())
                assert (command.returncode == 0) == success, (data, errors.read())
                return data
            finally:
                if command.poll() is None:
                    command.kill()
                    command.wait()

    def read(self):
        return self.call("read", {"viewport": [-10, -10, 70, 35]})

    def stopped(self):
        end = time.monotonic() + 10
        while self.child.poll() is None:
            self.drain()
            assert time.monotonic() < end, self.wire[-1500:]
        self.drain()
        assert self.child.returncode == 0, self.wire[-1500:]
        assert termios.tcgetattr(self.slave) == self.modes, "Terminal modes were not restored"
        assert b"\x1b[?1049l" in self.wire, "Alternate screen was not released"

    def close(self):
        if self.child.poll() is None:
            self.child.kill()
            self.child.wait(timeout=5)
        os.close(self.master)
        os.close(self.slave)


def shared_canvas(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    t.click_edit()
    t.click(0, 1)
    t.send("HUMAN界".encode())
    initial = t.read()
    assert "HUMAN界" in initial["content"], initial
    request = {"at": [20, 5], "content": "AGENT", "baseVersion": initial["version"], "requestId": "pty-agent"}
    written = t.call("write", request)
    assert written["persistence"] == "saved", written
    t.send(b"!")
    after = t.read()
    assert "HUMAN界!" in after["content"] and "AGENT" in after["content"], after
    stale = t.call("write", {"at": [0, 0], "content": "LOST", "baseVersion": initial["version"]}, False)
    assert stale["code"] == "version_conflict", stale
    repeated = t.call("write", request)
    assert repeated["version"] == written["version"], repeated
    assert t.read()["version"] == after["version"]
    t.send(b"\x11")
    t.stopped()
    reopened = t.read()
    assert reopened["version"] == after["version"] and "HUMAN界!" in reopened["content"], reopened
    t.call("write", request)
    assert t.read()["version"] == after["version"]


def stop_workspace(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    stop = CLI + ["tui", "--stop"]
    wrong = subprocess.run(stop, env=t.env, cwd=t.directory, capture_output=True, timeout=10)
    assert wrong.returncode == 1 and b"No running TUI" in wrong.stderr, wrong
    assert t.child.poll() is None
    t.send(b"i")
    t.send(b"STOP_SAVED")
    with subprocess.Popen(stop + ["--workspace", "explicit.json"], env=t.env,
                          cwd=t.directory, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as stopped:
        try:
            deadline = time.monotonic() + 15
            while stopped.poll() is None:
                t.drain()
                assert time.monotonic() < deadline, "Workspace stop timed out"
            out, err = stopped.communicate()
            assert stopped.returncode == 0 and b"Workspace saved and TUI stopped." in out, (out, err)
        finally:
            if stopped.poll() is None:
                stopped.kill()
    t.stopped()
    assert "STOP_SAVED" in t.target.read_text()


def interrupted_ui(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    t.click_edit()
    t.click(0, 1)
    t.send(b"BEFORE")
    before = t.read()
    t.send(b"\x1bOP")
    t.send(b"MUST_NOT_EDIT")
    assert t.read()["version"] == before["version"]
    t.send(b"\x1b")
    t.drain(0.1)
    t.send(b"\x1b[<0;2;3M\x1b[<32;8;5M")
    fcntl.ioctl(t.slave, termios.TIOCSWINSZ, struct.pack("HHHH", 6, 18, 0, 0))
    t.child.send_signal(signal.SIGWINCH)
    t.drain(0.1)
    t.send(b"\x1b[<0;8;5m")
    fcntl.ioctl(t.slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
    t.child.send_signal(signal.SIGWINCH)
    t.drain(0.1)
    t.click(0, 1)
    t.send(b"AFTER")
    after = t.read()
    assert "AFTER" in after["content"] and "MUST_NOT_EDIT" not in after["content"], after
    t.child.send_signal(signal.SIGTERM)
    t.stopped()
    assert t.read()["version"] == after["version"]


def markdown_theme(t):
    def glyph_is_colored(text, rgb):
        run = rb"\x1b\[38;2;" + rgb + rb"m(?:\x1b\[[0-9;]*m)*[^\x1b]*" + re.escape(text)
        return re.search(run, t.wire) is not None

    def row_has_background(row, rgb):
        run = rb"\x1b\[" + str(row).encode() + rb";[0-9]+H(?:\x1b\[[0-9;]*m)*\x1b\[48;2;" + rgb + rb"m"
        return re.search(run, t.wire) is not None

    def paste_at(x, y, heading):
        t.click(x, y)
        t.wire.clear()
        t.send(b"\x1b[200~" + heading + b" **stars**\n\n```python\nfor star in stars:\n    print(star)\n```\x1b[201~")
        t.until(lambda: heading in t.wire, "pasted Markdown")
        t.wire.clear()
        t.click(x - 1, y)

    t.until(lambda: b"48;2;239;241;245m" in t.wire, "Latte canvas")
    t.click_edit()
    paste_at(25, 9, b"FirstProbe")
    t.until(lambda: glyph_is_colored(b"FirstProbe", b"76;79;105"), "original Markdown ink")
    t.until(lambda: glyph_is_colored(b"for", b"136;57;239"), "original Python keyword")
    before = t.read()["version"]

    t.wire.clear()
    t.click(3, 0)
    t.until(lambda: b"Theme" in t.wire, "appearance panel")
    for _ in range(4):
        t.send(b"\x1b[B")
    t.send(b"\r")
    t.until(lambda: b"[ Apply ]" in t.wire, "theme picker")
    t.send(b"\x1b[B")
    t.send(b"\x1b[B")
    t.until(lambda: b"48;2;30;30;46m" in t.wire, "Mocha preview")
    t.wire.clear()
    t.send(b"\r")
    settings = t.directory / "terminal.json"
    def mocha_saved():
        canvas_theme = json.loads(settings.read_text()).get("textProfile", {}).get("canvasTheme", {})
        return canvas_theme.get("id") == "catppuccin-mocha"
    t.until(mocha_saved, "Mocha applied")
    t.until(lambda: row_has_background(1, b"30;30;46"), "header uses Mocha")
    t.until(lambda: row_has_background(23, b"30;30;46"), "last canvas row uses Mocha")
    t.until(lambda: row_has_background(24, b"30;30;46"), "status bar uses Mocha")
    t.wire.clear()
    t.send(b"\x1b")
    t.until(lambda: glyph_is_colored(b"FirstProbe", b"205;214;244"), "existing Markdown recolored")
    t.until(lambda: glyph_is_colored(b"for", b"203;166;247"), "existing Python recolored")
    assert t.read()["version"] == before, "Theme change wrote document cells"

    paste_at(5, 15, b"SecondProbe")
    t.until(lambda: glyph_is_colored(b"SecondProbe", b"205;214;244"), "new paste uses Mocha ink")
    t.until(lambda: glyph_is_colored(b"for", b"203;166;247"), "new paste uses Mocha syntax colors")
    written = t.call("write", {
        "at": [65, 2], "format": "markdown", "content": "**AgentProbe**",
    })
    read = t.call("read", {"viewport": written["bounds"], "include": ["semantics", "appearance"]})
    assert read["content"] == "**AgentProbe**", read
    assert read["spans"][0]["attributes"] == {
        "semantics": {"bold": True},
        "appearance": {"foreground": "#f38ba8", "background": "#1e1e2e"},
    }, read
    t.child.send_signal(signal.SIGTERM)
    t.stopped()


def active_cell_focus(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    t.call("write", {
        "at": [5, 3], "content": "\x1b[48;2;132;137;161mX\x1b[0m",
        "format": "ansi", "writeMode": "replace",
    })
    cell = re.compile(rb"\x1b\[(\d+);(\d+)H(?:\x1b\[[0-9;]*m)*\x1b\[48;2;132;137;161mX")
    t.until(lambda: cell.search(t.wire), "cell with same background as Mocha cursor")
    row, column = map(int, cell.search(t.wire).groups())
    t.click_edit()
    t.wire.clear()
    t.click(column - 1, row - 1)
    focus = rb"\x1b\[" + f"{row};{column}".encode() + rb"H(?:\x1b\[[0-9;]*m)*\x1b\[48;2;0;0;0mX"
    t.until(lambda: re.search(focus, t.wire), "active cell is painted with contrasting full-cell fill")
    assert b"\x1b[?25h" not in t.wire, "Clicking a cell showed the native caret"
    t.wire.clear()
    t.send(b"Z")
    t.until(lambda: b"\x1b[?25h" in t.wire, "Typing shows the native caret")
    assert "Z" in t.read()["content"]
    t.child.send_signal(signal.SIGTERM)
    t.stopped()


def keyboard_normalization(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    t.send(b"\x1b[73;5:3u")
    t.send(b"\x1b[73;5:2u")
    t.send(b"X")
    assert "X" not in t.read()["content"], "Release or repeat activated Edit"
    t.send(b"\x1b[73;5u")
    t.send(b"Y")
    assert "Y" in t.read()["content"], "Uppercase CSI-u did not activate Edit"
    t.send(b"\x1b[7u")
    t.send(b"Z")
    assert "Z" not in t.read()["content"], "Literal control character did not activate Hand"
    t.child.send_signal(signal.SIGTERM)
    t.stopped()


def canvas_keyboard_workflow(t):
    t.until(lambda: b"F1 for shortcuts" in t.wire, "startup")
    t.send(b"i")
    t.send(b"Iq")
    assert "Iq" in t.read()["content"], "Edit did not receive literal text"
    t.send(b"\x1b")
    t.send(b"\x1b[27;1:2u")
    t.send(b"q")
    assert "Iqq" in t.read()["content"], "Repeated Escape escaped to Hand"
    t.send(b"\x1b")
    t.send(b"\x1b")
    t.send(b"q")
    t.stopped()
    assert "Iqq" in t.target.read_text(), "Keyboard quit did not save edits"


for scenario in (shared_canvas, stop_workspace, interrupted_ui, markdown_theme, active_cell_focus, keyboard_normalization, canvas_keyboard_workflow):
    with tempfile.TemporaryDirectory(prefix="chardesk-tui-acceptance-") as directory:
        theme = "catppuccin-latte" if scenario is markdown_theme else "catppuccin-mocha"
        settings = {
            "version": 1,
            "values": {"autoCheckUpdates": False, "language": "en", "cursorStyle": "line"},
            "textProfile": {"canvasTheme": {"kind": "builtin", "id": theme}},
        } if scenario in (markdown_theme, active_cell_focus) else None
        if scenario is keyboard_normalization:
            settings = {
                "version": 1,
                "values": {"autoCheckUpdates": False, "language": "en"},
                "shortcuts": {"terminal.edit": [["Ctrl+Shift+I"]], "terminal.hand": [["Ctrl+G"]]},
            }
        terminal = Terminal(directory, settings, "explicit.json" if scenario is stop_workspace else None)
        try:
            scenario(terminal)
            print(json.dumps({"scenario": scenario.__name__, "status": "passed", "evidence": "pty"}), flush=True)
        finally:
            terminal.close()
