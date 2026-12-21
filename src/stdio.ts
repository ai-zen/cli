import { createRequire } from "node:module";

import { AgentNS } from "@ai-zen/agents-core";

import { resolveConnectPlan } from "./connect-plan.js";
import type { CliEnv } from "./env.js";
import { openHost } from "./server-client/index.js";
import type { HostHandles } from "./server-client/index.js";
import { ChatSession } from "./session.js";
import { preferencesOf } from "./settings.js";
import { wireOf } from "./wire.js";

const NO_INPUT =
  'ai: 没有输入：请将指令写在 -p 后面（ai -p "看看这段日志"），或通过管道传入（cat 文件 | ai -p "看看这段日志"）';

const NO_ANSWER = "ai: 宿主没有返回任何助手消息，本轮没有正文可输出";

const ABORTED_ANSWER = "ai: 该回答已被中止，没有正文可输出";

const NO_AGENT =
  "ai: 宿主配置中没有默认助手（config.defaultAgent）：请先配置默认助手，此模式将从它获取模型与权限";

const CANCELLED = "ai: 已取消本次运行";

function writeStdout(text: string): void {
  process.stdout.write(text);
}

function writeStderr(line: string): void {
  process.stderr.write(line.endsWith("\n") ? line : line + "\n");
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf-8").replace(/\r\n/g, "\n");
}

function mergePrompt(instruction: string, stdin: string): string {
  const inst = instruction.trim();
  const body = stdin.replace(/\r?\n$/, "");
  if (inst && body.trim()) return `${inst}\n\n${body}`;
  if (inst) return inst;
  return body;
}

function extractText(content: AgentNS.MessageContent | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) {
    if (section.type === "text") parts.push(section.text);
  }
  return parts.join("\n");
}

function lastAnswer(messages: readonly AgentNS.Message[]): AgentNS.Message | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === AgentNS.Role.Assistant) return message;
  }
  return undefined;
}

type StopReason = "sigint" | "brokenPipe";

const STOP_CODE: Record<StopReason, number> = { sigint: 130, brokenPipe: 0 };

interface StdioIo {
  readStdin(): Promise<string>;
  writeOut(text: string): void;
  writeErr(line: string): void;
}

export interface StdioDeps extends Partial<StdioIo> {
  readonly dataRoot?: string;
  readonly cwd?: string;
  readonly save?: boolean;
  readonly env?: CliEnv;
}

export async function runStdio(instruction: string, deps: StdioDeps = {}): Promise<number> {
  const io: StdioIo = {
    readStdin: deps.readStdin ?? readStdin,
    writeOut: deps.writeOut ?? writeStdout,
    writeErr: deps.writeErr ?? writeStderr,
  };

  const prompt = mergePrompt(instruction, await io.readStdin());
  if (!prompt.trim()) {
    io.writeErr(NO_INPUT);
    return 2;
  }

  let stopped: StopReason | undefined;
  let host: HostHandles | undefined;
  // 等回答要 race 在取消上：连接被 stop 关掉后回话永远不来，不 race 的话 Ctrl-C 会挂着一个空转进程
  let callStopped: () => void = () => {};
  const stoppedAt = new Promise<void>((resolve) => {
    callStopped = resolve;
  });
  const stop = (reason: StopReason): void => {
    if (stopped !== undefined) return;
    stopped = reason;
    callStopped();
    void host?.close().catch(() => {});
  };
  const onSigint = (): void => stop("sigint");
  const onStdoutError = (error: NodeJS.ErrnoException): void => {
    if (error.code === "EPIPE") stop("brokenPipe");
  };

  process.once("SIGINT", onSigint);
  // 不挂 on("error") 的话 stdout 的 EPIPE 会让整个进程带栈退出
  process.stdout.on("error", onStdoutError);

  const stopCode = (): number | undefined => {
    if (stopped === undefined) return undefined;
    if (stopped === "sigint") io.writeErr(CANCELLED);
    return STOP_CODE[stopped];
  };

  try {
    const plan =
      deps.env === undefined
        ? ({ mode: "local" } as const)
        : await resolveConnectPlan(deps.env, io.writeErr);
    const entry = hostEntry();
    host = await openHost({
      ...(deps.dataRoot === undefined ? {} : { dataRoot: deps.dataRoot }),
      ...(entry === undefined ? {} : { entry }),
      ...(plan.mode === "remote"
        ? { url: plan.url, ...(plan.token === undefined ? {} : { token: plan.token }) }
        : {}),
    });
    const early = stopCode();
    if (early !== undefined) return early;

    const agentId = await defaultAgentId(host);
    const afterAgent = stopCode();
    if (afterAgent !== undefined) return afterAgent;

    const cwd = deps.cwd ?? process.cwd();
    if (deps.save === true) {
      return await runSaved({ host, prompt, agentId, cwd, io, stopCode, stoppedAt });
    }

    const { messages } = await host.client.runtime.agent.runOnce.mutate({
      cwd,
      agentId,
      content: prompt,
    });
    const afterRun = stopCode();
    if (afterRun !== undefined) return afterRun;

    return writeAnswer(wireOf(messages), io);
  } catch (error) {
    const code = stopCode();
    if (code !== undefined) return code;
    io.writeErr(sentenceOf(error));
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
    process.stdout.off("error", onStdoutError);
    await host?.close().catch(() => {});
  }
}

async function runSaved(input: {
  host: HostHandles;
  prompt: string;
  agentId: string;
  cwd: string;
  io: StdioIo;
  stopCode(): number | undefined;
  stoppedAt: Promise<void>;
}): Promise<number> {
  const { host, prompt, agentId, cwd, io, stopCode, stoppedAt } = input;

  const { workspace } = await host.client.workspace.ensure.mutate({ cwd });
  const { session: row } = await host.client.session.create.mutate({
    workspaceId: workspace.id,
    agentId,
  });
  io.writeErr(`Saved session: ${row.id}`);
  await host.client.session.wake.mutate({ sessionId: row.id });

  const chat = await ChatSession.open(host, row.id, () => {});
  try {
    await chat.send(prompt);
    const landed = await Promise.race([
      chat.waitForReply().then(() => true),
      stoppedAt.then(() => false),
    ]);
    if (!landed) return stopCode() ?? 1;

    const verdict = verdictOf(chat.messages);
    if (verdict.kind === "failed") {
      io.writeErr(verdict.line);
      return 1;
    }
    writeReplyText(verdict.text, io);
    return 0;
  } finally {
    chat.dispose();
  }
}

type AnswerVerdict =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "failed"; readonly line: string };

function verdictOf(messages: readonly AgentNS.Message[]): AnswerVerdict {
  const answer = lastAnswer(messages);
  if (answer === undefined) return { kind: "failed", line: NO_ANSWER };

  if (answer.status === AgentNS.MessageStatus.Error) {
    const said = answer.error?.message;
    return {
      kind: "failed",
      line: said !== undefined && said.length > 0 ? said : NO_ANSWER,
    };
  }
  if (answer.status === AgentNS.MessageStatus.Aborted) {
    return { kind: "failed", line: ABORTED_ANSWER };
  }

  return { kind: "ok", text: extractText(answer.content) };
}

function writeReplyText(text: string, io: StdioIo): void {
  if (text) io.writeOut(text.endsWith("\n") ? text : text + "\n");
}

function writeAnswer(messages: readonly AgentNS.Message[], io: StdioIo): number {
  const verdict = verdictOf(messages);
  if (verdict.kind === "failed") {
    io.writeErr(verdict.line);
    return 1;
  }
  writeReplyText(verdict.text, io);
  return 0;
}

function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : `ai: 本次运行失败：${String(error)}`;
}

async function defaultAgentId(host: HostHandles): Promise<string> {
  const agentId = preferencesOf((await host.client.settings.get.query()).settings).defaultAgent;
  if (agentId === null) throw new Error(NO_AGENT);
  return agentId;
}

export function hostEntry(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve("@ai-zen/agents-host");
  } catch {
    return undefined;
  }
}
