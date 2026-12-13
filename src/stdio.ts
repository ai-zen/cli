/**
 * stdio 那一档：一句话进去，一段正文出来 —— 给管道用的那一路。
 *
 * 这一档与 TUI 那一档是同一个命令行的两种面孔：`ai -p "…"` 走这里，敲 `ai` 走交互界面。这里的
 * 契约只有三条，三条都是为了「能被别的程序接上」：
 *
 * 1. **stdout 只有正文**。没有前缀、没有颜色、没有进度 —— 后面接的是 `grep`、`jq`、另一条管道。
 *    进度与失败一律进 stderr；写错地方的那一个字符，对面就得写一条过滤规则。
 * 2. **一次请求、一次回答**。走 `runtime.agent.runOnce`（宿主那一侧的实现是
 *    `packages/sdk/src/session/oneShot.ts`：不建会话行、不落历史，跑完就散）。所以这里没有
 *    「接着上一句说」这种事 —— 要那个就进 TUI。
 * 3. **退出码说成败**。0 是拿到了正文，非 0 是没拿到（并且 stderr 上有一句说得清的话）。
 *
 * ## 输入从哪来
 *
 * 一句话可以来自 `-p`，也可以来自 stdin（`cat 文件 | ai -p "看看这个"`）。两样都有时按
 * {@link mergePrompt} 拼一句再发：指令在前、正文在后，中间空一行。为什么留那一行空行：模型那一侧
 * 看到的是「一句指令」还是「指令 + 一大段素材」，全靠这个分隔 —— 挤在一起时它会把素材的第一行
 * 当成指令的续句。
 *
 * ## 取消：断连接，不发明一条取消过程
 *
 * 按 Ctrl-C，或者下游先走了（`| head -1` 收下第一行就关管道，下一次写 stdout 是 EPIPE），这一趟
 * 要停。停法是**关掉这条连接**：宿主那一侧的 `HandlerContext.signal` 就是过线那一层交进去的
 * 「客户端断开或取消」（`agents/packages/sdk/src/api/Procedures.ts`），连接一断它就中止，内核于是
 * 中止在途、关门、终结（`oneShot.ts` 的 `runOnce` 把 `signal` 原样交给 `Agent.runOnce`）。旧版
 * 这一档也是这么停的（`reference/cli@1b45505` 的 `src/index.ts` 只在 EPIPE 上 `process.exit(0)`,
 * 真正让这一次停下来的是那条连接）。这一侧**不另加一条「取消」过程**：那样的过程要么由客户端
 * 事后叫，要么得让宿主长出一张按 id 找活物的表，而这条路的活物本来就不该有名字。
 *
 * 断连接还有一半好处：`close()` 会把在飞的那一次调用当场中止（`hostClient.ts` 的 `inflight`），
 * 所以这里等的那一个 `await` 不会一直挂着等一个不会来的答复。
 */
import { createRequire } from "node:module";

import { AgentNS } from "@ai-zen/agents-core";

import { openHost } from "./server-client/index.js";
import type { HostHandles } from "./server-client/index.js";

/** 没有输入时那一句：说清两种给法，不猜用户想干什么 */
const NO_INPUT =
  'ai: 没有输入：把指令写在 -p 后面（ai -p "看看这个"），或者用管道递进来（cat 文件 | ai -p "看看这个"）';

/** 宿主没有答复那一条 assistant 消息时的兜底句。正常走不到：内核一定会落下一条 assistant 消息 */
const NO_ANSWER = "ai: 宿主没有交回任何一条助手消息，这一次没有正文可写";

/** 回答被中止（不是我们取消的那一种）时那一句 */
const ABORTED_ANSWER = "ai: 这一次回答被中止了，没有正文可写";

/** 没有默认助手：`runOnce` 的 `agentId` 必填，而这一档不让人在命令行上指名 */
const NO_AGENT =
  "ai: 宿主配置里没有默认助手（config.defaultAgent）：先配一条默认助手，这一档再从它身上取模型与权限";

/** 按了 Ctrl-C 之后那一句：给终端上的人一个交代 */
const CANCELLED = "ai: 已取消这一次";

/** stdout 上一行。不加前缀、不加颜色 —— 这就是「stdout 只有正文」那一条 */
export function writeStdout(text: string): void {
  process.stdout.write(text);
}

/** stderr 上一句：补一个换行，调用处不必自己管 */
export function writeStderr(line: string): void {
  process.stderr.write(line.endsWith("\n") ? line : line + "\n");
}

/**
 * 把 stdin 读完。管道里是空的（或者 stdin 就是一个终端）时交回空串。
 *
 * `isTTY` 那一格是「没人在管道里喂东西」的判据：终端上的 `ai -p "…"` 不该去等一行永远不会来的
 * 输入。CRLF 折成 LF：Windows 的管道（`type 文件 | ai …`）带 `\r`，原样发出去模型看到的是文件
 * 里每一行末尾都有一个多余字符。
 */
export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf-8").replace(/\r\n/g, "\n");
}

/**
 * 指令与管道正文拼成一句。
 *
 * 三档：都有 → 指令、一个空行、正文；只有指令 → 指令；只有正文 → 正文（去掉末尾那一个换行：
 * `cat` 总会补一个，留着它会让发出去的那一句以一个空行收尾）。
 *
 * 正文只去掉**末尾那一个**换行，中间一个字节都不动：喂进来的常常是一份补丁、一段日志，改掉空白
 * 就是改掉素材。旧版同一处就是这三档（`reference/cli@1b45505` 的 `src/stdio.ts:45-51`）。
 */
export function mergePrompt(instruction: string, stdin: string): string {
  const inst = instruction.trim();
  const body = stdin.replace(/\r?\n$/, "");
  if (inst && body.trim()) return `${inst}\n\n${body}`;
  if (inst) return inst;
  return body;
}

/**
 * 一条消息的正文：字符串原样，段数组只取文字段。
 *
 * 别的段（本机素材图、Files API 引用）在 stdout 上写不出来 —— 那里只放正文。写成
 * `[Image: …]` 那样的占位会污染管道：后面的 `grep` 分不出哪一句是模型说的话、哪一句是我们贴的
 * 标签。要图就进 TUI。
 */
export function extractText(content: AgentNS.MessageContent | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) {
    if (section.type === "text") parts.push(section.text);
  }
  return parts.join("\n");
}

/**
 * 从后往前找最后一条助手消息：这一次跑出来的那几条里，回答是它。
 *
 * 为什么是「最后一条」而不是 `messages.at(-1)`：一次跑完的消息尾巴常常是 tool 消息（最后一轮
 * 工具调用之后没有再要一次回答），把它当回答就写出去一段工具结果。
 */
export function lastAnswer(messages: readonly AgentNS.Message[]): AgentNS.Message | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === AgentNS.Role.Assistant) return message;
  }
  return undefined;
}

/** 这一次停下来的两种来路：终端上按了 Ctrl-C，或者下游把管道关了 */
export type StopReason = "sigint" | "brokenPipe";

/**
 * 两种停下各自的退出码。
 *
 * `sigint` 用 130（`128 + SIGINT`，shell 与大多数工具都这么报）；`brokenPipe` 是 0 —— 下游收下它
 * 想要的那几行就走了（`ai -p … | head -1`），那一次运行是**成功**的，只是没人再看后面。旧版同一处
 * 也是 0（`reference/cli@1b45505` 的 `src/index.ts:5-7`）。
 */
const STOP_CODE: Record<StopReason, number> = { sigint: 130, brokenPipe: 0 };

/** 这一档要跟外面换的那几样东西。用例把它们换成自己的，于是不必去抢真终端的 stdin */
export interface StdioIo {
  readStdin(): Promise<string>;
  writeOut(text: string): void;
  writeErr(line: string): void;
}

export interface StdioDeps extends Partial<StdioIo> {
  /**
   * 数据根。不给就交给 `openHost` 自己解析（`AI_ZEN_DIR`，再没有就是 `~/.ai-zen`）。
   *
   * 给这一格的是用例与「换一份数据根看看」那类命令：没有它，一册用例得靠改进程的环境变量来指数据
   * 根，而那会串到同一进程里别的用例上。
   */
  readonly dataRoot?: string;
  /**
   * 这一次在哪个目录上装配（`runOnce` 的 `cwd`）。不给就是 `process.cwd()`。
   *
   * 为什么这一格要能换：`cwd` 决定这一趟看得到哪些工具与哪一份项目配置（装配按目录一份）。用例要
   * 把它指到临时目录里，不然它们读的是本仓。
   */
  readonly cwd?: string;
}

/**
 * 跑这一档：一句话进去，正文出来。交回退出码（调用处拿它当 `process.exitCode`）。
 *
 * 三步：拼出那一句 → 连宿主（不在就拉起一台）→ 发一次 `runtime.agent.runOnce` 并把回答写出去。
 * 中间任何一步失败都不抛给调用处：这一档就是「退出码 + stderr 上一句话」这两个出口，抛出去只会
 * 让上层再包一次，句子就变成两句不一样的话。
 */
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

  /** 这一趟停下来了没有，以及是怎么停的。`host` 在它后面才连上，所以先留着那一格 */
  let stopped: StopReason | undefined;
  let host: HostHandles | undefined;
  const stop = (reason: StopReason): void => {
    if (stopped !== undefined) return;
    stopped = reason;
    // 停掉这一次的唯一动作：断开这条连接（原因见文件头）。还没连上时什么都不做 ——
    // 连上之后 `stopCode()` 那一处会让这一趟直接收场，不会把请求发出去
    void host?.close().catch(() => {});
  };
  const onSigint = (): void => stop("sigint");
  const onStdoutError = (error: NodeJS.ErrnoException): void => {
    // stdout 上只有一种错要接：读者先走了。别的错（比如磁盘满）由 Node 照常报
    if (error.code === "EPIPE") stop("brokenPipe");
  };

  process.once("SIGINT", onSigint);
  // `on("error")` 挂着就等于接管了 stdout 上的错误：不挂的话 EPIPE 会让整个进程以一个栈收场。
  // 这里这一个只在这一次运行期间挂着（它要做的是「停掉这一次」）；「别崩」那一半在入口上
  // （`index.ts` 里那个进程级的监听），两个各管一件事
  process.stdout.on("error", onStdoutError);

  /** 停过就交回那个码，否则 `undefined`。每个 await 之后都问一次 */
  const stopCode = (): number | undefined => {
    if (stopped === undefined) return undefined;
    // 断开连接会让在飞的那一次以「连接没了」失败，那不是模型的错，不该报成失败 —— 所以这里先走
    // 这一格，把原因说成「停了」而不是把连接的错误原文写到 stderr 上
    if (stopped === "sigint") io.writeErr(CANCELLED);
    return STOP_CODE[stopped];
  };

  try {
    host = await withHostEntry(() =>
      openHost(deps.dataRoot === undefined ? {} : { dataRoot: deps.dataRoot }),
    );
    const early = stopCode();
    if (early !== undefined) return early;

    const agentId = await defaultAgentId(host);
    const afterAgent = stopCode();
    if (afterAgent !== undefined) return afterAgent;

    const { messages } = await host.api["runtime.agent.runOnce"].mutate({
      cwd: deps.cwd ?? process.cwd(),
      agentId,
      content: prompt,
    });
    const afterRun = stopCode();
    if (afterRun !== undefined) return afterRun;

    return writeAnswer(messages, io);
  } catch (error) {
    const code = stopCode();
    if (code !== undefined) return code;
    io.writeErr(sentenceOf(error));
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
    process.stdout.off("error", onStdoutError);
    // 拉起的那台宿主不跟着走（它服务这一整台机器），走的只是这条连接
    await host?.close().catch(() => {});
  }
}

/**
 * 把这一次跑出来的消息写到两个出口上：正文进 stdout，失败进 stderr。
 *
 * 失败的那一条在 assistant 消息的 `error` 上（内核把模型的失败挂在消息上，`runOnce` 照常交回消息
 * 而不是抛，见 `packages/core/src/Agent.ts` 的 `runTurn`），所以这里读 `error.message` 就是宿主给的
 * 那句成品句 —— 原样写出去，不另拼一句「ai: xxx 失败」。
 *
 * 注意它在线上是被 JSON 过的（`{ code, message }`），不是 `AgentError` 实例：形状够用，别拿它
 * `instanceof` 判。
 */
function writeAnswer(messages: readonly AgentNS.Message[], io: StdioIo): number {
  const answer = lastAnswer(messages);
  if (answer === undefined) {
    io.writeErr(NO_ANSWER);
    return 1;
  }

  if (answer.status === AgentNS.MessageStatus.Error) {
    const said = answer.error?.message;
    io.writeErr(said !== undefined && said.length > 0 ? said : NO_ANSWER);
    return 1;
  }
  if (answer.status === AgentNS.MessageStatus.Aborted) {
    io.writeErr(ABORTED_ANSWER);
    return 1;
  }

  const text = extractText(answer.content);
  // 正文末尾补一个换行（终端上不收尾那一行会被提示符吃掉），除此之外一个字节都不加：
  // 用例逐字比 stdout，多一个空格都算改了判据
  if (text) io.writeOut(text.endsWith("\n") ? text : text + "\n");
  return 0;
}

/** 失败那一句：`Error` 取原话，别的来路（抛了个字符串）也说得出来 */
function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : `ai: 这一次失败了：${String(error)}`;
}

/**
 * 这一次跑的助手：`runOnce` 的 `agentId` 必填，而这一档不让人在命令行上指名，所以取配置里那条
 * 默认助手（`config.defaultAgent`）。空着就直接说清楚 —— 猜一条「最像默认」的定义，跑出来的模型与
 * 权限就是别人的。
 *
 * 那一格在线上是 `Record<string, unknown>`（过程表把整份配置借给文档那一处声明，不在这里抄第二
 * 份），所以这里按运行期判一次「是不是非空字符串」：抄一份形状在这里的代价，是宿主加一格就要改两
 * 处，漏改那处不报错。
 */
async function defaultAgentId(host: HostHandles): Promise<string> {
  const { config } = await host.api["config.get"].query();
  const agentId = config["defaultAgent"];
  if (typeof agentId !== "string" || agentId.length === 0) throw new Error(NO_AGENT);
  return agentId;
}

/**
 * 让 `ensureHost` 拉起**宿主**，而不是把我们自己再跑一遍。
 *
 * SDK 决定「重新跑哪一份可执行文件」时读的是 `process.argv[1]`（`agents` 仓
 * `packages/sdk/src/server-client/ensureHost.ts` 的 `launchPlan`：没有升级 pin 时
 * `spawn(process.execPath, [script, "serve", …])`）。在命令行里那一格是**命令行自己**
 * （`dist/index.js`），于是「这台机器上没有活的宿主」会起成「一台 `ai serve …`」 —— 那台进程要么
 * 把 `serve` 当指令发给模型，要么当场退掉，两种结果都是「宿主起不来」，而日志里看不到一句真话。
 *
 * 这里的处理是临时把 `argv[1]` 指到宿主真正的入口，调用完再指回去。入口靠包自己的 exports 解析
 * （`@ai-zen/agents-host` 的 `.` 就指向 `dist/cli.js`），不拼路径 —— 拼路径的那一份要在每次宿主
 * 改目录时跟着改。
 *
 * 这是**等 SDK 补一个入口入参**的临时做法：`ensureHost(paths, { entry })` 一旦有那一格，这里连同
 * `process.argv` 的改动一起删掉。为什么不能就这么留着：`process.argv` 是全局的，改它的时候同一
 * 进程里别的活物（TUI 那一档、日志里那句「谁在跑」）看到的是假的命令行。
 *
 * 解析不到时不改（正式发布的包里不装宿主，那一份走升级 pin 的 `npx` 那条路）：猜一个路径比留一个
 * 说得出错的失败更坏。
 */
async function withHostEntry<T>(run: () => Promise<T>): Promise<T> {
  const entry = hostEntry();
  if (entry === undefined) return run();
  const original = process.argv[1];
  process.argv[1] = entry;
  try {
    return await run();
  } finally {
    process.argv[1] = original;
  }
}

/** 装着的宿主包的那个入口；没装（或者解析不了）时 `undefined` */
function hostEntry(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve("@ai-zen/agents-host");
  } catch {
    return undefined;
  }
}
