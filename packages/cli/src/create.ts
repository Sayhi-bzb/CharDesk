import { writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { serializeCharDeskDocumentEnvelope } from "@chardesk/document";
import { CharDeskCliCommandError } from "./input.js";

export const createCanvasFile = async ({ cwd, file, title, mode = "freeform" }: {
  cwd: string;
  file: string;
  title?: string;
  mode?: "freeform" | "slide";
}) => {
  const path = resolve(cwd, file);
  if (!path.endsWith(".chardesk")) throw new CharDeskCliCommandError("invalid-output", "canvas manage create requires a .chardesk file.");
  const name = title?.trim() || basename(path, ".chardesk");
  const content = serializeCharDeskDocumentEnvelope({ mode, title: name,
    body: mode === "slide" ? "## Opening\n\n```text\n\n```\n" : "" });
  try {
    await writeFile(path, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new CharDeskCliCommandError("create-conflict", `Refusing to replace existing path: ${path}`);
    throw error;
  }
  return path;
};
