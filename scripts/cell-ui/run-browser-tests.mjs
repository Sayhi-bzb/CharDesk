import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { assertCellBrowserHost, cellBrowserProjects, startCellBrowserServer, withCellBrowserBatch } from "./browser-batch.mjs";

const require = createRequire(import.meta.url);
const gallery = fileURLToPath(new URL("../../apps/cell-ui/", import.meta.url));
const args = process.argv.slice(2);
const noBrowser = args.some(arg => ["--list", "--help", "-h"].includes(arg));
const selected = args.flatMap((arg, index) => arg === "--project"
  ? [args[index + 1]]
  : arg.startsWith("--project=") ? [arg.slice("--project=".length)] : []);
const projects = selected.length ? cellBrowserProjects.filter(project => selected.some(pattern =>
  pattern === project || pattern?.includes("*") && new RegExp(
    `^${pattern.split("*").map(RegExp.escape).join(".*")}$`, "iu",
  ).test(project),
)) : cellBrowserProjects;

function runPlaywright(browsers = new Map()) {
  const env = { ...process.env };
  for (const [name, browser] of browsers) {
    env[`CHARDESK_CELL_E2E_${name.toUpperCase()}_WS`] = browser.wsEndpoint();
  }
  return new Promise((resolve, reject) => {
    const cli = spawn(process.execPath, [require.resolve("@playwright/test/cli"), "test", ...args], {
      cwd: gallery, env, stdio: "inherit",
    });
    let stopped = false;
    const stop = () => {
      stopped = true;
      cli.kill();
    };
    const removeListeners = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      for (const browser of browsers.values()) browser.off("close", stop);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    for (const browser of browsers.values()) browser.once("close", stop);
    cli.once("error", error => {
      removeListeners();
      reject(error);
    });
    cli.once("exit", code => {
      removeListeners();
      resolve(stopped ? 1 : code ?? 1);
    });
  });
}

try {
  if (noBrowser) {
    process.exitCode = await runPlaywright();
  } else {
    assertCellBrowserHost();
    if (projects.length === 0) throw new Error("Cell browser projects are chromium and webkit.");
    const playwright = await import("playwright");
    const headless = !args.some(arg => arg === "--headed" || arg.startsWith("--debug")) && !process.env.PWDEBUG;
    process.exitCode = await withCellBrowserBatch(
      projects, project => startCellBrowserServer(playwright[project], headless), runPlaywright,
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
