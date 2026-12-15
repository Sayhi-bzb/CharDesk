import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })
  ));
});

const runBinary = (
  cwd: string,
  args: readonly string[],
  input = "",
  env: NodeJS.ProcessEnv = process.env,
) => new Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}>((resolve) => {
  const child = spawn(process.execPath, [
    new URL("../dist/cli.js", import.meta.url).pathname,
    ...args,
  ], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("close", (code) => resolve({ code, stdout, stderr }));
  child.stdin.end(input);
});

describe("chardesk executable", () => {
  it("lists only the four public command families", async () => {
    const result = await runBinary(process.cwd(), ["--help"]);
    expect(result.code).toBe(0);
    const families = Array.from(result.stdout.matchAll(/^ {2}chardesk ([a-z]+)/gm), match => match[1]);
    expect([...new Set(families)].sort()).toEqual(["canvas", "export", "replay", "tui"]);
  });

  it.each(["init", "inspect", "render", "migrate", "open", "status", "close", "__serve"])(
    "rejects the retired %s entry point",
    async (name) => {
      const result = await runBinary(process.cwd(), [name, "demo.chardesk"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Expected tui, replay, canvas, or export.");
    },
  );

  it("accepts Agent-authored CharGraph source over stdin", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "chardesk-cli-bin-"));
    temporaryDirectories.push(cwd);
    const result = await runBinary(cwd, [
      "export", "-", "-o", "binary.png", "--json",
    ], [
      "```mermaid",
      "flowchart LR",
      "  Agent --> PNG",
      "```",
    ].join("\n"));

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "rendered",
      renderer: "markdown",
    });
    await expect(access(join(cwd, "binary.png"))).resolves.toBeUndefined();
    expect(Array.from((await readFile(join(cwd, "binary.png"))).slice(0, 4)))
      .toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("inspects stdin without producing an artifact", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "chardesk-cli-bin-"));
    temporaryDirectories.push(cwd);
    const result = await runBinary(cwd, ["canvas", "read", "--source", "-", "--json"], "# Valid");

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "valid",
      renderer: "markdown",
      diagnostics: [],
    });
  });
});
