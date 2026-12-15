import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [protocolTarball, coreTarball, renderingTarball, fontsTarball, mapleTarball, cliTarball, mcpTarball, capabilitiesTarball] = process.argv.slice(2).map((value) =>
  value ? path.resolve(value) : value
);

if (!protocolTarball || !coreTarball || !renderingTarball || !fontsTarball || !mapleTarball || !cliTarball || !mcpTarball || !capabilitiesTarball) {
  throw new Error(
    "Usage: node scripts/release/smoke-packed-packages.mjs <protocol.tgz> <cell-core.tgz> <rendering.tgz> <fonts.tgz> <font-maple.tgz> <cli.tgz> <mcp.tgz> <canvas-capabilities.tgz>"
  );
}

for (const tarball of [protocolTarball, coreTarball, renderingTarball, fontsTarball, mapleTarball, cliTarball, mcpTarball, capabilitiesTarball]) {
  if (!fs.existsSync(tarball)) {
    throw new Error(`Missing package tarball: ${tarball}`);
  }
}

const temporaryDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), "chardesk-package-smoke-")
);
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

try {
  fs.writeFileSync(
    path.join(temporaryDirectory, "package.json"),
    JSON.stringify({ private: true, type: "module" }, null, 2)
  );
  execFileSync(
    npmCommand,
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      protocolTarball,
      coreTarball,
      renderingTarball,
      fontsTarball,
      mapleTarball,
      cliTarball,
      mcpTarball,
      capabilitiesTarball,
    ],
    { cwd: temporaryDirectory, stdio: "inherit" }
  );

  const smokeTest = `
    import fs from "node:fs";
    import { CHARDESK_SYSTEM_FONT_PROFILE } from "@chardesk/fonts";
    import { MAPLE_FONT_PROFILE } from "@chardesk/font-maple";
    import { parseCharDeskText } from "@chardesk/protocol";
    import { normalizeCellRect } from "@chardesk/cell-core";
    import { DEFAULT_CHARDESK_CELL_METRICS } from "@chardesk/rendering";
    import { resolveCharDeskContentTheme } from "@chardesk/rendering/theme";
    import { tools as sharedTools, toolNames } from "@chardesk/canvas-capabilities/contracts";
    import { tools as mcpTools } from "@chardesk/mcp/contracts";

    if (mcpTools !== sharedTools || !toolNames.has("canvas_read")) {
      throw new Error("Packed MCP did not consume the shared Canvas contract");
    }

    const parsed = parseCharDeskText("A界");
    if (parsed.width !== 3 || parsed.cells.length !== 2) {
      throw new Error("Protocol package returned an unexpected Unicode cell layout");
    }
    if (normalizeCellRect({ x: 1, y: 2, width: 3, height: 4 }).width !== 3) {
      throw new Error("Cell Core package did not export geometry helpers");
    }
    if (!DEFAULT_CHARDESK_CELL_METRICS || typeof resolveCharDeskContentTheme !== "function") {
      throw new Error("Rendering package did not export its runtime entries");
    }
    if (!CHARDESK_SYSTEM_FONT_PROFILE?.families?.text) {
      throw new Error("Fonts package did not export its renderer profile");
    }
    if (MAPLE_FONT_PROFILE?.capabilities?.display?.families?.regular?.includes("Maple") !== true) {
      throw new Error("Maple package did not compose a display profile");
    }
    for (const relativePath of [
      "node_modules/@chardesk/fonts/fonts.css",
      "node_modules/@chardesk/fonts/manifest.json",
      "node_modules/@chardesk/font-maple/fonts.css",
      "node_modules/@chardesk/font-maple/manifest.json",
    ]) {
      if (!fs.existsSync(new URL(relativePath, import.meta.url))) {
        throw new Error(\`Missing published font asset: \${relativePath}\`);
      }
    }
  `;
  const smokeTestPath = path.join(temporaryDirectory, "smoke.mjs");
  fs.writeFileSync(smokeTestPath, smokeTest);
  execFileSync(process.execPath, [smokeTestPath], {
    cwd: temporaryDirectory,
    stdio: "inherit",
  });
  const cli = path.join(
    temporaryDirectory,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "chardesk.cmd" : "chardesk",
  );
  const cliManifest = JSON.parse(fs.readFileSync(path.join(
    temporaryDirectory,
    "node_modules",
    "@chardesk",
    "cli",
    "package.json",
  ), "utf8"));
  if (cliManifest.bin?.chardesk !== "dist/cli.js" || !fs.existsSync(cli)) {
    throw new Error("Packed CLI did not install the chardesk executable");
  }
  if (!fs.existsSync(path.join(
    temporaryDirectory,
    "node_modules",
    "@chardesk",
    "cli",
    "CHANGELOG.md",
  ))) {
    throw new Error("Packed CLI did not include its changelog");
  }
  if (fs.existsSync(path.join(temporaryDirectory, "node_modules", "@chardesk", "cli", "dist", "runtime"))) {
    throw new Error("Packed CLI still contains the retired browser preview");
  }
  const mcpManifest = JSON.parse(fs.readFileSync(path.join(
    temporaryDirectory,
    "node_modules",
    "@chardesk",
    "mcp",
    "package.json",
  ), "utf8"));
  if (mcpManifest.bin?.["chardesk-mcp"] !== "bin/chardesk-mcp.mjs") {
    throw new Error("Packed MCP package did not install its executable");
  }
  const replayHome = path.join(temporaryDirectory, "replay-home");
  execFileSync(cli, ["replay", "demo", "--seconds", "1"], {
    cwd: temporaryDirectory,
    env: { ...process.env, CHARDESK_HOME: replayHome },
    timeout: 30_000,
  });
  const library = path.join(replayHome, "data", "recordings");
  const [recording] = fs.readdirSync(library);
  const archive = JSON.parse(fs.readFileSync(path.join(library, recording, "recording.json"), "utf8"));
  if (!archive.versions?.length || !archive.activities?.length) {
    throw new Error("Packed Replay demo did not capture Canvas activity");
  }
  const document = "demo.chardesk";
  execFileSync(cli, ["canvas", "manage", "create", document, "--title", "Packed CLI"], {
    cwd: temporaryDirectory,
    stdio: "inherit",
  });
  const written = JSON.parse(execFileSync(cli, ["canvas", "write", "--file", document, "--json"], {
    cwd: temporaryDirectory,
    env: { ...process.env, CHARDESK_HOME: path.join(temporaryDirectory, "home") },
    input: JSON.stringify({ at: [0, 0], content: "Packed CLI 界" }),
    encoding: "utf8",
  }));
  if (written.persistence !== "saved") throw new Error("Packed CLI did not persist Canvas edits");
  execFileSync(cli, ["canvas", "read", "--source", document, "--json"], {
    cwd: temporaryDirectory,
    stdio: "inherit",
  });
  execFileSync(cli, ["export", document, "-o", "demo.png"], {
    cwd: temporaryDirectory,
    stdio: "inherit",
  });
  if (!fs.readFileSync(path.join(temporaryDirectory, "demo.png")).subarray(1, 4).equals(Buffer.from("PNG"))) {
    throw new Error("Packed CLI did not render a PNG artifact");
  }
} finally {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}

console.log("Packed package smoke test passed.");
