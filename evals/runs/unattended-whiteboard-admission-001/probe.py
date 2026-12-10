import argparse
from contextlib import ExitStack, contextmanager
import hashlib
import json
from pathlib import Path
import platform
import runpy
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile
import time

HERE = Path(__file__).resolve().parent
HISTORICAL = HERE.parent / "unattended-whiteboard-concurrency-001"
drivers = runpy.run_path(str(HISTORICAL / "probe.py"))
ROOT, DIST, CLI, VIEW = (drivers[key] for key in ("ROOT", "DIST", "CLI", "VIEW"))
Canvas, checked_read, collect, kill, receipt = (
    drivers[key] for key in ("Canvas", "checked_read", "collect", "kill", "receipt")
)
QUERIES = {"search-a": {"query": "START"}, "search-b": {"query": "TAR"}, "search-c": {"query": "ART"}}
READS = {"read-a": VIEW, "read-b": VIEW}
NEW_TEXT = {"at": [0, 1], "content": "NEW", "format": "text", "writeMode": "replace"}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bundle_fingerprint():
    paths = sorted(path for path in DIST.rglob("*") if path.is_file())
    entries = [(path.relative_to(DIST).as_posix(), digest(path)) for path in paths]
    return {
        "entry_sha256": dict(entries)["cli.js"],
        "tree_sha256": hashlib.sha256(json.dumps(entries, separators=(",", ":")).encode()).hexdigest(),
        "files": len(entries),
    }


def launch_searches(canvas, iteration):
    order = list(QUERIES)
    return canvas.race("search", QUERIES, order if iteration % 2 else order[::-1])


def check_searches(searches, version):
    assert len({call["pid"] for call in searches.values()}) == len(QUERIES)
    for agent, call in searches.items():
        result = call["response"]
        assert call["exit"] == 0, call
        assert result["version"] == version, call
        assert [match["content"] for match in result["matches"]] == [QUERIES[agent]["query"]], call


@contextmanager
def writer_gate(canvas):
    ready = canvas.directory / "writer-claim-ready"
    release = canvas.directory / "writer-claim-release"
    env = dict(canvas.env, F007_CLAIM_READY=str(ready), F007_CLAIM_RELEASE=str(release))
    cli = canvas.command("write", "writer")
    argv = [cli[0], "--preload", str(HISTORICAL / "hold-search-claim.mjs"), *cli[1:]]
    with TemporaryFile() as stdout, TemporaryFile() as stderr:
        child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=stdout, stderr=stderr,
                                 env=env, cwd=canvas.directory)
        try:
            child.stdin.write(json.dumps(NEW_TEXT).encode())
            child.stdin.close()
            deadline = time.monotonic() + 10
            while not ready.exists() or not ready.read_text():
                if child.poll() is not None:
                    raise RuntimeError(collect(child, stdout, stderr))
                assert time.monotonic() < deadline, "Writer never reached the committed claim gate"
                time.sleep(0.01)
            assert ready.read_text() == str(child.pid)
            assert canvas.owner() == child.pid
            yield child, release, stdout, stderr
        finally:
            kill(child)


def readonly_while_owned(canvas, owner_pid, baseline, file_sha, iteration):
    assert canvas.owner() == owner_pid
    reads = canvas.race("read", READS, list(READS))
    assert len({call["pid"] for call in reads.values()}) == len(READS)
    for call in reads.values():
        assert call["exit"] == 0 and call["response"] == baseline, call
    searches = launch_searches(canvas, iteration)
    check_searches(searches, baseline["version"])
    assert canvas.owner() == owner_pid and digest(canvas.target) == file_sha
    return {"owner_pid_before_and_after": owner_pid, "reads": reads, "searches": searches}


def read_trial(mode, scenario, iteration):
    with TemporaryDirectory(prefix="chardesk-admission-") as folder, ExitStack() as stack:
        canvas = Canvas(Path(folder).resolve(), stack)
        host = canvas.start_tui() if mode == "tui" else None
        endpoints = canvas.endpoints()
        assert bool(endpoints) == bool(host)
        before = checked_read(canvas, "baseline")
        baseline = before["response"]
        file_sha = digest(canvas.target)
        owner = canvas.owner()
        assert owner == (host.pid if host else None)
        writer, held = None, None
        if scenario == "parallel_search":
            searches = launch_searches(canvas, iteration)
            check_searches(searches, baseline["version"])
            assert canvas.owner() == owner and digest(canvas.target) == file_sha
        elif host:
            held = readonly_while_owned(canvas, host.pid, baseline, file_sha, iteration)
            writer = canvas.call("write", NEW_TEXT, "writer")
            assert canvas.owner() == host.pid
        else:
            with writer_gate(canvas) as (child, release, stdout, stderr):
                held = readonly_while_owned(canvas, child.pid, baseline, file_sha, iteration)
                assert child.poll() is None
                release.touch()
                writer = collect(child, stdout, stderr)
                assert canvas.owner() is None
        after = checked_read(canvas, "after")
        final = after["response"]
        if writer is None:
            assert final == baseline
        else:
            assert receipt(writer) == "saved", writer
            assert writer["response"]["version"] == writer["response"]["persistedVersion"] == final["version"]
            assert final["version"] != baseline["version"] and final["content"].splitlines()[1].rstrip() == "NEW"
        stopped = canvas.stop_tui(host) if host else None
        assert canvas.owner() is None
        reopened = checked_read(canvas, "reopened")
        assert reopened["response"] == final
        return {
            "mode": mode, "scenario": scenario, "iteration": iteration, "host_endpoints": endpoints,
            "before": before, "owner_before": owner, "native_sha256_before": file_sha,
            **({"searches": searches} if scenario == "parallel_search" else
               {"under_lease": held, "writer": {"input": NEW_TEXT, **writer}}),
            "after": after, "stop": stopped, "reopened": reopened,
            "native_sha256_after": digest(canvas.target), "owner_after_close": canvas.owner(),
        }


def write_trial(mode, scenario, iteration):
    trial = drivers["attempt"](mode, scenario, iteration)
    writes = trial["writes"]
    baseline = trial["before"]["client-a"]["response"]
    final = trial["final"]["response"]
    assert not trial["owner_busy_followup"], trial
    assert trial["after_race"]["response"] == trial["reopened_without_tui"]["response"] == final
    assert final["version"] != baseline["version"] and final["canvasId"] == baseline["canvasId"]
    assert final["content"].splitlines()[0].rstrip() == "START"
    committed = [call for call in writes.values() if receipt(call) == "saved"]
    latest = [call for call in committed if call["response"]["version"] == final["version"]]
    assert len(latest) == 1
    assert any(call["response"]["persistedVersion"] == final["version"] for call in committed)
    if scenario == "disjoint":
        assert len(committed) == 2 and not any("baseVersion" in call["input"] for call in writes.values())
        assert final["content"].splitlines()[1] == "AAAA    BBBB    "
    else:
        assert len(committed) == 1
        assert all(call["input"]["baseVersion"] == baseline["version"] for call in writes.values())
        conflict, = [call for call in writes.values() if receipt(call) == "version_conflict"]
        result = conflict["response"]
        assert result["ok"] is False and result["baseVersion"] == baseline["version"]
        assert result["currentVersion"] == final["version"]
        position = latest[0]["input"]["at"][0]
        mark = latest[0]["input"]["content"]
        assert final["content"].splitlines()[1] == (" " * position + mark).ljust(16)
    return trial


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repeat", type=int, default=6)
    parser.add_argument("--mode", choices=["headless", "tui", "both"], default="both")
    parser.add_argument("--expected-entry-sha256")
    args = parser.parse_args()
    assert args.repeat > 0
    modes = ("headless", "tui") if args.mode == "both" else (args.mode,)
    fingerprint = bundle_fingerprint()
    if args.expected_entry_sha256:
        assert fingerprint["entry_sha256"] == args.expected_entry_sha256, fingerprint
    print(json.dumps({
        "kind": "environment", "bundle": fingerprint, "mode": args.mode,
        "platform": platform.platform(), "python": platform.python_version(),
        "bun": subprocess.check_output([CLI[0], "--version"], text=True).strip(),
        "cli": subprocess.check_output([*CLI, "--version"], text=True).strip(),
        "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "repeats_per_scenario": args.repeat,
        "tui": {"pty": [100, 24], "keyboard_mouse_bytes_sent": 0},
    }), flush=True)
    for mode in modes:
        for trial_fn, scenarios in (
            (read_trial, ("parallel_search", "read_search_under_write_lease")),
            (write_trial, ("disjoint", "same_base_overlap", "same_base_disjoint")),
        ):
            for scenario in scenarios:
                for iteration in range(1, args.repeat + 1):
                    print(json.dumps(trial_fn(mode, scenario, iteration)), flush=True)
    assert bundle_fingerprint() == fingerprint
    print(json.dumps({"kind": "bundle_rechecked", "bundle": fingerprint}), flush=True)


if __name__ == "__main__":
    main()
