export const cellBrowserProjects = ["chromium", "webkit"];

export function assertCellBrowserHost({ platform = process.platform, env = process.env } = {}) {
  if (platform === "darwin" && env.CODEX_SANDBOX === "seatbelt") {
    throw new Error("Cell browser batch skipped before launch in the macOS Codex sandbox. Use the authorized host or GitHub Verify.");
  }
}

export async function withCellBrowserBatch(projects, launch, run, host) {
  assertCellBrowserHost(host);
  const browsers = new Map();
  try {
    for (const project of projects) {
      if (browsers.has(project)) continue;
      try {
        browsers.set(project, await launch(project));
      } catch (cause) {
        throw new Error(`Cell browser batch stopped during ${project} startup: ${cause.message}`, { cause });
      }
    }
    return await run(browsers);
  } finally {
    await Promise.allSettled([...browsers.values()].map(browser => browser.close()));
  }
}

export async function startCellBrowserServer(browserType, headless) {
  const server = await browserType.launchServer({ host: "127.0.0.1", headless, timeout: 15_000 });
  try {
    const preflight = await browserType.connect(server.wsEndpoint(), { timeout: 10_000 });
    await preflight.close();
    return server;
  } catch (error) {
    await Promise.allSettled([server.close()]);
    throw error;
  }
}
