import argparse
from contextlib import ExitStack, closing
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import pty
import select
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
DIST = ROOT / "packages/cli/dist"
CLI = [shutil.which("bun") or "bun", str(DIST / "cli.js")]
VIEW = {"viewport": [0, 0, 16, 2], "format": "text", "level": "exact"}
SEED = "---\nchardesk: document/v1\nmode: freeform\ntitle: Concurrency Probe\n---\nSTART\n"
SCENARIOS = {
    "disjoint": (False, [[0, 1], [8, 1]]),
    "same_base_overlap": (True, [[0, 1], [0, 1]]),
    "same_base_disjoint": (True, [[0, 1], [8, 1]]),
    "unconditional_overlap": (False, [[0, 1], [0, 1]]),
}


def collect(child, stdout, stderr):
    status = child.wait(timeout=35)
    stdout.seek(0)
    stderr.seek(0)
    return {"pid": child.pid, "exit": status, "response": json.load(stdout),
            "stderr": stderr.read().decode(errors="replace")}


def kill(child):
    if child.poll() is None:
        child.kill()
        child.wait(timeout=5)


class Canvas:
    def __init__(self, directory, stack):
        self.stack = stack
        self.directory = directory
        self.target = directory / "board.chardesk"
        self.target.write_text(SEED)
        self.home = directory / "app"
        self.env = dict(os.environ, CHARDESK_HOME=str(self.home), TERM="xterm-256color",
                        COLORTERM="truecolor", TERM_PROGRAM="xterm", LC_ALL="C.UTF-8")
        for key in ("CHARDESK_AGENT_ID", "CHARDESK_AGENT_NAME", "CHARDESK_TRACE_INPUT",
                    "TMUX", "STY", "ZELLIJ"):
            self.env.pop(key, None)
        for key in list(self.env):
            if key.upper() in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY"):
                self.env.pop(key)
        self.env.update(NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost")

    def command(self, operation, agent):
        return CLI + ["canvas", operation, "--file", str(self.target), "--json",
                      "--agent", agent]

    def call(self, operation, payload, agent):
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            child = subprocess.Popen(self.command(operation, agent), env=self.env, cwd=self.directory,
                                     stdin=subprocess.PIPE, stdout=stdout, stderr=stderr)
            try:
                child.stdin.write(json.dumps(payload).encode())
                child.stdin.close()
                return collect(child, stdout, stderr)
            finally:
                kill(child)

    def race(self, operation, payloads, order):
        with ExitStack() as stack:
            clients = {}
            clock = time.monotonic_ns()
            for agent in order:
                stdout = stack.enter_context(tempfile.TemporaryFile())
                stderr = stack.enter_context(tempfile.TemporaryFile())
                child = subprocess.Popen(self.command(operation, agent), env=self.env,
                                         cwd=self.directory, stdin=subprocess.PIPE,
                                         stdout=stdout, stderr=stderr)
                stack.callback(kill, child)
                child.stdin.write(json.dumps(payloads[agent]).encode())
                child.stdin.flush()
                clients[agent] = (child, stdout, stderr)
            assert all(child.poll() is None for child, *_ in clients.values())
            release_ns = {}
            for agent in order:
                clients[agent][0].stdin.close()
                release_ns[agent] = time.monotonic_ns() - clock
            return {agent: {"input": payloads[agent], "stdin_eof_ns": release_ns[agent],
                            **collect(*clients[agent])} for agent in payloads}

    def owner(self):
        catalog = self.home / "data/catalog.sqlite"
        with closing(sqlite3.connect(catalog.as_uri() + "?mode=ro", uri=True)) as db:
            row = db.execute("SELECT pid FROM write_owners WHERE path = ?", (str(self.target),)).fetchone()
            return row[0] if row else None

    def gated_search(self, payload, contenders):
        ready = self.directory / "claim-ready"
        release = self.directory / "claim-release"
        preload = Path(__file__).with_name("hold-search-claim.mjs")
        env = dict(self.env, F007_CLAIM_READY=str(ready), F007_CLAIM_RELEASE=str(release))
        agent = "holder"
        cli = self.command("search", agent)
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            child = subprocess.Popen([cli[0], "--preload", str(preload), *cli[1:]], env=env,
                                     cwd=self.directory, stdin=subprocess.PIPE,
                                     stdout=stdout, stderr=stderr)
            try:
                child.stdin.write(json.dumps(payload).encode())
                child.stdin.close()
                deadline = time.monotonic() + 10
                while not ready.exists():
                    if child.poll() is not None:
                        raise RuntimeError(collect(child, stdout, stderr))
                    assert time.monotonic() < deadline, "Search did not reach the claim gate"
                    time.sleep(0.01)
                owner = self.owner()
                assert owner == child.pid and child.poll() is None
                searches = self.race("search", contenders, list(contenders))
                assert self.owner() == owner and child.poll() is None
                release.touch()
                holder = collect(child, stdout, stderr)
                assert self.owner() is None
                return {"owner_pid_while_contenders_run": owner,
                        "holder": {"input": payload, **holder}, "contenders": searches}
            finally:
                kill(child)

    def endpoints(self):
        records = []
        for path in (self.home / "state" / "runtimes").glob("*.json"):
            record = json.loads(path.read_text())
            if str(self.target) in record["paths"]:
                records.append({"pid": record["pid"], "instance": record["instance"]})
        return records

    def start_tui(self):
        master, slave = pty.openpty()
        self.stack.callback(os.close, master)
        self.stack.callback(os.close, slave)
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
        child = subprocess.Popen(CLI + ["tui", str(self.target)], env=self.env, cwd=self.directory,
                                 stdin=slave, stdout=slave, stderr=slave)
        self.stack.callback(kill, child)
        log = bytearray()
        done = threading.Event()

        def drain():
            while not done.is_set():
                if select.select([master], [], [], 0.05)[0]:
                    log.extend(os.read(master, 65536))

        reader = threading.Thread(target=drain, daemon=True)
        reader.start()

        def stop_reader():
            done.set()
            reader.join(timeout=1)

        self.stack.callback(stop_reader)

        deadline = time.monotonic() + 10
        while not self.endpoints() or b"F1 for shortcuts" not in log:
            assert child.poll() is None, (child.returncode, log[-1500:])
            assert time.monotonic() < deadline, log[-1500:]
            time.sleep(0.02)
        assert [endpoint["pid"] for endpoint in self.endpoints()] == [child.pid]
        return child

    def stop_tui(self, child):
        stop = subprocess.run(CLI + ["tui", "--stop"], env=self.env, cwd=self.directory,
                              capture_output=True, timeout=15)
        assert stop.returncode == 0, stop.stderr
        assert child.wait(timeout=10) == 0
        assert not self.endpoints()
        return {"exit": stop.returncode, "stdout": stop.stdout.decode().strip(), "host_exit": child.returncode}


def receipt(call):
    out = call["response"]
    if call["exit"] == 0 and out.get("changed") and out.get("persistence") == "saved":
        return "saved"
    if out.get("code") == "version_conflict" and call["exit"] == 1:
        return "version_conflict"
    if (out.get("code") == "local_operation_failed" and call["exit"] == 1
            and "open in another CharDesk instance" in out["message"]):
        return "owner_busy"
    return "unexpected"


def checked_read(canvas, agent):
    call = canvas.call("read", VIEW, agent)
    assert call["exit"] == 0 and call["response"]["version"], call
    return call


def attempt(mode, name, iteration):
    conditional, positions = SCENARIOS[name]
    pair = ["client-a", "client-b"]
    marks = ["AAAA", "BBBB"]
    with tempfile.TemporaryDirectory(prefix="chardesk-race-") as folder, ExitStack() as stack:
        canvas = Canvas(Path(folder).resolve(), stack)
        host = canvas.start_tui() if mode == "tui" else None
        endpoints = canvas.endpoints()
        assert bool(endpoints) == bool(host)
        before = {agent: checked_read(canvas, agent) for agent in pair}
        snapshots = [call["response"] for call in before.values()]
        base = snapshots[0]["version"]
        assert snapshots[1]["version"] == base and snapshots[0]["content"] == snapshots[1]["content"]
        payloads = {
            agent: {"at": at, "content": mark, "format": "text", "writeMode": "replace",
                    **({"baseVersion": base} if conditional else {})}
            for agent, at, mark in zip(pair, positions, marks)
        }
        order = pair if iteration % 2 else pair[::-1]
        race = canvas.race("write", payloads, order)
        assert race[pair[0]]["pid"] != race[pair[1]]["pid"]
        assert bool(canvas.endpoints()) == bool(host)
        after = checked_read(canvas, "inspector")
        immediate = after["response"]
        outcomes = {agent: receipt(call) for agent, call in race.items()}
        row = immediate["content"].splitlines()[1]
        present = {agent: row[at[0]:at[0] + len(mark)] == mark
                   for agent, at, mark in zip(pair, positions, marks)}
        followup = {}
        for agent in pair:
            if outcomes[agent] == "owner_busy":
                followup[agent] = canvas.call("write", payloads[agent], agent)
        final = checked_read(canvas, "inspector")
        closed = canvas.stop_tui(host) if host else None
        reopened = checked_read(canvas, "inspector")
        return {
            "mode": mode, "scenario": name, "iteration": iteration, "host_endpoints": endpoints,
            "before": before, "writes": race, "outcomes": outcomes, "present_after_race": present,
            "after_race": after, "owner_busy_followup": followup, "final": final,
            "stop": closed, "reopened_without_tui": reopened,
            "native_file_sha256": hashlib.sha256(canvas.target.read_bytes()).hexdigest(),
        }


def search_attempt(mode, iteration):
    queries = {agent: {"query": query} for agent, query in zip(
        ("client-a", "client-b", "client-c"), ("START", "TAR", "ART")
    )}
    with tempfile.TemporaryDirectory(prefix="chardesk-search-race-") as folder, ExitStack() as stack:
        canvas = Canvas(Path(folder).resolve(), stack)
        host = canvas.start_tui() if mode == "tui" else None
        endpoints = canvas.endpoints()
        assert bool(endpoints) == bool(host)
        before = checked_read(canvas, "inspector")
        baseline = before["response"]
        native_before = hashlib.sha256(canvas.target.read_bytes()).hexdigest()
        order = list(queries) if iteration % 2 else list(reversed(queries))
        parallel = canvas.race("search", queries, order)
        contenders = {agent: queries[agent] for agent in ("client-b", "client-c")}
        gate = canvas.gated_search(queries["client-a"], contenders) if not host else None
        after = checked_read(canvas, "inspector")
        stopped = canvas.stop_tui(host) if host else None
        reopened = checked_read(canvas, "inspector")
        native_after = hashlib.sha256(canvas.target.read_bytes()).hexdigest()
        assert native_after == native_before
        assert after["response"] == baseline == reopened["response"]
        for agent, call in parallel.items():
            if call["exit"] == 0:
                assert call["response"]["version"] == baseline["version"]
                assert [hit["content"] for hit in call["response"]["matches"]] == [queries[agent]["query"]]
            else:
                assert not host and receipt(call) == "owner_busy", call
        if gate:
            assert gate["holder"]["exit"] == 0 and gate["holder"]["response"]["version"] == baseline["version"]
            assert [hit["content"] for hit in gate["holder"]["response"]["matches"]] == ["START"]
            assert all(receipt(call) == "owner_busy" for call in gate["contenders"].values())
        assert any(call["exit"] == 0 for call in parallel.values())
        return {
            "mode": mode, "iteration": iteration, "host_endpoints": endpoints,
            "before": before, "parallel_searches": parallel, "gated_headless_search": gate,
            "after": after, "stop": stopped, "reopened_without_tui": reopened,
            "native_sha256_before": native_before, "native_sha256_after": native_after,
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repeat", type=int, default=5)
    parser.add_argument("--mode", choices=["headless", "tui", "both"], default="both")
    parser.add_argument("--probe", choices=["write", "search"], default="write")
    args = parser.parse_args()
    modes = ["headless", "tui"] if args.mode == "both" else [args.mode]
    print(json.dumps({
        "kind": "environment", "platform": platform.platform(), "python": sys.version.split()[0],
        "bun": subprocess.check_output([CLI[0], "--version"], text=True).strip(),
        "cli": subprocess.check_output([*CLI, "--version"], text=True).strip(),
        "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "tracked_worktree_dirty": bool(subprocess.check_output(["git", "status", "--porcelain", "-uno"], cwd=ROOT)),
        "tracked_diff_sha256": hashlib.sha256(subprocess.check_output(["git", "diff", "HEAD", "--binary"], cwd=ROOT)).hexdigest(),
        "bundle_sha256": {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                          for path in sorted(DIST.glob("*.js"))},
        "target": "fresh local .chardesk file and isolated shared CHARDESK_HOME per trial",
        "tui": {"pty": [100, 24], "keyboard_mouse_bytes_sent": 0, "loopback_bypasses_environment_proxy": True},
        "repeats_per_scenario": args.repeat,
        "probe": args.probe,
    }), flush=True)
    for mode in modes:
        if args.probe == "search":
            for iteration in range(1, args.repeat + 1):
                print(json.dumps(search_attempt(mode, iteration)), flush=True)
            continue
        for name in SCENARIOS:
            for iteration in range(1, args.repeat + 1):
                print(json.dumps(attempt(mode, name, iteration)), flush=True)


if __name__ == "__main__":
    main()
