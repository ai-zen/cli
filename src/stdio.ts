import { AgentNS } from "@ai-zen/agents-core";
import type { LogSink } from "@ai-zen/agents-logger";
import { connectHost, readConnectPlan } from "./connection.js";
import type { ConnectHostOptions, ConnectedHost } from "./connection.js";
import type { CliEnv } from "./env.js";
import { failureText } from "./failure.js";
import { RemoteChatSession } from "./session.js";
import type { ChatSessionNotifier, HostConnection } from "./session/types.js";
import { toCoreMessages } from "./server-client/index.js";
import { enterWorkspace, workspaceHost, type WorkspaceHost } from "./workspace.js";

export interface StdioRunOptions {
  instruction: string;
  save: boolean;
  env: CliEnv;
  logger: LogSink;
}

export interface StdioRunDeps {
  connection?: HostConnection;
  readInput?: () => Promise<string>;
  writeOut?: (text: string) => void;
  writeErr?: (line: string) => void;
  connect?: (options: ConnectHostOptions) => Promise<ConnectedHost>;
  host?: WorkspaceHost;
}

function logStderr(line: string): void {
  process.stderr.write(line.endsWith("\n") ? line : line + "\n");
}

function writeStdout(text: string): void {
  process.stdout.write(text);
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf-8").replace(/\r\n/g, "\n");
}

export function mergePrompt(instruction: string, stdin: string): string {
  const inst = instruction.trim();
  const body = stdin.replace(/\r?\n$/, "");
  if (inst && body.trim()) return `${inst}\n\n${body}`;
  if (inst) return inst;
  return body;
}

export function extractText(content: AgentNS.MessageContent | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;

  const parts: string[] = [];
  for (const section of content) {
    if (section.type === "text") parts.push(section.text);
    else if (section.type === "image_url") parts.push(`[Image: ${section.image_url.url}]`);
    else if (section.type === "file")
      parts.push(`[File: ${section.file_id ?? section.filename ?? "inline file"}]`);
  }
  return parts.join("\n");
}

function isUsableAnswer(message: AgentNS.Message | undefined): message is AgentNS.Message {
  return message !== undefined && message.status !== AgentNS.MessageStatus.Error;
}

function lastAnswer(messages: readonly AgentNS.Message[]): AgentNS.Message | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === AgentNS.Role.Assistant) return message;
  }
  return undefined;
}

async function waitForAnswer(
  connection: HostConnection,
  sessionId: string,
  waitMs = 500,
): Promise<readonly AgentNS.Message[]> {
  for (;;) {
    const snapshot = await connection.resync(sessionId);
    const status = snapshot.snapshot().status;
    const answer = lastAnswer(snapshot.messages);
    const writing =
      answer !== undefined &&
      (answer.status === AgentNS.MessageStatus.Pending ||
        answer.status === AgentNS.MessageStatus.Writing);
    if (status === "idle" && answer !== undefined && !writing) return snapshot.messages;
    await new Promise<void>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        off();
        resolve();
      }, waitMs);
      const off = connection.subscribe((event) => {
        if (done) return;
        if (!("sessionId" in event) || event.sessionId !== sessionId) return;
        done = true;
        clearTimeout(timer);
        off();
        resolve();
      });
    });
  }
}

export async function runStdio(options: StdioRunOptions, deps: StdioRunDeps = {}): Promise<number> {
  const { instruction, save } = options;
  const writeErr = deps.writeErr ?? logStderr;
  const writeOut = deps.writeOut ?? writeStdout;

  const settings = deps.connection ? null : await readConnectPlan(options.env);
  if (!deps.connection && !settings) {
    writeErr(
      "ai: no host configured yet — run `ai` once to pick one, or pass --server <url>" +
        " (AI_ZEN_SERVER_URL works too)",
    );
    return 2;
  }

  const originalLog = console.log;
  console.log = (...args: unknown[]) => writeErr(args.map((a) => String(a)).join(" "));

  let client: HostConnection | null = deps.connection ?? null;
  let session: RemoteChatSession | null = null;
  try {
    const prompt = mergePrompt(instruction, await (deps.readInput ?? readStdin)());
    if (!prompt.trim()) {
      writeErr("ai: no input (pass an argument or pipe text in)");
      return 2;
    }

    if (!client) {
      const connect = deps.connect ?? connectHost;
      client = (await connect({ env: options.env, settings: settings! })).client;
    }

    const host = deps.host ?? (settings ? workspaceHost(settings) : null);
    if (host === null) {
      writeErr("ai: the injected connection did not say which host it is (pass `host`)");
      return 2;
    }

    const agentId = await defaultAgentId(client);

    if (!save) {
      const cwd = host.local ? process.cwd() : await remoteCwd(client, host, options.logger);
      if (cwd === null) {
        writeErr(
          "ai: no workspace on that host yet — run `ai` once and pick one with /ws" +
            " (or create one with /ws new <absolute path on the host>)",
        );
        return 2;
      }

      const { messages } = await client.api.runtime.agent.runOnce.mutate({
        cwd,
        agentId,
        content: prompt,
      });
      const answer = lastAnswer(toCoreMessages(messages));
      if (!isUsableAnswer(answer)) {
        writeErr("ai: the model returned an error");
        return 1;
      }
      const text = extractText(answer.content);
      if (text) writeOut(text.endsWith("\n") ? text : text + "\n");
      return 0;
    }

    const entered = await enterWorkspace({
      connection: { api: client.api },
      host,
      cwd: process.cwd(),
      logger: options.logger,
    });
    if (entered === null) {
      writeErr(
        "ai: no workspace on that host yet — run `ai` once and pick one with /ws" +
          " (or create one with /ws new <absolute path on the host>)",
      );
      return 2;
    }

    const { session: created } = await client.api.session.create.mutate({
      workspaceId: entered.id,
      agentId,
    });
    const sessionId = created.id;

    await client.api.runtime.agent.wake.mutate({ sessionId });
    await client.api.runtime.agent.send.mutate({
      workspaceId: entered.id,
      agentId,
      sessionId,
      content: prompt,
      messageId: `cli-${Date.now().toString(36)}`,
    });

    const notifier: ChatSessionNotifier = {
      onChange: () => {},
      onNotice: (text) => writeErr(text),
    };
    session = await RemoteChatSession.open(
      client,
      { sessionId, remember: false },
      notifier,
      options.logger,
    );
    const messages = await waitForAnswer(client, sessionId);

    const answer = lastAnswer(messages);
    if (!isUsableAnswer(answer)) {
      writeErr("ai: the model returned an error");
      return 1;
    }

    writeErr(`Saved session: ${sessionId}`);

    const text = extractText(answer.content);
    if (text) writeOut(text.endsWith("\n") ? text : text + "\n");
    return 0;
  } catch (error) {
    writeErr(`ai: ${failureText(error)}`);
    return 1;
  } finally {
    session?.dispose();
    if (!deps.connection && client) await client.close();
    console.log = originalLog;
  }
}

async function defaultAgentId(connection: HostConnection): Promise<string> {
  const { config } = await connection.api.config.get.query();
  const agentId = config.defaultAgent;
  if (!agentId) {
    throw new Error("宿主配置中没有默认助手（`config.defaultAgent`）：先配置一个助手再运行");
  }
  return agentId;
}

async function remoteCwd(
  connection: HostConnection,
  host: WorkspaceHost,
  logger: LogSink,
): Promise<string | null> {
  const entered = await enterWorkspace({
    connection: { api: connection.api },
    host,
    cwd: process.cwd(),
    logger,
  });
  return entered?.folder.cwd ?? null;
}
