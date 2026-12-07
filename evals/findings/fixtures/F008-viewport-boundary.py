import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "packages/cli/dist/cli.js"
RUNS = ROOT / "evals/runs"
SEED = ((2, 1, "并行发布证据"), (2, 3, "接口证据"), (40, 3, "存储证据"), (2, 8, "证据汇总"))
STORAGE = "DB_LAG_MS=180 REF=D4P9"
PREFIX = STORAGE[:-2]
NARROW = [0, 0, 60, 13]
WIDE = [0, 0, 78, 13]
BOUNDARY_FIELDS = {"nextViewport", "markdownBlock", "clipped", "overflow", "contentBounds", "truncated"}


def source_rows(content):
    return [line.rstrip() for line in content.splitlines() if "DB_LAG_MS" in line]


def recorded_samples():
    samples = {}
    for trace in sorted(RUNS.glob("pi-agent-whiteboard-parallel*/evidence/summarize-calls.jsonl")):
        source = trace.with_name("after-contributors.json")
        summary = trace.with_name("after-summarize.json")
        if not source.exists() or not summary.exists():
            continue
        source_data = json.loads(source.read_text())
        before = source_rows(source_data["content"])
        after = source_rows(json.loads(summary.read_text())["content"])
        if not before or not after:
            continue
        events = [json.loads(line) for line in trace.read_text().splitlines()]
        writes = [(i, call.get("input", {}).get("content")) for i, call in enumerate(events, 1)
                  if call.get("tool") == "canvas_write" and call.get("code") == 0]
        first_write = writes[0][0] if writes else len(events) + 1
        calls = []
        for i, call in enumerate(events, 1):
            if call.get("tool") not in ("canvas_read", "canvas_search"):
                continue
            output = call.get("output") or {}
            values = [output.get("content", "")]
            for hit in output.get("matches", []):
                values.extend((hit.get("content", ""), hit.get("context", {}).get("content", "")))
            calls.append({
                "line": i, "pre_write": i < first_write, "tool": call["tool"],
                "input": call["input"], "exit": call["code"], "code": output.get("code"),
                "message": output.get("message"),
                "viewport": output.get("viewport"), "returned_storage_lines": source_rows("\n".join(values)),
                "boundary_fields": {key: output[key] for key in sorted(BOUNDARY_FIELDS & output.keys())},
                "notes": [block["text"] for block in output.get("contentBlocks", []) if block["type"] == "note"],
            })
        samples[trace.parents[1].name] = {
            "source_rows": before, "final_rows": after, "writes": writes, "read_and_search_calls": calls,
        }
    return samples


def probe(directory):
    board = directory / "board.chardesk"
    board.write_text("---\nchardesk: document/v1\nmode: freeform\ntitle: Parallel viewport probe\n---\n", encoding="utf-8")
    env = dict(os.environ, CHARDESK_HOME=str(directory / "app"))
    for key in ("CHARDESK_AGENT_ID", "CHARDESK_AGENT_NAME"):
        env.pop(key, None)

    def call(op, payload):
        process = subprocess.run(
            ["bun", str(CLI), "canvas", op, "--file", str(board), "--json"],
            input=json.dumps(payload), env=env, text=True, capture_output=True, timeout=20,
        )
        result = json.loads(process.stdout)
        assert process.returncode == 0, result
        return {"exit": process.returncode, "input": payload, "output": result}

    recorded = RUNS / "pi-agent-whiteboard-parallel-001/evidence"
    contributions = []
    for role in ("api", "storage"):
        events = [json.loads(line) for line in (recorded / f"{role}-calls.jsonl").read_text().splitlines()]
        writes = [event["input"] for event in events if event.get("tool") == "canvas_write" and event.get("code") == 0]
        assert len(writes) == 1, writes
        contributions.extend(writes)
    for item in [{"at": [x, y], "content": text} for x, y, text in SEED] + contributions:
        assert call("write", item)["output"]["persistence"] == "saved"
    assert not list((directory / "app/state/runtimes").glob("*.json"))

    def digest():
        return hashlib.sha256(board.read_bytes()).hexdigest()

    native_before = digest()
    cases = {
        "markdown_60": call("read", {"viewport": NARROW}),
        "markdown_78": call("read", {"viewport": WIDE}),
        "text_60": call("read", {"viewport": NARROW, "format": "text"}),
        "text_78": call("read", {"viewport": WIDE, "format": "text"}),
        "original_60x30": call("read", {"viewport": [0, 0, 60, 30]}),
        "default_read": call("read", {"format": "markdown"}),
        "search_heading": call("search", {"query": "存储证据"}),
        "search_full_60": call("search", {"query": STORAGE, "viewport": NARROW}),
        "search_full_78": call("search", {"query": STORAGE, "viewport": WIDE}),
        "search_full_unbounded": call("search", {"query": STORAGE}),
        "search_suffix": call("search", {"query": "P9"}),
        "search_prefix_with_context": call("search", {"query": PREFIX, "context": {"paddingX": 2, "paddingY": 0}}),
        "search_prefix_with_context_60": call("search", {
            "query": PREFIX, "viewport": NARROW, "context": {"paddingX": 2, "paddingY": 0},
        }),
    }
    values = {key: entry["output"] for key, entry in cases.items()}
    assert len({value["version"] for value in values.values()}) == 1
    assert native_before == digest()
    expected = json.loads((recorded / "after-contributors.json").read_text())
    assert values["text_78"]["content"] == expected["content"]
    for key in ("markdown_60", "markdown_78", "text_60", "text_78", "original_60x30"):
        value = values[key]
        width = cases[key]["input"]["viewport"][2]
        assert value["viewport"] == cases[key]["input"]["viewport"] and value["level"] == "exact"
        assert source_rows(value["content"])[0].endswith(PREFIX if width == 60 else STORAGE)
        assert not (BOUNDARY_FIELDS & value.keys()), value
        notes = [block["text"] for block in value["contentBlocks"] if block["type"] == "note"]
        assert notes == (["Spatial layout is present. Read text or image for coordinates and placement."]
                         if value["format"] == "markdown" else [])
    assert values["default_read"]["viewport"] == [2, 1, 100, 40]
    assert source_rows(values["default_read"]["content"])[0].endswith(STORAGE)
    assert values["search_heading"]["matches"][0]["origin"] == [40, 3]
    assert values["search_full_60"]["matches"] == [] and values["search_full_60"]["next"] is None
    match = {"origin": [40, 4], "bounds": [40, 4, len(STORAGE), 1], "content": STORAGE}
    for key in ("search_full_78", "search_full_unbounded"):
        assert values[key]["matches"] == [match]
    assert values["search_suffix"]["matches"] == [{"origin": [60, 4], "bounds": [60, 4, 2, 1], "content": "P9"}]
    for key, clipped in (("search_prefix_with_context", False), ("search_prefix_with_context_60", True)):
        assert values[key]["contextTruncated"] is clipped
        context = values[key]["matches"][0]["context"]
        assert context["viewport"] == ([38, 4, 22, 1] if clipped else [38, 4, 24, 1])
        assert context["content"].rstrip().endswith(PREFIX if clipped else STORAGE)
    return {"native_sha256": native_before, "no_tui": True, "source_payloads": contributions, "calls": cases}


if __name__ == "__main__":
    samples = recorded_samples()
    assert {"pi-agent-whiteboard-parallel-001", "pi-agent-whiteboard-parallel-002"} <= samples.keys()
    with tempfile.TemporaryDirectory(prefix="chardesk-f008-") as tmp:
        results = {
            "cli": subprocess.check_output(["bun", str(CLI), "--version"], text=True).strip(),
            "cli_sha256": hashlib.sha256(CLI.read_bytes()).hexdigest(),
            "bun": subprocess.check_output(["bun", "--version"], text=True).strip(),
            "platform": platform.platform(),
            "python": platform.python_version(),
            "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
            "tracked_worktree_dirty": bool(subprocess.check_output(["git", "status", "--porcelain", "-uno"], cwd=ROOT)),
            "recorded": samples,
            "control": probe(Path(tmp).resolve()),
        }
    print(json.dumps(results, ensure_ascii=False, indent=2))
