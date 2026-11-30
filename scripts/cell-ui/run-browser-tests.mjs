import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { assertCellBrowserHost, cellBrowserProjects, isCellTestListing, startCellBrowserServer, withCellBrowserBatch } from "./browser-batch.mjs";
import { cellBrowserStartupMessage } from "./browser-startup-reporter.mjs";

const require = createRequire(import.meta.url);
const gallery = fileURLToPath(new URL("../../apps/cell-ui/", import.meta.url));
const args = process.argv.slice(2);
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
  const cliArgs = [...args];
  for (const [name, browser] of browsers) {
    env[`CHARDESK_CELL_E2E_${name.toUpperCase()}_WS`] = browser.wsEndpoint();
  }
  const managed = browsers.size > 0;
  const reporterIndex = cliArgs.findLastIndex(argument => argument === "--reporter" || argument.startsWith("--reporter="));
  if (managed && reporterIndex >= 0) {
    const reporter = fileURLToPath(new URL("./browser-startup-reporter.mjs", import.meta.url));
    const valueIndex = cliArgs[reporterIndex] === "--reporter" ? reporterIndex + 1 : reporterIndex;
    if (cliArgs[valueIndex]) cliArgs[valueIndex] += `,${reporter}`;
  }
  return new Promise((resolve, reject) => {
    const cli = spawn(process.execPath, [require.resolve("@playwright/test/cli"), "test", ...cliArgs], {
      cwd: gallery, env, stdio: managed ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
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
    cli.on("message", message => {
      if (message?.type !== cellBrowserStartupMessage || stopped) return;
      console.error(`Cell browser batch stopped during worker startup: ${message.message}`);
      stop();
    });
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
  if (isCellTestListing(args) || args[0] === "--help" || args[0] === "-h") {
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
