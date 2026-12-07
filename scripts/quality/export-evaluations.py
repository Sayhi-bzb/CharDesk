import argparse
import json
from datetime import date
from pathlib import Path

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from yaml import safe_load


ROOT = Path(__file__).resolve().parents[2]
EVALS = ROOT / "evals"
DEFAULT_OUTPUT = ROOT / "test-results/evals/chardesk-evals.xlsx"
CELL_TEXT_LIMIT = 32_767


def read_yaml(source):
    return safe_load(source.read_text(encoding="utf-8"))


def append_row(sheet, values):
    cells = []
    for value in values:
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False, indent=2)
        if isinstance(value, date):
            value = value.isoformat()
        if isinstance(value, str):
            value = ILLEGAL_CHARACTERS_RE.sub("�", value)
            if len(value) > CELL_TEXT_LIMIT:
                suffix = "\n[已截断，完整内容见原始记录]"
                value = value[: CELL_TEXT_LIMIT - len(suffix)] + suffix
        cells.append(value)
    sheet.append(cells)
    for cell in sheet[sheet.max_row]:
        if isinstance(cell.value, str):
            cell.data_type = "s"


def record_id(source, reference):
    return read_yaml(source.parent / reference)["id"]


def run_evidence(workbook):
    runs = workbook.create_sheet("运行")
    calls = workbook.create_sheet("工具调用")
    append_row(runs, ["运行 ID", "用例 ID", "时间 UTC", "CharDesk 提交", "发行版", "Agent",
                      "Agent 版本", "模型", "推理设置", "Skill 提交", "访问范围",
                      "总耗时 (秒)", "模型轮数", "调用数", "CLI 错误数", "CLI 中位数 (ms)",
                      "CLI 累计 (ms)", "收件箱完成数", "评分", "模型回答", "来源"])
    append_row(calls, ["运行 ID", "序号", "工具", "参数", "结果", "退出码", "耗时 (ms)", "证据"])
    for source in sorted((EVALS / "runs").glob("*/run.yaml")):
        run = read_yaml(source)
        agent, metrics, build = (run.get(field) or {} for field in ("agent", "metrics", "build"))
        case_id = record_id(source, run["case"]) if run.get("case") else None
        evidence = run.get("evidence", {})
        reply_path = evidence.get("model_reply")
        reply = (source.parent / reply_path).read_text(encoding="utf-8").rstrip() if reply_path else None
        append_row(runs, [
            run["id"], case_id, run.get("started_at"),
            build.get("chardesk_commit") or build.get("checkout_commit"),
            build.get("distribution"), agent.get("harness") or run.get("type"),
            agent.get("harness_version"), agent.get("model"), agent.get("thinking"),
            agent.get("skill_commit"), agent.get("access"), metrics.get("wall_seconds"),
            metrics.get("assistant_turns"), metrics.get("tool_calls"), metrics.get("cli_errors"),
            metrics.get("cli_median_ms"), metrics.get("cli_total_ms"),
            metrics.get("completed_inbox_entries"), run.get("results"), reply,
            str(source.relative_to(ROOT)),
        ])
        if evidence.get("tool_calls"):
            trace = source.parent / evidence["tool_calls"]
            index = 0
            with trace.open(encoding="utf-8") as lines:
                for line_number, line in enumerate(lines, 1):
                    if not line.strip():
                        continue
                    call = json.loads(line)
                    if "tool" not in call:
                        continue
                    index += 1
                    append_row(calls, [run["id"], index, call["tool"], call.get("input"),
                                       call.get("output"), call.get("code"), call.get("ms"),
                                       f"{trace.resolve().relative_to(ROOT)}:{line_number}"])


def export(output):
    workbook = Workbook()
    findings = workbook.active
    findings.title = "问题"
    append_row(findings, ["问题 ID", "标题", "状态", "预期", "实际", "归因状态", "归因范围",
                          "归因依据", "最小复现", "运行 ID", "证据路径", "修复提交", "复验运行", "来源"])
    for source in sorted((EVALS / "findings").glob("*.yaml")):
        finding = read_yaml(source)
        attribution = finding.get("attribution") or {}
        runs = [record_id(source, reference) for reference in finding.get("runs", [])]
        evidence = [
            str((source.parent / location).resolve().relative_to(ROOT))
            for location in (finding.get("evidence") or {}).values()
        ]
        append_row(findings, [
            finding["id"], finding["title"], finding["status"], finding.get("expected"),
            finding.get("observed"), attribution.get("status"), attribution.get("component"),
            attribution.get("evidence"), finding.get("reproduction"), "\n".join(runs),
            "\n".join(evidence), finding.get("fix_commit"), finding.get("verification_run"),
            str(source.relative_to(ROOT)),
        ])

    cases = workbook.create_sheet("用例")
    append_row(cases, ["用例 ID", "标题", "界面", "初始画布", "任务原文", "允许的工具", "通过条件", "来源"])
    for source in sorted((EVALS / "cases").glob("*.yaml")):
        case = read_yaml(source)
        append_row(cases, [case["id"], case["title"], case["surface"], case.get("seed"),
                           case.get("prompt"), case.get("allowed_operations"),
                           case.get("criteria"), str(source.relative_to(ROOT))])

    run_evidence(workbook)
    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export recorded CharDesk evaluations to a plain .xlsx workbook.")
    parser.add_argument("output", nargs="?", type=Path, default=DEFAULT_OUTPUT)
    options = parser.parse_args()
    if options.output.suffix.lower() != ".xlsx":
        parser.error("output must end in .xlsx")
    export(options.output)
    print(options.output.resolve())
