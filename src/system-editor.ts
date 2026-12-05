import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function systemEditorCommand(): string {
  return (
    process.env.EDITOR || process.env.VISUAL || (process.platform === "win32" ? "notepad" : "vi")
  );
}

export function openInSystemEditor(editor: string, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(editor, [file], { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", () => resolve());
  });
}

export interface OpenCommand {
  command: string;
  args: readonly string[];
}

export function systemOpenCommand(platform: string = process.platform): OpenCommand {
  if (platform === "darwin") return { command: "open", args: [] };
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", ""] };
  return { command: "xdg-open", args: [] };
}

export type OpenFileResult =
  | { kind: "opened" }
  | { kind: "no-command"; command: string }
  | { kind: "failed"; command: string; code: number | null; reason: string };

export function openFileWithSystemApp(
  file: string,
  open: OpenCommand = systemOpenCommand(),
): Promise<OpenFileResult> {
  const { command, args } = open;
  return new Promise((resolve) => {
    const child = spawn(command, [...args, file], { stdio: "ignore" });
    child.once("error", (error: NodeJS.ErrnoException) => {
      resolve(
        error.code === "ENOENT"
          ? { kind: "no-command", command }
          : { kind: "failed", command, code: null, reason: error.message },
      );
    });
    child.once("close", (code) => {
      if (code === 0) resolve({ kind: "opened" });
      else resolve({ kind: "failed", command, code, reason: `exit ${code}` });
    });
  });
}

function extensionOf(mime: string): string {
  const slash = mime.indexOf("/");
  const ext = slash < 0 ? "" : mime.slice(slash + 1);
  return /^[a-z0-9]+$/i.test(ext) ? ext.toLowerCase() : "bin";
}

export async function writeTempImageFile(base64: string, mime: string): Promise<string> {
  const file = join(tmpdir(), `aizen-image-${randomBytes(6).toString("hex")}.${extensionOf(mime)}`);
  await writeFile(file, Buffer.from(base64, "base64"));
  return file;
}
