import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { serializeCharDeskDocumentEnvelope } from "@chardesk/document";
import { fileCommand } from "./file-command.js";
import { createCanvasFile } from "./create.js";
import {
  CharDeskCliCommandError,
  decodeUtf8,
  resolveCharDeskInput,
  type CharDeskInputModeOption,
  type ResolvedCharDeskInput,
} from "./input.js";
import {
  CharDeskCliRenderError,
  compileInspectSource,
  renderSource,
  type CharDeskCliDiagnostic,
  type CharDeskCliOutputFormat,
} from "./render.js";
import {
  CharDeskCliRasterProcessError,
  renderSourceInRasterProcess,
} from "./raster-process.js";
import {
  projectCharDeskInspect,
  type CharDeskInspectRegion,
} from "./inspect.js";

type CommonCommand = {
  input: string;
  inputMode: CharDeskInputModeOption;
  json: boolean;
};

type CreateCommand = {
  kind: "create";
  file: string;
  title?: string;
  mode: "freeform" | "slide";
};

type RenderCommand = CommonCommand & {
  kind: "export";
  output: string;
  format: CharDeskCliOutputFormat;
  scale: number;
  padding: number;
  strict: boolean;
};

type InspectCommand = CommonCommand & {
  kind: "read";
  canvas: boolean;
  region?: CharDeskInspectRegion;
  ruler: boolean;
  styles: boolean;
};

type CliCommand = CreateCommand | RenderCommand | InspectCommand;

type CliOutput = Pick<Writable, "write">;

type CliStreams = {
  stdin: AsyncIterable<Uint8Array | string>;
  stdout: CliOutput;
  stderr: Pick<Writable, "write">;
};

class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

const CLI_USAGE = [
  "Usage:",
  "  chardesk --version               Print the installed distribution version",
  "  chardesk                         Open the terminal Canvas (Bun required)",
  "  chardesk tui [files.chardesk…]    Open the terminal Canvas",
  "  chardesk tui --stop [--workspace path]  Save and stop the running terminal Canvas",
  "  chardesk replay [run-directory]   Browse recordings or open a replay",
  "  chardesk replay record [options]  Record an isolated Canvas session",
  "  chardesk replay demo [options]    Record a live scripted demo",
  "  chardesk canvas <operation> [--file path | --session id] --json",
  "    Operations: manage, read, search, write, fill, erase, code, history",
  '    Undo the latest edit: send {"action":"undo","operationId":"…"} to canvas history.',
  "    Agent identity: --agent <id> [--agent-name <name>] or CHARDESK_AGENT_ID",
  "  chardesk canvas manage create <file.chardesk> [--mode freeform|slide] [--title <title>]",
  "  chardesk canvas read --source <input|-> [options]",
  "  chardesk export <input|-> -o <output|-> [options]",
  "",
  "Options:",
  "  -o, --output <path|->              Export output (required)",
  "      --format <png|chardesk|ansi|text>",
  "      --input <auto|chargraph|chardesk>",
  "      --region <x,y,columns,rows>      Inspect Canvas region (implies --canvas)",
  "      --canvas                        Inspect the spatial Canvas projection",
  "      --no-ruler                      Hide grid coordinates",
  "      --styles                        Include materialized style evidence",
  "      --scale <1..4>                  PNG raster scale (default: 2)",
  "      --padding <0..256>              PNG logical padding (default: 16)",
  "      --strict                        Reject render diagnostics",
  "      --json                          Print a machine-readable result",
  "  -h, --help                          Show this help",
].join("\n");

const parseRawArguments = (args: readonly string[]) => parseArgs({
  args: [...args],
  allowPositionals: true,
  strict: true,
  options: {
    output: { type: "string", short: "o" },
    format: { type: "string" },
    input: { type: "string" },
    scale: { type: "string" },
    padding: { type: "string" },
    region: { type: "string" },
    canvas: { type: "boolean", default: false },
    "no-ruler": { type: "boolean", default: false },
    styles: { type: "boolean", default: false },
    strict: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
    title: { type: "string" },
    mode: { type: "string" },
    source: { type: "string" },
  },
});

const integerOption = (
  value: string | undefined,
  name: "scale" | "padding",
  fallback: number
) => {
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value)) throw new CliUsageError(`--${name} must be an integer.`);
  const parsed = Number(value);
  const minimum = name === "scale" ? 1 : 0;
  const maximum = name === "scale" ? 4 : 256;
  if (parsed < minimum || parsed > maximum) {
    throw new CliUsageError(`--${name} must be from ${minimum} through ${maximum}.`);
  }
  return parsed;
};

const parseInputMode = (value: string | undefined): CharDeskInputModeOption => {
  const inputMode = value ?? "auto";
  if (!("auto,chargraph,chardesk".split(",") as CharDeskInputModeOption[]).includes(
    inputMode as CharDeskInputModeOption
  )) {
    throw new CliUsageError("--input must be auto, chargraph, or chardesk.");
  }
  return inputMode as CharDeskInputModeOption;
};

const parseRegion = (value: string | undefined): CharDeskInspectRegion | undefined => {
  if (value === undefined) return undefined;
  const parts = value.split(",");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/u.test(part))) {
    throw new CliUsageError("--region must be x,y,columns,rows using integers.");
  }
  const [x, y, columns, rows] = parts.map(Number);
  if (
    !Number.isSafeInteger(x) || !Number.isSafeInteger(y)
    || !Number.isSafeInteger(columns) || !Number.isSafeInteger(rows)
    || columns === 0 || rows === 0
  ) {
    throw new CliUsageError("--region columns and rows must be positive safe integers.");
  }
  return { x: x!, y: y!, columns: columns!, rows: rows! };
};

const FORMAT_BY_EXTENSION: Record<string, CharDeskCliOutputFormat> = {
  ".png": "png",
  ".chardesk": "chardesk",
  ".ans": "ansi",
  ".txt": "text",
};

const parseOutputFormat = (
  output: string,
  value: string | undefined
): CharDeskCliOutputFormat => {
  if (value !== undefined) {
    if (!("png,chardesk,ansi,text".split(",") as CharDeskCliOutputFormat[]).includes(
      value as CharDeskCliOutputFormat
    )) {
      throw new CliUsageError("--format must be png, chardesk, ansi, or text.");
    }
    return value as CharDeskCliOutputFormat;
  }
  if (output === "-") {
    throw new CliUsageError("Exporting to stdout requires --format.");
  }
  const format = FORMAT_BY_EXTENSION[extname(output).toLowerCase()];
  if (!format) {
    throw new CliUsageError(
      "The output suffix must be .png, .chardesk, .ans, or .txt, or use --format."
    );
  }
  return format;
};

export const parseCliArguments = (
  args: readonly string[]
): { help: true } | { help: false; command: CliCommand } => {
  const route = fileCommand(args);
  if (!route) {
    if (args[0] === "--help" || args[0] === "-h" ||
        (args[0] === "canvas" && (args.length === 1 || args.includes("--help") || args.includes("-h"))))
      return { help: true };
    throw new CliUsageError("Expected tui, replay, canvas, or export.");
  }
  const { kind } = route;
  let parsed: ReturnType<typeof parseRawArguments>;
  try {
    parsed = parseRawArguments(route.args);
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : "Invalid arguments.");
  }
  if (parsed.values.help) return { help: true };
  const input = kind === "read" ? parsed.values.source : parsed.positionals[0];
  if (!input || parsed.positionals.length !== (kind === "read" ? 0 : 1))
    throw new CliUsageError(kind === "read" ? "Specify one --source <input|->." : `${kind} requires exactly one input.`);
  const usedOptions = Object.entries(parsed.values).flatMap(([name, value]) =>
    name === "help" || value === undefined || value === false ? [] : [name]
  );
  const allow = (...names: string[]) => {
    const unexpected = usedOptions.find((name) => !names.includes(name));
    if (unexpected) throw new CliUsageError(`--${unexpected} does not apply to ${kind}.`);
  };
  if (kind === "create") {
    allow("title", "mode");
    const mode = parsed.values.mode ?? "freeform";
    if (mode !== "freeform" && mode !== "slide") {
      throw new CliUsageError("--mode must be freeform or slide.");
    }
    return {
      help: false,
      command: {
        kind,
        file: input,
        mode,
        ...(parsed.values.title ? { title: parsed.values.title } : {}),
      },
    };
  }
  const common = {
    input,
    inputMode: parseInputMode(parsed.values.input),
    json: parsed.values.json ?? false,
  };
  if (kind === "read") {
    allow("source", "input", "region", "canvas", "no-ruler", "styles", "json");
    return {
      help: false,
      command: {
        kind,
        ...common,
        canvas: (parsed.values.canvas ?? false) || parsed.values.region !== undefined,
        region: parseRegion(parsed.values.region),
        ruler: !(parsed.values["no-ruler"] ?? false),
        styles: parsed.values.styles ?? false,
      },
    };
  }
  allow("input", "output", "format", "scale", "padding", "strict", "json");
  const output = parsed.values.output;
  if (!output) throw new CliUsageError("export requires -o <output|->.");
  const format = parseOutputFormat(output, parsed.values.format);
  if (output === "-" && format === "png") throw new CliUsageError("PNG output requires a file path.");
  if (output === "-" && parsed.values.json) {
    throw new CliUsageError("--json cannot be combined with stdout artifact output.");
  }
  if (format !== "png" && (parsed.values.scale !== undefined || parsed.values.padding !== undefined)) {
    throw new CliUsageError("--scale and --padding apply only to PNG output.");
  }
  return {
    help: false,
    command: {
      kind: "export",
      ...common,
      output,
      format,
      scale: integerOption(parsed.values.scale, "scale", 2),
      padding: integerOption(parsed.values.padding, "padding", 16),
      strict: parsed.values.strict ?? false,
    },
  };
};

const writeAtomically = async (output: string, bytes: Uint8Array) => {
  const temporary = resolve(
    dirname(output),
    `.${basename(output)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, output);
  } catch (error) {
    throw new CharDeskCliCommandError(
      "write-failed",
      `Could not write output: ${output}`,
      { cause: error }
    );
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
};

const warning = (diagnostic: CharDeskCliDiagnostic) => {
  const position = diagnostic.offset === undefined ? "" : ` at ${diagnostic.offset}`;
  return `warning ${diagnostic.code}${position}: ${diagnostic.message}\n`;
};

const errorCode = (error: unknown) => {
  if (
    error instanceof CharDeskCliCommandError
    || error instanceof CharDeskCliRenderError
    || error instanceof CharDeskCliRasterProcessError
  ) {
    return error.code;
  }
  return "render-failed";
};

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "CharDesk command failed.";

const runRender = async (
  command: RenderCommand,
  input: ResolvedCharDeskInput,
  streams: CliStreams,
  cwd: string
) => {
  const inputMode = input.inputMode;
  const rendered = command.format === "png"
    ? await renderSourceInRasterProcess({
        source: input.source,
        inputMode,
        scale: command.scale,
        padding: command.padding,
      })
    : await renderSource({
        source: input.source,
        inputMode,
        format: command.format,
        scale: command.scale,
        padding: command.padding,
      });
  if (command.strict && rendered.diagnostics.length > 0) {
    const rejected = {
      status: "rejected",
      format: rendered.format,
      diagnostics: rendered.diagnostics,
    };
    if (command.json) streams.stdout.write(`${JSON.stringify(rejected)}\n`);
    else rendered.diagnostics.forEach((item) => streams.stderr.write(warning(item)));
    return 1;
  }

  const output = command.output === "-" ? "-" : resolve(cwd, command.output);
  const artifactBytes = command.format === "chardesk"
    ? new TextEncoder().encode(serializeCharDeskDocumentEnvelope({
        mode: "freeform",
        body: decodeUtf8(rendered.bytes),
      }))
    : rendered.bytes;
  if (output === "-") streams.stdout.write(artifactBytes);
  else await writeAtomically(output, artifactBytes);
  const result = {
    status: "rendered",
    output,
    format: rendered.format,
    inputMode: rendered.inputMode,
    renderer: rendered.renderer,
    pipeline: rendered.pipeline,
    columns: rendered.columns,
    rows: rendered.rows,
    ...(rendered.width === undefined ? {} : { width: rendered.width }),
    ...(rendered.height === undefined ? {} : { height: rendered.height }),
    diagnostics: rendered.diagnostics,
  };
  if (output !== "-") {
    if ("json" in command && command.json) streams.stdout.write(`${JSON.stringify(result)}\n`);
    else streams.stdout.write(`${output}\n`);
  }
  if (!command.json) {
    rendered.diagnostics.forEach((item) => streams.stderr.write(warning(item)));
  }
  return 0;
};

const omittedSummary = (
  omitted: ReturnType<typeof projectCharDeskInspect>["omitted"],
) => {
  const parts = (Object.entries(omitted) as Array<[
    keyof typeof omitted,
    number,
  ]>).flatMap(([side, amount]) => amount === 0 ? [] : [`${side} ${amount}`]);
  return parts.length === 0 ? "none" : parts.join(" · ");
};

const runInspect = async (
  command: InspectCommand,
  input: ResolvedCharDeskInput,
  streams: CliStreams,
) => {
  const compiled = await compileInspectSource({
    source: input.source,
    inputMode: input.inputMode,
    canvas: command.canvas,
  });
  if (
    command.region
    && (command.region.x >= compiled.columns || command.region.y >= compiled.rows)
  ) {
    throw new CharDeskCliCommandError(
      "region-out-of-bounds",
      `Region origin must be inside the ${compiled.columns}×${compiled.rows} grid.`,
    );
  }
  const projection = projectCharDeskInspect(compiled.document, {
    region: command.region,
    ruler: command.ruler,
    styles: command.styles,
  });
  const status = compiled.diagnostics.length === 0 ? "valid" : "invalid";
  const endX = projection.view.x + projection.view.columns - 1;
  const endY = projection.view.y + projection.view.rows - 1;
  const result = {
    status,
    projection: compiled.projection,
    inputMode: compiled.inputMode,
    renderer: compiled.renderer,
    pipeline: compiled.pipeline,
    columns: compiled.columns,
    rows: compiled.rows,
    view: projection.view,
    omitted: projection.omitted,
    text: projection.text,
    ...(projection.styleText ? { styles: projection.styleText } : {}),
    diagnostics: compiled.diagnostics,
  };
  if (command.json) {
    streams.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    const output = [
    `${command.kind}: ${status}`,
    `projection: ${compiled.projection}`,
    `renderer: ${compiled.renderer}`,
    `pipeline: ${compiled.pipeline.join(" → ")}`,
    `grid: ${compiled.columns} cols × ${compiled.rows} rows`,
    `view: x=${projection.view.x}..${endX}, y=${projection.view.y}..${endY} · ${projection.view.columns}×${projection.view.rows} cells`,
    `omitted: ${omittedSummary(projection.omitted)}`,
    "",
    projection.text,
    ];
    if (projection.styleText) output.push("", projection.styleText);
    streams.stdout.write(`${output.join("\n")}\n`);
  }
  compiled.diagnostics.forEach((item) => streams.stderr.write(warning(item)));
  return status === "valid" ? 0 : 1;
};

export const runCli = async (
  args: readonly string[],
  streams: CliStreams,
  cwd = process.cwd(),
): Promise<number> => {
  let parsed: ReturnType<typeof parseCliArguments>;
  try {
    parsed = parseCliArguments(args);
  } catch (error) {
    streams.stderr.write(`${errorMessage(error)}\n\n${CLI_USAGE}\n`);
    return 2;
  }
  if (parsed.help) {
    streams.stdout.write(`${CLI_USAGE}\n`);
    return 0;
  }

  const command = parsed.command;
  try {
    if (command.kind === "create") {
      const root = await createCanvasFile({
        cwd,
        file: command.file,
        title: command.title,
        mode: command.mode,
      });
      streams.stdout.write(`${root}\n`);
      return 0;
    }
    const input = await resolveCharDeskInput({
      request: command,
      cwd,
      stdin: streams.stdin,
    });
    if (command.kind === "read") return await runInspect(command, input, streams);
    return await runRender(command, input, streams, cwd);
  } catch (error) {
    const result = {
      status: "error",
      code: errorCode(error),
      message: errorMessage(error),
    };
    if ("json" in command && command.json) streams.stdout.write(`${JSON.stringify(result)}\n`);
    else streams.stderr.write(`${result.code}: ${result.message}\n`);
    return 1;
  }
};
