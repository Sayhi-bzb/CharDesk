import { describe, expect, it, vi } from "vitest";
import { isCellTestListing, startCellBrowserServer, withCellBrowserBatch } from "./browser-batch.mjs";
import { cellBrowserStartupMessage, reportCellBrowserStartupError } from "./browser-startup-reporter.mjs";

describe("Cell browser batch", () => {
  it("allows offline listing only when Playwright UI and watch mode are disabled", () => {
    expect(isCellTestListing(["--list"], {})).toBe(true);
    expect(isCellTestListing(["--", "--list"], {})).toBe(false);
    for (const option of ["--ui", "--ui-host", "--ui-port=5000"]) {
      expect(() => isCellTestListing(["--list", option])).toThrow("cannot be combined");
    }
    expect(() => isCellTestListing(["--list"], { PWTEST_WATCH: "1" })).toThrow("cannot be combined");
  });

  it("reports worker startup errors without interrupting ordinary product failures", () => {
    const send = vi.fn();
    reportCellBrowserStartupError([{ message: "expect(locator).toHaveText failed" }], send);
    expect(send).not.toHaveBeenCalled();
    const message = "Error: browserType.connect: WebSocket closed";
    reportCellBrowserStartupError([{ message }], send);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: cellBrowserStartupMessage, message });
  });

  it("blocks the known macOS sandbox before invoking the launcher or tests", async () => {
    const launch = vi.fn();
    const run = vi.fn();
    await expect(withCellBrowserBatch(["chromium", "webkit"], launch, run, {
      platform: "darwin", env: { CODEX_SANDBOX: "seatbelt", CI: "true" },
    })).rejects.toThrow("skipped before launch");
    expect(launch).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("stops on the first launch error instead of starting the next engine", async () => {
    const launch = vi.fn().mockRejectedValue(new Error("MachPort permission denied"));
    const run = vi.fn();
    await expect(withCellBrowserBatch(["chromium", "webkit"], launch, run, {
      platform: "darwin", env: {},
    })).rejects.toThrow("stopped during chromium startup");
    expect(launch).toHaveBeenCalledExactlyOnceWith("chromium");
    expect(run).not.toHaveBeenCalled();
  });

  it("stops on a failed preflight disconnect and closes the started process", async () => {
    const server = { wsEndpoint: () => "stub", close: vi.fn() };
    const browserType = {
      launchServer: vi.fn().mockResolvedValue(server),
      connect: vi.fn().mockResolvedValue({
        close: vi.fn().mockRejectedValue(new Error("disconnect failed")),
      }),
    };
    const run = vi.fn();
    await expect(withCellBrowserBatch(["webkit", "chromium"], () => startCellBrowserServer(browserType, true), run, {
      platform: "linux", env: { GITHUB_ACTIONS: "true" },
    })).rejects.toThrow("disconnect failed");
    expect(browserType.launchServer).toHaveBeenCalledTimes(1);
    expect(browserType.connect).toHaveBeenCalledTimes(1);
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("starts each engine once and closes it after running on a supported host", async () => {
    const server = { close: vi.fn() };
    const launch = vi.fn().mockResolvedValue(server);
    const run = vi.fn().mockResolvedValue(0);
    await expect(withCellBrowserBatch(["chromium", "webkit", "chromium"], launch, run, {
      platform: "linux", env: { GITHUB_ACTIONS: "true" },
    })).resolves.toBe(0);
    expect(launch.mock.calls).toEqual([["chromium"], ["webkit"]]);
    expect(run).toHaveBeenCalledExactlyOnceWith(new Map([["chromium", server], ["webkit", server]]));
    expect(server.close).toHaveBeenCalledTimes(2);
  });
});
