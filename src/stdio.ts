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

import { resolveConnectPlan } from "./connect-plan.js";
import type { CliEnv } from "./env.js";
import { openHost } from "./server-client/index.js";
import type { HostHandles } from "./server-client/index.js";
import { ChatSession } from "./session.js";
import { preferencesOf } from "./settings.js";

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
   * 这一趟在哪个目录上装配（`runOnce` 的 `cwd`，也是 `--save` 认项目用的那个目录）。不给就是
   * `process.cwd()`。
   *
   * 为什么这一格要能换：`cwd` 决定这一趟看得到哪些工具与哪一份项目配置（装配按目录一份）。用例要
   * 把它指到临时目录里，不然它们读的是本仓。
   */
  readonly cwd?: string;
  /**
   * `--save`：把这一趟写成一段真会话（行为账 10.7）。不给就是不落盘 —— 那一条路走
   * `runtime.agent.runOnce`，不建会话行、不建项目行，跑完就散。
   */
  readonly save?: boolean;
  /**
   * 这一趟的事实（数据根、`--server` / `AI_ZEN_SERVER_URL`、`AI_ZEN_SERVER_TOKEN`）。给了就按它读
   * 「上次连的是哪一台」（`connect-plan.ts`）；不给就是本机那一台 —— 用例与「换一份数据根看看」那类
   * 命令都不传它。
   */
  readonly env?: CliEnv;
}

/**
 * 跑这一档：一句话进去，正文出来。交回退出码（调用处拿它当 `process.exitCode`）。
 *
 * 三步：拼出那一句 → 连宿主（不在就拉起一台）→ 发一次请求并把回答写出去。发哪一条看 `save`：不落盘
 * 那一条走 `runtime.agent.runOnce`（不建会话行、不建项目行），要求存档那一条走 `runSaved`。中间任何
 * 一步失败都不抛给调用处：这一档就是「退出码 + stderr 上一句话」这两个出口，抛出去只会让上层再包一次，
 * 句子就变成两句不一样的话。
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

  /** 停下来了没有，以及是怎么停的。`host` 在它后面才连上，所以先留着那一格 */
  let stopped: StopReason | undefined;
  let host: HostHandles | undefined;
  /**
   * 这一趟停下来的那一声。等回答那一处要 race 在它上面：`waitForReply` 每 500ms 自己重看一眼，而它看
   * 的是「回话有没有落地」，不看「这一趟是不是被取消了」—— 连接被 `stop` 关掉之后那一声永远不会来，
   * 不 race 的话 Ctrl-C 会挂着一个空转的进程。
   */
  let callStopped: () => void = () => {};
  const stoppedAt = new Promise<void>((resolve) => {
    callStopped = resolve;
  });
  const stop = (reason: StopReason): void => {
    if (stopped !== undefined) return;
    stopped = reason;
    callStopped();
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
    // 这一趟连哪儿：显式地址（`--server` / 环境变量）> 记住的那一台（`connection.json`）> 本机。
    // 一次性那条路**不摆屏、也不问**：连不上就把那一句原话写到 stderr 上、退出码 1（PRD 4.5 那一条
    // 「失败与取消就地处理」的例外正是这条路：它没有可交互的界面）
    const plan =
      deps.env === undefined
        ? ({ mode: "local" } as const)
        : await resolveConnectPlan(deps.env, io.writeErr);
    // 宿主入口显式交给 `openHost`：拉起那一趟要跑的是宿主那一份，不是命令行自己（见 `hostEntry`）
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

    const { messages } = await host.api["runtime.agent.runOnce"].mutate({
      cwd,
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
 * `--save` 那一趟：把这一次写成一段真会话（行为账 10.7）。
 *
 * 五步，次序是要紧的：认项目（`workspace.ensure`，目录就是这一趟的 `cwd`）→ 建一行会话
 * （`session.create`）→ **唤醒**（`session.wake`：建行只落一行，活物是唤醒了才有的，旧版那一路也是先唤醒
 * 再投递）→ 投那一句（`ChatSession.send`，落到 `session.push`）→ 等它答完（`waitForReply`：按消息判，
 * 不按 `status`）。
 *
 * 新会话的 id 打到诊断流上（stderr），正文仍旧只走 stdout：脚本里 `ai --save … 2>&1` 才拿得到那个 id，
 * 而管道那一侧看不见它。**那一行一落库就报，不等回答** —— 报不报的判据是「那一行存不存在」，所以后面
 * 的唤醒、投递、等回答哪一步没成都照报（退出码照旧按那一步的是非算，失败就是 1）。
 *
 * **不写 `last-session.json`**：那是交互界面「上次打开的是哪一段」的账，一次性调用不该挪它（行为账
 * 10.8）。那一份只由界面那一层写，这里连它的路径都不拼。
 */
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

  const { workspace } = await host.api["workspace.ensure"].mutate({ cwd });
  const { session: row } = await host.api["session.create"].mutate({
    workspaceId: workspace.id,
    agentId,
  });
  // 到这里那一行已经在库里了，所以**从这一刻起**就把 id 交出去：报不报的判据是「那一行存不存在」，
  // 不是后面成不成。旧版要等回答可用才打这一句，于是失败那趟留下一段会话却说不清是哪一段 —— 界面
  // 列表里它露得出来，脚本那一次调用什么都没留下（这一条与旧版行为不同，见账 10.7）。
  // 失败那趟退出码仍是 1、stdout 仍是一个字节都不写。
  io.writeErr(`Saved session: ${row.id}`);
  await host.api["session.wake"].mutate({ sessionId: row.id });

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

/** 这一次跑出来的那一条回答：能写出去的就是正文，不能的就是那句原因 */
type AnswerVerdict =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "failed"; readonly line: string };

/**
 * 从消息里认这一轮的回答：最后一条助手消息，以及它能不能写出去。
 *
 * 失败的那一条在 assistant 消息的 `error` 上（内核把模型的失败挂在消息上，`runOnce` 与 `session.push`
 * 都照常交回消息而不是抛，见 `packages/core/src/Agent.ts` 的 `runTurn`），所以这里读 `error.message`
 * 就是宿主给的那句成品句 —— 原样写出去，不另拼一句「ai: xxx 失败」。
 *
 * 注意它在线上是被 JSON 过的（`{ code, message }`），不是 `AgentError` 实例：形状够用，别拿它
 * `instanceof` 判。
 */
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

/**
 * 正文写到 stdout：末尾补一个换行（终端上不收尾那一行会被提示符吃掉），除此之外一个字节都不加 ——
 * 用例逐字比 stdout，多一个空格都算改了判据。
 */
function writeReplyText(text: string, io: StdioIo): void {
  if (text) io.writeOut(text.endsWith("\n") ? text : text + "\n");
}

/** 把这一次跑出来的消息写到两个出口上：正文进 stdout，失败进 stderr */
function writeAnswer(messages: readonly AgentNS.Message[], io: StdioIo): number {
  const verdict = verdictOf(messages);
  if (verdict.kind === "failed") {
    io.writeErr(verdict.line);
    return 1;
  }
  writeReplyText(verdict.text, io);
  return 0;
}

/** 失败那一句：`Error` 取原话，别的来路（抛了个字符串）也说得出来 */
function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : `ai: 这一次失败了：${String(error)}`;
}

/**
 * 这一次跑的助手：`runOnce` 的 `agentId` 必填，而这一档不让人在命令行上指名，所以取设置里那条
 * 默认助手（`defaultAgent`）。空着就直接说清楚 —— 猜一条「最像默认」的定义，跑出来的模型与
 * 权限就是别人的。
 *
 * 读的是 `settings.get` 那一张表里的 `defaultAgent` 那一格（`settings.ts` 折成十一格之后取）：新形状下
 * 偏好不在 `config.get` 那份清单里，两个各问一半才对得上（`TRD.md` §18.6）。
 */
async function defaultAgentId(host: HostHandles): Promise<string> {
  const agentId = preferencesOf((await host.api["settings.get"].query()).settings).defaultAgent;
  if (agentId === null) throw new Error(NO_AGENT);
  return agentId;
}

/**
 * 宿主那一份入口：`openHost` 把它交给 `ensureHost`，拉起宿主时跑的就是它。
 *
 * 两个调用处（这一档的 `runStdio` 与进界面那一档的 `tui/connection-gate.ts`）取同一份：解析错了，两边
 * 的现象一样 —— 「宿主起不来」，而日志里看不到一句真话。所以一份实现、两处 import，不各写一份。
 *
 * 为什么不靠 `process.argv[1]`：SDK 那一格是「本进程是从哪个脚本起来的」（`agents` 仓
 * `packages/sdk/src/server-client/ensureHost.ts` 的 `launchPlan`），在命令行里它是**命令行自己**
 * （`dist/index.js`），于是「这台机器上没有活的宿主」会起成「一台 `ai serve …`」—— 那台进程要么把
 * `serve` 当指令发给模型，要么当场退掉，两种结果都是「宿主起不来」，日志里看不到一句真话。所以这一格
 * 由知道答案的这一侧显式给，不再去改 `process.argv`（它是全局的，改它的时候同一进程里别的活物看到的是
 * 假的命令行）。
 *
 * 入口靠包自己的 `exports` 解析：`@ai-zen/agents-host` 的 `.` 指向 `dist/cli.js`，`require.resolve` 走
 * 的就是那一格 —— 不拼路径，宿主改目录时这里不用跟着改。
 *
 * 解析不到就交回 `undefined`（`openHost` 于是不传 `entry`，让 SDK 回落到它自己的判断）：正式发布的包里
 * **不装宿主**（`package.json` 的 `files` 只有 `dist` 与 `CHANGELOG.md`），那种安装上的宿主由升级 pin
 * 走 `npx` 拉下来，而那一趟 `launchPlan` 根本用不到 `entry`。这里会出什么错：不判这一格、硬塞一个猜
 * 出来的路径，`ensureHost` 会去跑一个不存在的脚本，症状是「发现文件一直不出现」，而不是一句「没装宿主」。
 */
export function hostEntry(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve("@ai-zen/agents-host");
  } catch {
    return undefined;
  }
}
