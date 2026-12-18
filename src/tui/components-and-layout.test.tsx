// 会话屏非交互部分的两类契约：
//
// 1. 渲染输出：`components.tsx` 的四个小组件（状态栏 / 斜杠菜单 / 选择列表 / 启动画面），
//    断言的是帧内容与「量出来的行数 == 渲染出来的行数」这类必须自洽的约束；
// 2. 数学：转录行生成（`screens/messages-view.ts`）、帧布局（`screens/layout.ts`）、
//    IME 光标位置（`screens/input.ts`）、按键词法（`text.ts`）。
//
// 交互相关（按键 → 状态迁移）在 `screens/*.test.tsx` 各自文件里，不在这里。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitUntilRenderFlush } from "../test-support/ink.js";
import { Box, Text } from "ink";
import {
  StatusBar,
  statusBarRows,
  BottomMenu,
  SelectList,
  Panel,
  PANEL_CHROME_ROWS,
  panelWidth,
  formatTokens,
  contextPercent,
} from "./components.js";
import { truncate } from "../text.js";
import {
  displayWidth,
  messageToLines,
  cachedMessageToLines,
  transcriptLines,
  ReasoningClock,
  innerWidth,
  inputLines,
  inputWindow,
  INPUT_MAX_ROWS,
  usableFrameRows,
  wordLeft,
  wordRight,
  deleteWordLeft,
  deleteWordRight,
  deleteToLineEnd,
  deleteToLineStart,
  computeChatLayout,
  pickerLines,
  pickerCapacity,
  moveCursorRow,
  clampViewTop,
  resolveSubmitText,
  workingSpinnerLabel,
  stripCwdNote,
  type RLine,
} from "./screens/index.js";
import { matchCommandHints } from "../commands/registry.js";
import { isTerminalReply } from "./text.js";
import { RENDER_OPTIONS } from "./index.js";
import { AgentNS } from "@ai-zen/agents-core";
import { setLocale, t, DEFAULT_LOCALE } from "../i18n/index.js";
import { statusBlocksOf, type StatusBlock } from "../status-blocks.js";
import { theme } from "./theme.js";
import { LineView } from "./screens/render.js";

// 这一份的断言大多是中文文案（标题字、占位提示、占位那块那几行），所以整个文件锁 zh，
// 每一条用例前后各钉一次：`vitest.config.ts` 的 `isolate: false` 让全部文件共享一个模块图，
// 既不能跟着前一个文件的语言走，也不能把 zh 留给下一个文件（`src/app.test.ts` 断的是英文默认档）。
beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 状态栏把「数字 + 单位」用不换行空格绑定，断言前统一归一化 */
const normalize = (text: string): string => text.replace(/\u00a0/g, " ");

let seq = 0;
function msg(partial: Partial<AgentNS.Message> & { role: AgentNS.Role }): AgentNS.Message {
  return { id: `m${++seq}`, ...partial } as AgentNS.Message;
}

describe("isTerminalReply（终端应答序列过滤）", () => {
  it("识别 Kitty 键盘协议应答 / 光标位置报告 / 设备状态报告", () => {
    expect(isTerminalReply("[?0u")).toBe(true);
    expect(isTerminalReply("[?1u")).toBe(true);
    expect(isTerminalReply("[?5u")).toBe(true);
    expect(isTerminalReply("[12;34R")).toBe(true);
    expect(isTerminalReply("[?25n")).toBe(true);
  });

  it("不误伤普通输入", () => {
    expect(isTerminalReply("")).toBe(false);
    expect(isTerminalReply("hello")).toBe(false);
    expect(isTerminalReply("[?")).toBe(false);
    expect(isTerminalReply("[?0")).toBe(false);
    expect(isTerminalReply("[?0u ")).toBe(false);
    expect(isTerminalReply("你看这个 [?0u 是不是很奇怪")).toBe(false);
  });

  it("识别鼠标上报（滚轮 / 点击 / 拖拽），避免落进输入框", () => {
    expect(isTerminalReply("[<64;10;5M")).toBe(true);
    expect(isTerminalReply("[<65;10;5M")).toBe(true);
    expect(isTerminalReply("[<0;10;5M")).toBe(true);
    expect(isTerminalReply("[<0;10;5m")).toBe(true);
    expect(isTerminalReply("[<35;7;2M")).toBe(true);
    expect(isTerminalReply("[<64;10;5")).toBe(false);
  });
});

describe("RENDER_OPTIONS（终端协议决策锁定）", () => {
  it("锁定关键终端决策：Kitty 协议关闭 + 增量渲染开启", () => {
    expect(RENDER_OPTIONS.kittyKeyboard.mode).toBe("disabled");
    expect(RENDER_OPTIONS.exitOnCtrlC).toBe(false);
    expect(RENDER_OPTIONS.alternateScreen).toBe(false);
    expect(RENDER_OPTIONS.incrementalRendering).toBe(true);
  });
});

describe("formatTokens（累计量写成人看的样子）", () => {
  it("千以内原样，往上 K / M / B；一位小数，>=100 不要小数，.0 省掉", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1000)).toBe("1K");
    expect(formatTokens(1284)).toBe("1.3K");
    expect(formatTokens(20_345)).toBe("20.3K");
    expect(formatTokens(120_000)).toBe("120K");
    expect(formatTokens(1_234_567)).toBe("1.2M");
    expect(formatTokens(3_000_000_000)).toBe("3B");
  });

  it("一位小数会进位成 1000K 的那一格往上进一位（999_999 → 1M）", () => {
    expect(formatTokens(999_999)).toBe("1M");
  });

  it("不是数就交空串（不写 NaN）", () => {
    expect(formatTokens(Number.NaN)).toBe("");
    expect(formatTokens(-1)).toBe("");
  });
});

describe("contextPercent（这一轮的量占上下文窗口几成）", () => {
  it("四舍五入到整数个百分点，上限 999（窗口再小也不写出四位数）", () => {
    expect(contextPercent(1284, 200_000)).toBe(1);
    expect(contextPercent(60_000, 200_000)).toBe(30);
    expect(contextPercent(1, 200_000)).toBe(0);
    expect(contextPercent(999_999, 100)).toBe(999);
  });
});

describe("StatusBar", () => {
  /**
   * 四块的事实：身份（模型 / 思考档）、用量（本次 / 累计 tok，会话层从消息的 `usage` 上算）、
   * 速率（客户端采样）、快捷键（无事实）。
   *
   * 这里不直接写块数组：块由 `statusBlocksOf` 现拼 —— 谁把已撤的块（上下文 / 目录 / 在跑的工具 /
   * 子 AgentDefinition）加回去，下面的用例会直接红，而不是“夹具里没写所以看不见”。
   */
  const factsOf = (
    overrides: {
      model?: string;
      lastTokens?: number | null;
      totalTokens?: number | null;
      contextWindow?: number | null;
      rate?: { live: number | null; average: number | null; running: boolean } | null;
      working?: boolean;
      status?: "working" | "pending" | "idle";
      inputPaused?: boolean;
      outputPaused?: boolean;
      alive?: boolean;
    } = {},
  ) => ({
    model: {
      modelId: overrides.model ?? "deepseek-v4-flash",
      name: overrides.model ?? "deepseek-v4-flash",
      vision: false,
      source: "agent" as const,
    },
    thinking: {
      levels: ["off", "high"],
      selected: "high",
      source: "manual" as const,
      params: {},
    },
    // 默认给两个真实的数：用量块在这套用例里是“应该看得见”的东西
    lastTokens: overrides.lastTokens === undefined ? 1284 : overrides.lastTokens,
    totalTokens: overrides.totalTokens === undefined ? 20345 : overrides.totalTokens,
    contextWindow: overrides.contextWindow === undefined ? 200_000 : overrides.contextWindow,
    rate: overrides.rate ?? { live: null, average: null, running: false },
    working: overrides.working ?? false,
    status: overrides.status ?? "idle",
    inputPaused: overrides.inputPaused ?? false,
    outputPaused: overrides.outputPaused ?? false,
    alive: overrides.alive ?? true,
  });

  const blocksOf = (overrides: Parameters<typeof factsOf>[0] = {}) =>
    statusBlocksOf(factsOf(overrides));

  const plainRows = (props: Parameters<typeof statusBarRows>[0], columns: number) =>
    statusBarRows(props, columns).map((row) => normalize(row.map((s) => s.text).join("")));

  it("身份块摆的是模型自己的名字，不是带供应商前缀的 id", () => {
    // 真机上那一格拿的是配置里的 `name`（`opencode-go:deepseek-v4.1-flash` 这种 id 前半截是供应商）
    const facts = {
      ...factsOf(),
      model: {
        modelId: "opencode-go:deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        vision: false,
        source: "session" as const,
      },
    };
    const plain = plainRows({ blocks: statusBlocksOf(facts) }, 400).join(" ");
    expect(plain).toContain("DeepSeek V4.1 Flash");
    expect(plain).not.toContain("opencode-go");
    expect(plain).not.toContain("deepseek-v4.1-flash");
    // 名字都取不到（配置里连这一台都找不到）才写那个「—」
    const nameless = statusBlocksOf({
      ...facts,
      model: { ...facts.model, name: "" },
    });
    expect(plainRows({ blocks: nameless }, 400).join(" ")).toContain(t("status.noModel"));
  });

  it("身份块只有两段：模型 · 思考 档位（「当前助手」那一格已经从状态栏拿掉）", () => {
    // 内容断言走纯函数：台面那只假终端只有 100 列，超宽的行会被裁掉
    const rows = plainRows({ blocks: blocksOf() }, 400);
    const identity = rows.join("\n");
    expect(identity).toContain("deepseek-v4-flash · 思考 高");
    // 助手那一格整段不存在（连标签带名字都没有）
    expect(identity).not.toContain("agent");
    expect(identity).not.toContain("default");
  });

  it("闸门常显（两道闸各一个「名字 状态」），死了单独说一句", () => {
    // 正常态：两道闸门各一个「名字 状态」—— 闸门常显，不靠「关了才冒出来」表达
    const idle = plainRows({ blocks: blocksOf() }, 400).join("\n");
    expect(idle).toContain(
      normalize(
        t("status.gate", {
          name: t("status.gateInput"),
          state: t("status.gateOpen"),
        }),
      ),
    );
    expect(idle).toContain(
      normalize(
        t("status.gate", {
          name: t("status.gateOutput"),
          state: t("status.gateOpen"),
        }),
      ),
    );
    expect(idle).not.toContain(t("status.dead"));

    // 中断之后（输出开关关）且正忙：闸门那一格照旧说「受理 停」
    const paused = plainRows(
      { blocks: blocksOf({ status: "working", outputPaused: true }) },
      400,
    ).join("\n");
    expect(paused).toContain(
      normalize(
        t("status.gate", {
          name: t("status.gateOutput"),
          state: t("status.gateClosed"),
        }),
      ),
    );

    // 死了：说「已终止」并标红
    const dead = plainRows({ blocks: blocksOf({ alive: false }) }, 400).join("\n");
    expect(dead).toContain(t("status.dead"));
  });

  it("「处理中 / 空闲」不再上状态栏：在干什么由阶段那一格说，闲着就是没有那一格", () => {
    // 这两句是拿掉的那两格。留下它们就与阶段那一格（`phase`：思考中… / 调用工具…）说同一件事，
    // 状态栏本来就窄，一行里塞两个说法只是在抢列
    for (const status of ["working", "idle"] as const) {
      const plain = plainRows({ blocks: blocksOf({ status }) }, 400).join("\n");
      expect(plain, status).not.toContain("处理中");
      expect(plain, status).not.toContain("空闲");
      // 闸门那一格照旧在（它是事实，不随忙闲走）
      expect(plain, status).toContain(normalize(t("status.gateInput")));
    }
  });

  it("压着活（`pending`）仍然单独说一句「待取」：阶段那一格报不出它", () => {
    // 有活压着但没在跑：`phaseLine` 对这一档一律不报（它只说「此刻在干什么」），所以这一格得留着
    const pending = plainRows(
      { blocks: blocksOf({ status: "pending", outputPaused: true }) },
      400,
    ).join("\n");
    expect(pending).toContain(t("status.queued"));
    expect(pending).not.toContain("处理中");
    expect(pending).not.toContain("空闲");
    // 块首不得带分隔符：徽标拿掉之后，没有徽标那几档是**从闸门起头**的
    const bare = blocksOf().filter((block) => block.id === "gates");
    const row = plainRows({ blocks: bare }, 400).join("");
    expect(row.startsWith("·")).toBe(false);
    expect(row.startsWith(normalize(t("status.gateInput")))).toBe(true);
  });

  it("`unknown` 不是第三档运行态：写那一句实话，绝不画成一盏「空闲」灯", () => {
    // `StatusBlockFacts.status` 是 `SessionState | null`，`unknown` 只在运行时从
    // `state_update` 那一片进来（`MirrorState`），所以这里 cast 一下才送得进去。
    const plain = plainRows({ blocks: blocksOf({ status: "unknown" as never }) }, 400).join("\n");
    expect(plain).toContain(t("这条路上看不到这一段了"));
    expect(plain).not.toContain("空闲");
    // 闸门照旧画：它们是事实，不靠忙闲推
    expect(plain).toContain(normalize(t("status.gateInput")));
  });

  it("用量块：本次 / 累计 tok 各自一段（数字是会话层从消息的 `usage` 上算的）", () => {
    const plain = plainRows({ blocks: blocksOf() }, 400).join(" ");
    expect(plain).toContain("上下文 1%");
    expect(plain).toContain("累计 20.3K");
  });

  it("用量块：只有一个数时只摆那一段（还没答过就不显示，不写 0 假装）", () => {
    const onlyTotal = plainRows({ blocks: blocksOf({ lastTokens: null }) }, 400).join(" ");
    expect(onlyTotal).toContain("累计 20.3K");
    expect(onlyTotal).not.toContain("本次");

    const none = plainRows({ blocks: blocksOf({ lastTokens: null, totalTokens: null }) }, 400).join(
      " ",
    );
    expect(none).not.toContain("tok");
  });

  it("速率块只剩速率：token 数在用量块里，不在速率段重复", () => {
    const rows = plainRows(
      {
        blocks: blocksOf({ rate: { live: 42.4, average: null, running: true }, working: true }),
        hint: "Enter 发送",
      },
      400,
    );
    const plain = rows.join(" ");
    expect(plain).toContain("⚡ 42 tok/s");
    // 每一块各说各的：速率段里不再带 token 数（那会让同一个数字出现在两处）
    expect(plain).toContain("上下文 1%");
  });

  it("四块的顺序：身份 → 用量 → 速率 → 快捷键（提示永远在末尾）", () => {
    const flat = plainRows(
      {
        blocks: blocksOf({ rate: { live: 42.4, average: null, running: true }, working: true }),
        hint: "Enter 发送",
      },
      400,
    )
      .join(" ")
      .replace(/\s+/g, " ");
    const at = (needle: string) => flat.indexOf(needle);
    expect(at("deepseek-v4-flash")).toBeGreaterThan(-1);
    expect(at("思考 高")).toBeGreaterThan(at("deepseek-v4-flash"));
    expect(at("上下文 1%")).toBeGreaterThan(at("思考 高"));
    expect(at("累计 20.3K")).toBeGreaterThan(at("上下文 1%"));
    expect(at("⚡ 42 tok/s")).toBeGreaterThan(at("累计 20.3K"));
    // 状态栏不挂笼统的「生成中」（那是阶段那一格的事），这里只锁顺序
    expect(at("Enter 发送")).toBeGreaterThan(at("⚡"));
  });

  it("阶段那一格跟在速率后面：转圈字符 + 一句文案（从前它是单独一行）", () => {
    const phase: StatusBlock = { id: "phase", facts: { spinner: "⠋", label: "思考中…" } };
    const flat = plainRows(
      {
        blocks: [
          ...blocksOf({ rate: { live: 42.4, average: null, running: true }, working: true }),
          phase,
        ],
      },
      400,
    )
      .join(" ")
      .replace(/\s+/g, " ");
    expect(flat).toContain("⠋ 思考中…");
    const at = (needle: string) => flat.indexOf(needle);
    expect(at("⚡ 42 tok/s")).toBeGreaterThan(-1);
    expect(at("⠋ 思考中…")).toBeGreaterThan(at("⚡ 42 tok/s"));
  });

  it("阶段段分两段着色：转圈字符是品牌色、文案是暗色（与旧版那一行同一副配色）", () => {
    const rows = statusBarRows(
      { blocks: [{ id: "phase", facts: { spinner: "⠋", label: "调用工具…" } }] },
      400,
    );
    const segments = rows.flat();
    const spinner = segments.find((segment) => segment.text.includes("⠋"));
    const label = segments.find((segment) => segment.text.includes("调用工具"));
    expect(spinner?.color).toBe(theme.brand[0]);
    expect(label?.color).toBe(theme.dim);
  });

  it("生成结束后展示这一批的平均速率（不显示实时段）", () => {
    const { lastFrame, unmount } = render(
      <StatusBar
        blocks={blocksOf({ rate: { live: null, average: 7.84, running: false }, working: false })}
      />,
    );
    const frame = normalize(lastFrame() ?? "");
    expect(frame).toContain("⚡ 均速 7.8 tok/s");
    unmount();
  });

  it("无速率数据 / 不足跨度时不显示速率段", () => {
    const idle = render(<StatusBar blocks={blocksOf()} />);
    expect(idle.lastFrame() ?? "").not.toContain("tok/s");
    idle.unmount();
    const early = render(
      <StatusBar
        blocks={blocksOf({ rate: { live: null, average: null, running: true }, working: true })}
      />,
    );
    expect(early.lastFrame() ?? "").not.toContain("tok/s");
    early.unmount();
  });

  it("旧版撤掉的那三块不再出现（目录 / 在跑的工具 / 子助手）", () => {
    const frame = normalize(
      render(<StatusBar blocks={blocksOf()} hint="Enter 发送" />).lastFrame() ?? "",
    );
    for (const gone of ["目录", "在跑的工具", "子助手"]) {
      expect(frame).not.toContain(gone);
    }
    // 用量那两块是另一回事：它们能算出来（消息上的 `usage`），所以在屏上
    expect(frame).toContain("上下文");
    expect(frame).toContain("累计");
  });

  it("没有提示时快捷键块整块不占位（不会留一个空的分隔符）", () => {
    const rows = plainRows({ blocks: blocksOf() }, 400);
    // 没数据的那几块被 `packSegments` 跳过：行内不得以分隔符结尾
    expect(rows.join("\n")).not.toMatch(/·\s*$/);
    expect(rows.join("\n")).toContain("deepseek-v4-flash");
  });

  it("窄屏（40 列）：块各自整块占一行，且行数与布局拿到的 statusBarLines 一致", () => {
    // 短一点的模型名与提示：让每一块都装得进 40 列，于是“整块占一行”是可观测的
    const hint = "Enter 发送 · Ctrl+J 换行";
    const props = {
      blocks: blocksOf({
        model: "m1",
        rate: { live: 42.4, average: null, running: true },
        working: true,
      }),
      hint,
      columns: 40,
    };
    const rows = plainRows(props, 40);

    // 每行不得超宽（超了就说明装行算错，会把整帧顶高）
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(40);
    // 块是原子的，但能并排的会并排：忙闲那一格拿掉之后，身份块（`m1 · 思考 高`）与闸门块
    // （`收信 开 · 受理 开`）合起来还装得进 40 列 —— 于是那一行是两块，块内不被劈开。
    // 用量块再往上并就超宽了，所以它另起一行。三行。
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("m1");
    expect(rows[0]).toContain("思考 高");
    expect(rows[0]).toContain(t("status.gateInput"));
    expect(rows[0]).toContain(t("status.gateOutput"));
    expect(rows[1]).toContain("上下文 1%");
    expect(rows[1]).toContain("累计 20.3K");
    expect(rows[2]).toContain("Enter 发送");
  });

  it("Ink 实际渲染的行数与 statusBarRows 量出的行数一致（否则整帧会高一行）", () => {
    const props = {
      blocks: blocksOf(),
      hint: "Enter 发送 · Ctrl+J 换行 · / 命令 · PgUp 看历史",
      columns: 40,
    };
    const expected = statusBarRows(props, 40).length;
    const { lastFrame, unmount } = render(<StatusBar {...props} />);
    const actual = normalize(lastFrame() ?? "")
      .split("\n")
      .filter((row) => row.trim() !== "").length;
    expect(actual).toBe(expected);
    unmount();
  });

  it("折行行数可由 statusBarRows 预先量出（供布局预留高度）", () => {
    const props = {
      blocks: blocksOf(),
      hint: "Enter 发送 · Ctrl+J 换行 · / 命令 · PgUp 看历史",
    };
    const wide = statusBarRows(props, 400).length;
    const narrow = statusBarRows(props, 60).length;
    expect(wide).toBe(1);
    expect(narrow).toBeGreaterThan(wide);
  });
});

describe("BottomMenu（候选浮层：`/` 的命令与 `@` 的文件共用）", () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `item${i}`, hint: `hint${i}` }));
  /** 只取非空行：ink 会把尾部空行也拼进 lastFrame */
  const rowsOf = (frame: string) => frame.split("\n").filter((row) => row.trim().length > 0);

  it("第一项紧贴输入框（渲染在最底行），往上依次生长", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(3)} selected={0} maxRows={3} columns={100} tone={theme.accent} />,
    );
    const rows = rowsOf(lastFrame() ?? "");
    expect(rows).toHaveLength(3);
    // 数据顺序 item0 → item2；视觉顺序自下而上，所以末行是 item0、首行是 item2
    expect(rows[2]).toContain("item0");
    expect(rows[1]).toContain("item1");
    expect(rows[0]).toContain("item2");
    unmount();
  });

  it("默认高亮最底部那一项（`hints[0]`）", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(3)} selected={0} maxRows={3} columns={100} tone={theme.accent} />,
    );
    const rows = rowsOf(lastFrame() ?? "");
    expect(rows[2]).toContain("▪");
    expect(rows[0]).not.toContain("▪");
    expect(rows[1]).not.toContain("▪");
    unmount();
  });

  it("放不下的从顶部丢弃：只保留前 maxRows 项，最远的候选先消失", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(10)} selected={0} maxRows={4} columns={100} tone={theme.accent} />,
    );
    const frame = lastFrame() ?? "";
    const rows = rowsOf(frame);
    expect(rows).toHaveLength(4);
    expect(rows[3]).toContain("item0"); // 仍然贴着输入框
    expect(frame).toContain("item3");
    expect(frame).not.toContain("item4");
    expect(frame).not.toContain("item9");
    unmount();
  });

  it("选中项越过窗口后连续滚动，且始终可见", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(30)} selected={12} maxRows={8} columns={100} tone={theme.accent} />,
    );
    const rows = rowsOf(lastFrame() ?? "");
    expect(rows).toHaveLength(8);
    // from = 12 − 8 + 1 = 5 → 可见 5..12，选中项（最高索引）落在窗口最上一行
    expect(rows[0]).toContain("item12");
    expect(rows[0]).toContain("▪");
    expect(rows[7]).toContain("item5");
    expect(rowsOf(lastFrame() ?? "").join()).not.toContain("item4");
    unmount();
  });

  it("副标题行（`@` 的「扫描中…」）占用同一份高度预算，且位于菜单顶端", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu
        items={mk(10)}
        selected={0}
        maxRows={4}
        columns={100}
        topLine="扫描中…"
        tone={theme.accent}
      />,
    );
    const rows = rowsOf(lastFrame() ?? "");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("扫描中");
    expect(rows[3]).toContain("item0");
    expect(rowsOf(lastFrame() ?? "").join()).not.toContain("item3"); // 只剩 3 行给候选
    unmount();
  });

  it("布局没给高度（maxRows 0）时一行都不渲染", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(5)} selected={0} maxRows={0} columns={100} tone={theme.accent} />,
    );
    expect(rowsOf(lastFrame() ?? "")).toHaveLength(0);
    unmount();
  });

  it("命令占满自己的宽度，描述只能吃剩下的（窄屏下先裁描述）", () => {
    const items = [
      { key: "config", label: "/config", hint: "打开配置中心（模型 / 端点 / 思考强度）" },
    ];
    const { lastFrame, unmount } = render(
      <Box width={40}>
        <BottomMenu items={items} selected={0} maxRows={1} columns={40} tone={theme.accent} />
      </Box>,
    );
    const row = (lastFrame() ?? "").split("\n")[0] ?? "";
    // label 与描述若是两个并列 flex 子节点，描述更长就抢走宽度，命令被裁成 `/confi`
    expect(row).toContain("/config");
    expect(row).toContain("▪ /config"); // 标记也不允许被挤掉
    expect(row).toContain("打开配置"); // 描述仍有开头，只是被截断
    expect(displayWidth(row)).toBeLessThanOrEqual(40);
    unmount();
  });

  it("剩余宽度不够时整条描述不显示（不留半个省略号）", () => {
    const items = [{ key: "handoff", label: "/handoff", hint: "生成交接文档（不切换会话）" }];
    // 22 列：块宽 18、块内 14、减标记 2 → 名字 8 + 间隔 2 之后只剩 2，不到 4 列的下限 → 描述整条不画
    const { lastFrame, unmount } = render(
      <Box width={22}>
        <BottomMenu items={items} selected={0} maxRows={1} columns={22} tone={theme.accent} />
      </Box>,
    );
    const row = (lastFrame() ?? "").split("\n")[0] ?? "";
    expect(row).toContain("/handoff");
    expect(row).not.toContain("生");
    expect(displayWidth(row)).toBeLessThanOrEqual(22);
    unmount();
  });

  it("命令自身超宽时才裁命令（并补省略号）", () => {
    const items = [{ key: "long", label: "/verylongcommand", hint: "说明" }];
    const { lastFrame, unmount } = render(
      <Box width={14}>
        <BottomMenu items={items} selected={0} maxRows={1} columns={14} tone={theme.accent} />
      </Box>,
    );
    const row = (lastFrame() ?? "").split("\n")[0] ?? "";
    expect(row).toContain("…");
    expect(displayWidth(row)).toBeLessThanOrEqual(14);
    unmount();
  });

  it("描述再长也不会折行（每项恒占一行，否则候选块会把输入框盖掉）", () => {
    const items = Array.from({ length: 3 }, (_, i) => ({
      key: `k${i}`,
      label: `/cmd${i}`,
      hint: "这是一段特别长的说明文字，长到在任何窄屏上都放不下，必须被裁掉而不是换行",
    }));
    const { lastFrame, unmount } = render(
      <Box width={30}>
        <BottomMenu items={items} selected={0} maxRows={3} columns={30} tone={theme.accent} />
      </Box>,
    );
    expect(rowsOf(lastFrame() ?? "")).toHaveLength(3);
    unmount();
  });

  it("渲染行数恒等于布局放行的行数（min(候选数, maxRows)，扫描行计入）", () => {
    for (const [total, maxRows, scanning] of [
      [0, 5, false],
      [3, 5, false],
      [30, 8, false],
      [30, 8, true],
      [30, 0, true],
    ] as const) {
      const { lastFrame, unmount } = render(
        <BottomMenu
          items={mk(total)}
          selected={0}
          maxRows={maxRows}
          columns={100}
          topLine={scanning ? "扫描中…" : undefined}
          tone={theme.accent}
        />,
      );
      const expected = Math.min(total + (scanning ? 1 : 0), maxRows);
      expect(rowsOf(lastFrame() ?? "")).toHaveLength(expected);
      unmount();
    }
  });
});

describe("resolveSubmitText（回车执行高亮命令）", () => {
  it("仅输入 `/` 时回车执行高亮命令，而不是提交半截输入", () => {
    const hints = matchCommandHints("");
    expect(resolveSubmitText("/", hints, 0)).toBe(`/${hints[0]!.name}`);
    expect(resolveSubmitText("/", hints, 2)).toBe(`/${hints[2]!.name}`);
    expect(hints[hints.length - 1]!.name).toBe("exit");
  });

  it("前缀匹配时执行高亮的那一条", () => {
    const hints = matchCommandHints("c");
    expect(hints.map((hint) => hint.name)).toEqual(["clear", "config"]);
    expect(resolveSubmitText("/c", hints, 0)).toBe("/clear");
    expect(resolveSubmitText("/c", hints, 1)).toBe("/config");
  });

  it("索引越界时回落到最后一项", () => {
    const hints = matchCommandHints("c");
    expect(resolveSubmitText("/c", hints, 99)).toBe("/config");
  });

  it("非斜杠输入原样返回", () => {
    expect(resolveSubmitText("hello", [], 0)).toBe("hello");
    expect(resolveSubmitText("/help now", matchCommandHints("help"), 0)).toBe("/help now");
  });
});

describe("truncate（单行化 + 截断）", () => {
  /**
   * 回归：用 `.length` / `.slice` 按 UTF-16 code unit 切，截断点落在 emoji
   * 中间时会留下孤立代理项 —— 屏幕上是一个方框（或直接乱码）。`/back` 的列表项标签、
   * `/load` 的预览都过这个函数。
   */
  it("按字素簇截断：不拆 emoji / ZWJ 序列，补一个省略号", () => {
    expect(truncate("👍👍👍", 2)).toBe("👍…");
    expect(truncate("👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦", 2)).toBe("👨‍👩‍👧‍👦…");
    expect(truncate("✌️✌️✌️", 2)).toBe("✌️…");
    // 不超长时原样返回，且不补省略号
    expect(truncate("👍👍", 2)).toBe("👍👍");
    // 空白折叠/裁剪仍然生效
    expect(truncate("  a  \n b  ", 10)).toBe("a b");
  });
});

describe("标题 + 说明：两列对齐", () => {
  /** 某一行的说明从第几列（显示宽度）开始 */
  const hintColumn = (row: string, hint: string): number => {
    const at = row.indexOf(hint);
    expect(at).toBeGreaterThan(-1);
    return displayWidth(row.slice(0, at));
  };

  it("选择列表：标题长短不一，说明仍从同一列开始（列宽取最长的那个标题）", () => {
    const { lastFrame, unmount } = render(
      <SelectList
        items={[
          { label: "短", value: "a", hint: "甲说明" },
          { label: "很长的标题", value: "b", hint: "乙说明" },
          { label: "中等标题", value: "c", hint: "丙说明" },
        ]}
        columns={60}
        isActive={false}
        onSelect={() => undefined}
      />,
    );
    const rows = (lastFrame() ?? "").split("\n");
    const first = hintColumn(rows[0]!, "甲说明");
    expect(hintColumn(rows[1]!, "乙说明")).toBe(first);
    expect(hintColumn(rows[2]!, "丙说明")).toBe(first);
    // 列宽按最长的那个标题算（含左边两格光标位）：`很长的标题` 是五个字 = 10 列
    expect(first).toBe(2 + displayWidth("很长的标题") + 2);
    unmount();
  });

  it("底部菜单：命令名长短不一，说明仍从同一列开始", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu
        items={[
          { key: "a", label: "/a", hint: "甲说明" },
          { key: "b", label: "/verylong", hint: "乙说明" },
        ]}
        selected={0}
        maxRows={2}
        columns={60}
        tone={theme.accent}
      />,
    );
    const rows = (lastFrame() ?? "").split("\n").filter((row) => row.trim().length > 0);
    // 视觉反转：下标大的在上面，所以 `/verylong` 是第 0 行
    const first = hintColumn(rows[0]!, "乙说明");
    expect(hintColumn(rows[1]!, "甲说明")).toBe(first);
    // 4 格缩进（左侧色条 1 + 块内左内边距 1 + 选中标记 2）+ 最长的命令名 + 2 格间隔
    expect(first).toBe(4 + displayWidth("/verylong") + 2);
    unmount();
  });
});

describe("SelectList", () => {
  it("方向键移动、回车确认", async () => {
    const onSelect = vi.fn();
    const { stdin, unmount } = render(
      <SelectList
        items={[
          { label: "第一项", value: "a" },
          { label: "第二项", value: "b" },
        ]}
        onSelect={onSelect}
      />,
    );
    stdin.write("\x1b[B");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(onSelect).toHaveBeenCalledWith("b");
    unmount();
  });

  /**
   * 回归：`index` 只在挂载时算一次（`useState(min(initialIndex, …))`），
   * 列表变短后不重置，而回车用 `items[index].value` —— 越界就抛 TypeError。
   * 这里让 items 由 3 项变 1 项（光标原本停在末项）。
   */
  it("items 变短后回车不崩，且选中的是钳制后的项", async () => {
    const onSelect = vi.fn();
    const { stdin, rerender, unmount } = render(
      <SelectList
        items={[
          { label: "甲", value: "a" },
          { label: "乙", value: "b" },
          { label: "丙", value: "c" },
        ]}
        onSelect={onSelect}
      />,
    );
    stdin.write("\x1b[B");
    await waitUntilRenderFlush();
    stdin.write("\x1b[B"); // 光标到末项（index 2）
    await waitUntilRenderFlush();

    rerender(<SelectList items={[{ label: "甲", value: "a" }]} onSelect={onSelect} />);
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(onSelect).toHaveBeenCalledWith("a");
    unmount();
  });

  /**
   * 装不下的候选滚动，不再截断：窗口只画 `maxRows` 条，高亮走到窗口外时窗口跟着走。
   *
   * 这两条钉的是同一件事的两面：行数恒等于窗高（否则覆盖层比可用帧还高，输入框被顶出屏幕），
   * 而每一条候选都到得了（旧版 `slice` 之后排在后面的根本按不出来）。
   */
  const manyItems = Array.from({ length: 20 }, (_v, index) => ({
    label: `第 ${index + 1} 条`,
    value: `v${index}`,
  }));

  it("候选比窗高：只画 maxRows 行，且首/末行用 ↑ ↓ 说「还有」", async () => {
    const { lastFrame, unmount } = render(
      <SelectList items={manyItems} onSelect={() => {}} maxRows={5} />,
    );
    await waitUntilRenderFlush();
    const rows = (lastFrame() ?? "").split("\n").filter((row) => row.trim() !== "");
    expect(rows).toHaveLength(5);
    // 顶部就是第一条（窗口自顶部锚定），所以只有末尾那行说「下面还有」
    expect(rows[0]).toContain("❯ 第 1 条");
    expect(rows[0]).not.toContain("↑");
    expect(rows[4]).toContain("↓");
    expect(rows.join("\n")).not.toContain("第 6 条");
    unmount();
  });

  it("高亮往下走：窗口跟着滚，最后一条也按得到（20 条 × 窗高 5）", async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame, unmount } = render(
      <SelectList items={manyItems} onSelect={onSelect} maxRows={5} />,
    );
    for (let i = 0; i < 19; i += 1) {
      stdin.write("\x1b[B");
    }
    await waitUntilRenderFlush();
    const rows = (lastFrame() ?? "").split("\n").filter((row) => row.trim() !== "");
    expect(rows).toHaveLength(5);
    // 末页贴底：窗口里是 16～20 条，光标在最后一条
    expect(rows[4]).toContain("❯ 第 20 条");
    // 上面还有 → 首行说「↑」
    expect(rows[0]).toContain("↑");
    expect(rows.join("\n")).not.toContain("第 15 条");

    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(onSelect).toHaveBeenCalledWith("v19");
    unmount();
  });
});

// 空会话的品牌区由 `welcome.ts` 生成，用例分别在 `welcome.test.ts`（纯函数）与
// `screens/chat.test.tsx`（接入会话区）里。

describe("stripCwdNote", () => {
  it("去除首次注入的工作目录后缀", () => {
    expect(stripCwdNote("你好\n当前工作目录: C:\\proj")).toBe("你好");
  });
  it("去除带变更标记的后缀", () => {
    expect(stripCwdNote("你好\n\n[工作目录变更]\n当前工作目录: /tmp/x")).toBe("你好");
  });
  it("去除新一代英文注入后缀（带 system-injected 标记）", () => {
    expect(
      stripCwdNote(
        "你好\n\n[system-injected: working directory changed — not written by the user]\nCurrent working directory: /tmp/x",
      ),
    ).toBe("你好");
    expect(
      stripCwdNote(
        "你好\n\n[system-injected: current working directory — not written by the user]\nCurrent working directory: /tmp/x",
      ),
    ).toBe("你好");
  });
  it("无后缀时原样返回", () => {
    expect(stripCwdNote("纯文本")).toBe("纯文本");
  });
});

describe("messageToLines（直接按 messages 渲染）", () => {
  it("user 消息 → 空行 + 标题 + 正文（正文与标题左对齐，行首不缩进）", () => {
    const lines = messageToLines(msg({ role: AgentNS.Role.User, content: "你好" }), 80);
    expect(lines[0].kind).toBe("gap");
    expect(lines[1].text).toBe("你");
    expect(lines[2].text).toBe("你好");
  });

  it("markdown 里的空行也占一行（空串的 `<Text>` 在 ink 里高度是 0 —— 排版把它算进预算了）", () => {
    // 正文去掉行首缩进之后，空行成了 `text: ""` 的一行：画的时候得垫一个空格，否则它不占行，
    // 排版预算与实际帧高差出几条 markdown 空行，多出来的行就坠到键位提示底下（实测过）
    const lines = messageToLines(
      msg({ role: AgentNS.Role.Assistant, content: "第一段\n\n第二段" }),
      80,
    );
    const blank = lines.filter((line) => line.kind === "content" && line.text === "");
    expect(blank.length).toBeGreaterThan(0);
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={80}>
        {lines.map((line) => (
          <LineView key={line.key} line={line} />
        ))}
      </Box>,
    );
    const rows = (lastFrame() ?? "").replace(/\n+$/, "").split("\n");
    expect(rows).toHaveLength(lines.length);
    unmount();
  });

  it("user 消息剥离工作目录后缀", () => {
    const lines = messageToLines(
      msg({ role: AgentNS.Role.User, content: "你好\n当前工作目录: /tmp" }),
      80,
    );
    expect(lines[2].text).toBe("你好");
  });

  it("user 消息也走 markdown 着色：标记符原样留着，只染色", () => {
    const lines = messageToLines(
      msg({ role: AgentNS.Role.User, content: "**粗体** 与 `代码`" }),
      80,
    );
    const body = lines[2]!;
    // 文本一个字都不少（着色不做语义渲染，用户原话必须原样留在屏上）
    expect(body.text).toBe("**粗体** 与 `代码`");
    expect(body.spans?.length ?? 0).toBeGreaterThan(1);
    // 粗体那一段加粗（`strong` 只给 bold、不写死颜色），行内代码那一段有颜色
    expect(body.spans?.some((span) => span.bold === true)).toBe(true);
    expect(body.spans?.some((span) => span.color !== undefined)).toBe(true);
  });

  it("user 消息里的围栏代码按语言高亮，围栏行保留", () => {
    const lines = messageToLines(
      msg({ role: AgentNS.Role.User, content: "看这段：\n```js\nconst a = 1;\n```" }),
      80,
    );
    const texts = lines.map((line) => line.text);
    expect(texts).toContain("```js");
    expect(texts).toContain("```");
    expect(texts).toContain("const a = 1;");
    // 代码段按 js 词法上色（关键字那一段带颜色）
    expect(lines.some((line) => line.spans?.some((span) => span.color !== undefined))).toBe(true);
  });

  it("assistant 按「思考 → 工具 → 正文」自然顺序", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.Assistant,
        reasoning: { text: "想一想" },
        content: "最终答案",
        tool_calls: [
          { index: 0, id: "t", type: "function", function: { name: "read", arguments: "{}" } },
        ],
      } as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const kinds = lines.map((l) => l.kind);
    expect(lines[1].text).toBe("AI");
    const iReason = kinds.indexOf("reasoning");
    const iTool = kinds.indexOf("tool");
    const iContent = kinds.lastIndexOf("content");
    expect(iReason).toBeGreaterThanOrEqual(0);
    expect(iTool).toBeGreaterThan(iReason);
    expect(iContent).toBeGreaterThan(iTool);
  });

  it("思考与工具调用之间留一个空行", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.Assistant,
        reasoning: { text: "想一想" },
        tool_calls: [
          { index: 0, id: "t", type: "function", function: { name: "read", arguments: "{}" } },
        ],
      } as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const kinds = lines.map((l) => l.kind);
    const lastReason = kinds.lastIndexOf("reasoning");
    const firstTool = kinds.indexOf("tool");
    expect(lastReason).toBeGreaterThanOrEqual(0);
    expect(firstTool).toBe(lastReason + 2);
    expect(lines[lastReason + 1].kind).toBe("gap");
  });

  it("无思考时工具调用不留多余空行", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.Assistant,
        tool_calls: [
          { index: 0, id: "t", type: "function", function: { name: "read", arguments: "{}" } },
        ],
      } as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const kinds = lines.map((l) => l.kind);
    expect(kinds.indexOf("tool")).toBe(2); // gap + ai-header + tool
  });

  it("空 assistant / system / tool 不渲染", () => {
    expect(messageToLines(msg({ role: AgentNS.Role.Assistant }), 80)).toEqual([]);
    expect(messageToLines(msg({ role: AgentNS.Role.System, content: "s" }), 80)).toEqual([]);
    expect(messageToLines(msg({ role: AgentNS.Role.Tool, content: "r" }), 80)).toEqual([]);
  });

  it("hidden 跳过渲染", () => {
    expect(
      messageToLines(msg({ role: AgentNS.Role.User, content: "x", hidden: true }), 80),
    ).toEqual([]);
  });

  it("不进上下文的消息划删除线（status 非 undefined/Completed）", () => {
    // 中断后按 drop 结算 / 出错的 assistant：会渲染，但整行划掉
    for (const status of [AgentNS.MessageStatus.Aborted, AgentNS.MessageStatus.Error]) {
      const lines = messageToLines(msg({ role: AgentNS.Role.User, content: "x", status }), 80);
      expect(lines.length, status).toBeGreaterThan(0);
      expect(
        lines.filter((l) => l.kind !== "gap").every((l) => l.struck === true),
        status,
      ).toBe(true);
      // 空行不划
      expect(lines.filter((l) => l.kind === "gap").every((l) => l.struck === undefined)).toBe(true);
    }
  });

  it("进上下文的消息不划线：undefined / Completed / 流式中（Pending・Writing）", () => {
    const statuses = [
      undefined,
      AgentNS.MessageStatus.Completed,
      AgentNS.MessageStatus.Pending,
      AgentNS.MessageStatus.Writing,
    ];
    for (const status of statuses) {
      const lines = messageToLines(msg({ role: AgentNS.Role.User, content: "x", status }), 80);
      expect(
        lines.some((l) => l.struck),
        String(status),
      ).toBe(false);
    }
  });

  it("状态翻转后缓存必须失效（删除线不能沿用旧结果）", () => {
    const message = msg({ role: AgentNS.Role.User, content: "x" });
    expect(cachedMessageToLines(message, 80).some((l) => l.struck)).toBe(false);
    message.status = AgentNS.MessageStatus.Aborted;
    expect(cachedMessageToLines(message, 80).some((l) => l.struck)).toBe(true);
  });

  it("内容数组中的图片 / 文件以占位文本呈现", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content: [
          { type: "image", assetId: "a-1" },
          { type: "file", file_id: "file-abc" },
        ],
      } as unknown as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const texts = lines.map((line) => line.text).join("\n");
    expect(texts).toContain("素材位于宿主");
    expect(texts).toContain("[文件：file-abc]");
  });

  it("图片占位在转录里是真的几行：第几张 / 尺寸 / 文件名各一行", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这张" },
          { type: "image", assetId: "a-1", width: 4, height: 5 },
        ],
      } as unknown as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const texts = lines.map((line) => line.text);
    expect(texts).toContain("看这张");
    expect(texts.some((text) => text.includes("图片 1") && text.includes("Ctrl+O"))).toBe(true);
    expect(texts).toContain("尺寸：4 × 5");
  });
});

describe("简洁档（brief）与详细档", () => {
  const sample = (overrides: Partial<AgentNS.Message> = {}): AgentNS.Message =>
    msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "先想一段\n最后一段想法" },
      tool_calls: [
        {
          index: 0,
          id: "t1",
          type: "function",
          function: { name: "read", arguments: '{"path":"a"}' },
        },
        {
          index: 1,
          id: "t2",
          type: "function",
          function: { name: "grep", arguments: '{"q":"x"}' },
        },
      ],
      content: "最终答案",
      ...overrides,
    } as Partial<AgentNS.Message> & { role: AgentNS.Role });

  it("详细档维持今天的输出：思考整段 + 每个工具一块 + 正文，逐行不变", () => {
    const message = sample();
    const lines = messageToLines(message, 80);
    expect(lines.map((line) => `${line.kind}|${line.text}`)).toEqual([
      "gap| ",
      "ai-header|AI",
      "reasoning|先想一段",
      "reasoning|最后一段想法",
      "gap| ",
      'tool|read({"path":"a"})',
      'tool|grep({"q":"x"})',
      "gap| ",
      "content|最终答案",
    ]);
    // 显式传 detailed 与不传是同一份（今天的行为）
    expect(messageToLines(message, 80, undefined, { mode: "detailed" })).toEqual(lines);
  });

  it("简洁档进行中：只有一行回显（最后动作在前、最后一段思考在后），不折行、不补省略号", () => {
    const message = sample({
      status: AgentNS.MessageStatus.Writing,
      reasoning: { text: "早先的想法" },
      content: "正在说的答案",
    });
    const stream = { text: "正在说的答案", reasoning: "早先的想法\n最后一段想法" };
    const lines = messageToLines(message, 80, stream, { mode: "brief" });
    const briefLines = lines.filter((line) => line.kind === "brief");
    expect(briefLines).toHaveLength(1);
    const echo = briefLines[0]!;
    expect(echo.text).toContain("最后一段想法");
    expect(echo.text).toContain('grep({"q":"x"})');
    // 顺序是动作在前、思考片段在后
    expect(echo.text.indexOf('grep({"q":"x"})')).toBeLessThan(echo.text.indexOf("最后一段想法"));
    // 工具调用那行不带任何前缀符号
    expect(echo.text).not.toContain("⚙");
    // 不是整段思考：前一段不在这行回显里
    expect(echo.text).not.toContain("早先的想法");
    // 正文照常
    expect(lines.some((line) => line.kind === "content" && line.text === "正在说的答案")).toBe(
      true,
    );
    // 不出现摘要（还没收口）
    expect(lines.some((line) => line.kind === "brief" && line.text.includes("思考"))).toBe(false);
    expect(displayWidth(echo.text)).toBeLessThanOrEqual(innerWidth(80));
    expect(echo.text).not.toContain("…");
  });

  it("简洁档的回显行按显示宽裁切：不补省略号、不折成两行", () => {
    const message = sample({
      status: AgentNS.MessageStatus.Writing,
      reasoning: { text: "最后一段想法" },
      tool_calls: [
        {
          index: 0,
          id: "t1",
          type: "function",
          function: {
            name: "some_really_long_tool_name",
            arguments: '{"path":"a/very/long/path"}',
          },
        },
      ],
      content: "",
    });
    const lines = messageToLines(message, 24, undefined, { mode: "brief" });
    const briefLines = lines.filter((line) => line.kind === "brief");
    expect(briefLines).toHaveLength(1);
    expect(displayWidth(briefLines[0]!.text)).toBeLessThanOrEqual(innerWidth(24));
    expect(briefLines[0]!.text).not.toContain("…");
  });

  it("简洁档收口后：换成一行摘要；量不到秒数时只写「调用了 M 个工具」", () => {
    const message = sample();
    const lines = messageToLines(message, 80, undefined, { mode: "brief" });
    expect(lines.map((line) => `${line.kind}|${line.text}`)).toEqual([
      "gap| ",
      "ai-header|AI",
      `brief|${t("msg.briefTools", { tools: 2 })}`,
      "content|最终答案",
    ]);
    expect(lines.some((line) => line.kind === "reasoning" || line.kind === "tool")).toBe(false);
    const summary = lines.find((line) => line.kind === "brief")!.text;
    expect(summary).not.toContain("思考");
    expect(summary).not.toMatch(/\d+\s*秒/);
    expect(summary).not.toContain("…");
  });

  it("简洁档收口且量到秒数：摘要按片段拼，有两者就写「思考 N 秒 · 调用了 M 个工具」", () => {
    const lines = messageToLines(sample(), 80, undefined, { mode: "brief", reasoningSeconds: 4 });
    expect(lines.find((line) => line.kind === "brief")?.text).toBe(
      [t("msg.briefThought", { seconds: 4 }), t("msg.briefTools", { tools: 2 })].join(" · "),
    );
  });

  it("简洁档收口：只有思考、有秒数时摘要只写「思考 N 秒」，不写 0 个工具", () => {
    const message = sample({ tool_calls: undefined });
    const lines = messageToLines(message, 80, undefined, { mode: "brief", reasoningSeconds: 4 });
    const summary = lines.find((line) => line.kind === "brief")?.text;
    expect(summary).toBe(t("msg.briefThought", { seconds: 4 }));
    expect(summary).not.toContain("工具");
    expect(summary).not.toContain("·");
    expect(lines.some((line) => line.kind === "content" && line.text === "最终答案")).toBe(true);
  });

  it("简洁档收口：只有思考、量不到秒数时不画摘要行（只剩 AI 标题 + 正文）", () => {
    const message = sample({ tool_calls: undefined });
    const lines = messageToLines(message, 80, undefined, { mode: "brief" });
    expect(lines.map((line) => `${line.kind}|${line.text}`)).toEqual([
      "gap| ",
      "ai-header|AI",
      "content|最终答案",
    ]);
    expect(lines.some((line) => line.kind === "brief")).toBe(false);
  });

  it("只有动作或只有思考时只显示那一个；正文照常", () => {
    const onlyThought = messageToLines(
      sample({
        status: AgentNS.MessageStatus.Writing,
        reasoning: { text: "只有想法" },
        tool_calls: undefined,
        content: "",
      }),
      80,
      undefined,
      { mode: "brief" },
    );
    expect(onlyThought.find((line) => line.kind === "brief")?.text).toBe("只有想法");

    const onlyAction = messageToLines(
      sample({
        status: AgentNS.MessageStatus.Writing,
        reasoning: undefined,
        tool_calls: [
          {
            index: 0,
            id: "t1",
            type: "function",
            function: { name: "read", arguments: '{"path":"a"}' },
          },
        ],
        content: "",
      }),
      80,
      undefined,
      { mode: "brief" },
    );
    expect(onlyAction.find((line) => line.kind === "brief")?.text).toBe('read({"path":"a"})');
  });

  it("没有思考与工具的正文消息不在简洁档多出摘要行；空消息仍然是 0 行", () => {
    const contentOnly = messageToLines(
      sample({ reasoning: undefined, tool_calls: undefined, content: "只说话" }),
      80,
      undefined,
      { mode: "brief" },
    );
    expect(contentOnly.some((line) => line.kind === "brief")).toBe(false);
    expect(contentOnly.some((line) => line.kind === "content" && line.text === "只说话")).toBe(
      true,
    );
    expect(
      messageToLines(msg({ role: AgentNS.Role.Assistant }), 80, undefined, { mode: "brief" }),
    ).toEqual([]);
  });
});

describe("简洁档转录：收口与缓存", () => {
  it("工具结果回来之前仍是回显；结果回齐后才换摘要（缓存跟着失效）", () => {
    const assistant = msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "想清楚" },
      tool_calls: [
        { index: 0, id: "t1", type: "function", function: { name: "read", arguments: "{}" } },
        { index: 1, id: "t2", type: "function", function: { name: "grep", arguments: "{}" } },
      ],
      content: "" as unknown as string,
    } as Partial<AgentNS.Message> & { role: AgentNS.Role });
    const result1 = msg({
      role: AgentNS.Role.Tool,
      tool_call_id: "t1",
      status: AgentNS.MessageStatus.Pending,
      content: "ok",
    } as unknown as Partial<AgentNS.Message> & { role: AgentNS.Role });
    const result2 = msg({
      role: AgentNS.Role.Tool,
      tool_call_id: "t2",
      status: AgentNS.MessageStatus.Pending,
      content: "ok",
    } as unknown as Partial<AgentNS.Message> & { role: AgentNS.Role });
    const messages = [assistant, result1, result2];
    const before = transcriptLines(messages, 80, undefined, { mode: "brief", working: true });
    const beforeBrief = before.find((line) => line.kind === "brief")!;
    expect(beforeBrief.text).toContain("grep({})");
    expect(beforeBrief.text).toContain("想清楚");

    result1.status = AgentNS.MessageStatus.Completed;
    result2.status = AgentNS.MessageStatus.Completed;
    const after = transcriptLines(messages, 80, undefined, { mode: "brief", working: true });
    expect(after.find((line) => line.kind === "brief")?.text).toBe(
      t("msg.briefTools", { tools: 2 }),
    );
  });

  it("档位进缓存键：同一条消息从详细切到简洁必须重算", () => {
    const message = msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "想" },
      tool_calls: [{ index: 0, id: "t1", function: { name: "read", arguments: "{}" } }],
      content: "答",
    } as Partial<AgentNS.Message> & { role: AgentNS.Role });
    const detailed = cachedMessageToLines(message, 80);
    const brief = cachedMessageToLines(message, 80, undefined, { mode: "brief" });
    expect(brief).not.toBe(detailed);
    expect(detailed.some((line) => line.kind === "reasoning")).toBe(true);
    expect(brief.some((line) => line.kind === "brief")).toBe(true);
    expect(brief.some((line) => line.kind === "reasoning" || line.kind === "tool")).toBe(false);
  });
});

describe("ReasoningClock（按消息 id 量思考秒数）", () => {
  const noStream = () => ({ text: "", reasoning: "" });
  const assistant = (overrides: Partial<AgentNS.Message>): AgentNS.Message =>
    msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Writing,
      ...overrides,
    } as Partial<AgentNS.Message> & { role: AgentNS.Role });

  it("从消息进入 working 到开始调工具取整到秒", () => {
    const clock = new ReasoningClock();
    const message = assistant({ id: "a-live" });
    clock.observe([message], noStream, true, 10_000);
    expect(clock.secondsOf("a-live")).toBeNull();
    message.reasoning = { text: "想" };
    clock.observe([message], noStream, true, 11_000);
    expect(clock.secondsOf("a-live")).toBeNull();
    message.tool_calls = [{ index: 0, id: "t1", function: { name: "read" } }];
    clock.observe([message], noStream, true, 13_400);
    expect(clock.secondsOf("a-live")).toBe(3);
  });

  it("消息定稿也结束计时；取整到秒", () => {
    const clock = new ReasoningClock();
    const message = assistant({ id: "a-done" });
    clock.observe([message], noStream, true, 20_000);
    message.reasoning = { text: "想" };
    message.status = AgentNS.MessageStatus.Completed;
    clock.observe([message], noStream, false, 22_600);
    expect(clock.secondsOf("a-done")).toBe(3);
  });

  it("历史消息 / 打开时已经带着思考的在写消息量不到，不拿 createdAt 编一个数", () => {
    const clock = new ReasoningClock();
    const historical = assistant({
      id: "a-hist",
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "想" },
    });
    clock.observe([historical], noStream, false, 50_000);
    clock.observe([historical], noStream, true, 60_000);
    expect(clock.secondsOf("a-hist")).toBeNull();

    // 打开 / 重连时已经在写且整条里带着半截思考：起点不在这块屏上
    const resumed = assistant({ id: "a-resumed", reasoning: { text: "已经想的半截" } });
    clock.observe([resumed], noStream, true, 70_000);
    resumed.status = AgentNS.MessageStatus.Completed;
    clock.observe([resumed], noStream, false, 75_000);
    expect(clock.secondsOf("a-resumed")).toBeNull();
  });
});

describe("transcriptLines（整段转录）", () => {
  it("串联多条消息并跳过不可渲染项", () => {
    const messages = [
      msg({ role: AgentNS.Role.System, content: "sys" }),
      msg({ role: AgentNS.Role.User, content: "你好" }),
      msg({ role: AgentNS.Role.Assistant, content: "你好呀" }),
    ];
    const lines = transcriptLines(messages, 80);
    expect(lines.some((l) => l.text === "你")).toBe(true);
    expect(lines.some((l) => l.text === "AI")).toBe(true);
  });

  it("系统消息与空回复不产生行", () => {
    const messages = [
      msg({ role: AgentNS.Role.System, content: "sys" }),
      msg({ role: AgentNS.Role.Assistant, content: "" }),
    ];
    expect(transcriptLines(messages, 80)).toHaveLength(0);
  });
});

describe("cachedMessageToLines（缓存）", () => {
  it("同一消息 + 列宽 + 签名 → 命中缓存（同一引用）", () => {
    const m = msg({ role: AgentNS.Role.User, content: "hi" });
    expect(cachedMessageToLines(m, 80)).toBe(cachedMessageToLines(m, 80));
  });

  it("内容签名变化时重算（流式增长不拿陈旧结果）", () => {
    const m = msg({ role: AgentNS.Role.Assistant, content: "a" });
    const first = cachedMessageToLines(m, 80);
    (m as { content: AgentNS.MessageContent }).content = "abcdef";
    expect(cachedMessageToLines(m, 80)).not.toBe(first);
  });

  it("列宽变化时重算", () => {
    const m = msg({ role: AgentNS.Role.User, content: "hi" });
    expect(cachedMessageToLines(m, 80)).not.toBe(cachedMessageToLines(m, 40));
  });
});

describe("inputLines", () => {
  it("空输入显示占位提示", () => {
    expect(inputLines("", 80)).toEqual(["输入消息，/ 命令，@ 文件…"]);
    expect(inputLines("hi", 80)).toEqual(["hi"]);
  });
});

describe("inputWindow（输入区限高 8 行、窗口跟随光标）", () => {
  it("不超过上限时窗口就是全部（不预留空白）", () => {
    expect(inputWindow(3, 0)).toEqual({ from: 0, to: 3 });
    expect(inputWindow(INPUT_MAX_ROWS, INPUT_MAX_ROWS - 1)).toEqual({
      from: 0,
      to: INPUT_MAX_ROWS,
    });
  });

  it("光标在第一行时窗口贴顶（不是固定显示末尾几行）", () => {
    expect(inputWindow(20, 0)).toEqual({ from: 0, to: INPUT_MAX_ROWS });
  });

  it("光标在末行时窗口贴底", () => {
    expect(inputWindow(20, 19)).toEqual({ from: 12, to: 20 });
  });

  it("光标在中间时落在窗口最后一行，向上连续滚动", () => {
    expect(inputWindow(20, 10)).toEqual({ from: 3, to: 11 });
    expect(inputWindow(20, 8)).toEqual({ from: 1, to: 9 });
  });
});

describe("computeChatLayout（从实测的可见行数切窗口）", () => {
  const line = (i: number): RLine => ({ key: `k${i}`, kind: "content", text: `L${i}` });
  const transcript = Array.from({ length: 30 }, (_, i) => line(i));

  it("跟着末尾走：从总行数减可见行数那一条起头", () => {
    const layout = computeChatLayout({ transcript, visibleRows: 18 });
    expect(layout.totalLines).toBe(30);
    expect(layout.maxTop).toBe(12);
    expect(layout.viewTop).toBe(12);
    expect(layout.scrolled).toBe(false);
    expect(layout.lines).toHaveLength(18);
    expect(layout.lines[0]!.text).toBe("L12");
    expect(layout.lines[17]!.text).toBe("L29");
  });

  it("只交这一屏放得下的那几行（多出来的不交给 `overflowY` 裁 —— 那裁不掉）", () => {
    // flex 子项的 `flex-shrink` 缺省是 1：交出去的行数超过容器高，yoga 会把每一行按比例压扁，
    // ink 于是把两行文字挤在同一行上（滚动态下正文挤成一团、换行丢失）。裁在这儿才对
    const layout = computeChatLayout({ transcript, visibleRows: 18, viewTop: 0 });
    expect(layout.lines).toHaveLength(18);
    expect(layout.lines[17]!.text).toBe("L17");
  });

  it("viewTop 指定时显示对应窗口，越界钳制", () => {
    const top = computeChatLayout({ transcript, visibleRows: 18, viewTop: 0 });
    expect(top.viewTop).toBe(0);
    expect(top.scrolled).toBe(true);
    expect(top.lines[0]!.text).toBe("L0");
    const high = computeChatLayout({ transcript, visibleRows: 18, viewTop: 9999 });
    expect(high.viewTop).toBe(12);
    expect(high.scrolled).toBe(false);
  });

  it("内容不足一屏：从头画，不滚", () => {
    const layout = computeChatLayout({ transcript: [line(0), line(1)], visibleRows: 18 });
    expect(layout.viewTop).toBe(0);
    expect(layout.maxTop).toBe(0);
    expect(layout.scrolled).toBe(false);
    expect(layout.lines).toHaveLength(2);
  });

  it("还没量到（visibleRows = 0）：窗口是空的（首帧量完会重排一次）", () => {
    const layout = computeChatLayout({ transcript, visibleRows: 0 });
    expect(layout.lines).toHaveLength(0);
    expect(layout.viewTop).toBe(30);
    expect(layout.scrolled).toBe(false);
  });
});

describe("clampViewTop（翻页 / 按行 / 滚轮共用的滚动钳制）", () => {
  // totalLines=100、budget=20 → maxTop=80，贴着底部时 viewTop 记为 null
  it("贴底与越过底部都返回 null（视口重新跟随最新）", () => {
    expect(clampViewTop(100, 20, 80)).toBeNull();
    expect(clampViewTop(100, 20, 9999)).toBeNull();
  });

  it("向上滚动到区间内时返回具体顶行", () => {
    expect(clampViewTop(100, 20, 0)).toBe(0);
    expect(clampViewTop(100, 20, 77)).toBe(77);
  });

  it("越过顶部钳到 0（滚过头不会变成负值）", () => {
    expect(clampViewTop(100, 20, -50)).toBe(0);
  });

  it("内容不足一屏时恒为 null（无可滚动区间）", () => {
    expect(clampViewTop(5, 20, 0)).toBeNull();
    expect(clampViewTop(0, 20, -3)).toBeNull();
  });
});

describe("usableFrameRows（用满终端行数：键位提示落在最后一行）", () => {
  it("整帧高度 = 终端行数", () => {
    expect(usableFrameRows(24)).toBe(24);
    expect(usableFrameRows(80)).toBe(80);
  });
  it("退化场景下不小于 1", () => {
    expect(usableFrameRows(1)).toBe(1);
    expect(usableFrameRows(0)).toBe(1);
  });
});

/**
 * `Panel` —— 浮层面板：**不画框线**，区块边界靠底色块 + 左侧色条划。
 *
 * 钉两件真会出事的事：长出来的行数必须与 `PANEL_CHROME_ROWS` 对得上（差一行，`pickerCapacity`
 * 算出来的条数就会把面板撑出屏），以及不带框线字符（回到框线就是这次改动的反面）。
 */
describe("Panel（浮层面板）", () => {
  const hints: [string, string][] = [
    ["↑ ↓", "选择"],
    ["Esc", "取消"],
  ];

  const renderPanel = (items: number) =>
    render(
      <Panel tone="#a78bfa" title="? 选一个" width={40} hints={hints}>
        {Array.from({ length: items }, (_, i) => (
          <Text key={i} color="#e2e8f0">{`第 ${i} 项`}</Text>
        ))}
      </Panel>,
    );

  it("长出来的行数 = PANEL_CHROME_ROWS + 内容行数", async () => {
    for (const items of [1, 3, 7]) {
      const panel = renderPanel(items);
      await waitUntilRenderFlush();
      expect((panel.lastFrame() ?? "").split("\n")).toHaveLength(PANEL_CHROME_ROWS + items);
      panel.unmount();
    }
  });

  it("不画框线：竖线与角字符一个都没有", async () => {
    const panel = renderPanel(2);
    await waitUntilRenderFlush();
    const frame = panel.lastFrame() ?? "";
    for (const glyph of ["╭", "╮", "╰", "╯", "│", "┌", "┐", "└", "┘", "─"]) {
      expect(frame, glyph).not.toContain(glyph);
    }
    panel.unmount();
  });

  it("宽度自算：内容多宽就给多宽，夹在最小宽度与终端宽度 − 2 之间", () => {
    // 内容 10 列 → 10 + 色条 2 + 内边距 4 = 16，不到最小宽度 28
    expect(panelWidth(80, 10)).toBe(28);
    // 内容 40 列 → 46
    expect(panelWidth(80, 40)).toBe(46);
    // 内容再宽也不贴边：最多到终端宽度 − 2
    expect(panelWidth(80, 200)).toBe(78);
    // 终端比最小宽度还窄：跟着终端缩，不撑出屏
    expect(panelWidth(20, 200)).toBe(18);
  });
});

/**
 * `pickerCapacity` —— 「终端能放下几条选择器候选」的唯一实现。
 *
 * 命令层只收结果，所以「装得下」必须在这里被量住：浮层压在整屏上，判据是面板行数（`pickerLines`）
 * 不超过整帧行数。
 */
describe("pickerCapacity（选择器条数上限）", () => {
  const fits = (terminalRows: number, pickerItems: number): boolean =>
    pickerLines(pickerItems) <= usableFrameRows(terminalRows);

  it("给多少条就刚好装得下，多一条就装不下", () => {
    // 从 16 行起：再矮就轮到下面那条「不小于 1」的退化分支（容不下也要能选一个）
    for (const rows of [16, 24, 40]) {
      const capacity = pickerCapacity(rows);
      expect(capacity).toBeGreaterThanOrEqual(2);
      expect(fits(rows, capacity)).toBe(true);
      expect(fits(rows, capacity + 1)).toBe(false);
    }
  });

  it("24 行终端：18 条（24 帧高 − 6 面板固定行）", () => {
    expect(pickerCapacity(24)).toBe(18);
  });

  it("退化场景下不小于 1（再小也得能选一个）", () => {
    expect(pickerCapacity(1)).toBe(1);
    expect(pickerCapacity(0)).toBe(1);
  });
});

describe("跨词移动（Ctrl/Alt + ← →）", () => {
  it("wordLeft / wordRight 跨词", () => {
    expect(wordLeft("hello world", 11)).toBe(6);
    expect(wordRight("hello world", 0)).toBe(5);
  });
  it("越界钳制", () => {
    expect(wordLeft("hi", 0)).toBe(0);
    expect(wordRight("hi", 2)).toBe(2);
  });
});

describe("多行光标上下移动（↑ / ↓ 在行间移动）", () => {
  it("按折行后的同列上下移动", () => {
    // "aa\nbb" 光标 5 = 第 2 行行尾（row1 col2）→ 上一行同列 = 下标 2
    expect(moveCursorRow("aa\nbb", 5, 80, -1)).toBe(2);
    expect(moveCursorRow("aa\nbb", 2, 80, 1)).toBe(5);
  });

  it("目标行更短时落到行尾（不越到下一行）", () => {
    expect(moveCursorRow("ab\ncdef", 6, 80, -1)).toBe(2);
  });

  it("首行按 ↑ / 末行按 ↓ 返回 null（交给历史）", () => {
    expect(moveCursorRow("aa\nbb", 1, 80, -1)).toBeNull();
    expect(moveCursorRow("aa\nbb", 5, 80, 1)).toBeNull();
    // 单行输入上下都不动
    expect(moveCursorRow("hello", 3, 80, -1)).toBeNull();
    expect(moveCursorRow("hello", 3, 80, 1)).toBeNull();
  });

  it("软折行也算一行（宽度决定，不是只有 \\n 才算行）", () => {
    // 宽度 4："abcdefgh" 折成 "abcd" / "efgh"
    expect(moveCursorRow("abcdefgh", 6, 4, -1)).toBe(2);
    expect(moveCursorRow("abcdefgh", 2, 4, 1)).toBe(6);
  });

  it("宽字符按显示宽度折行", () => {
    // 宽度 4："中文字符" 折成 "中文" / "字符"
    expect(moveCursorRow("中文字符", 2, 4, 1)).toBe(4);
    expect(moveCursorRow("中文字符", 4, 4, -1)).toBe(2);
  });
});

describe("按词删除（Ctrl+W / Alt+Backspace、Alt+D / Ctrl+Delete、Ctrl+K）", () => {
  it("deleteWordLeft 删掉光标前的分隔符与单词", () => {
    expect(deleteWordLeft("hello world", 11)).toEqual({ text: "hello ", cursor: 6 });
    // 词尾带空格时，空格也一并吃掉（与 readline 的 backward-kill-word 一致）
    expect(deleteWordLeft("hello world ", 12)).toEqual({ text: "hello ", cursor: 6 });
    // 光标已在词首时，吃掉的是前一个词与它后面的空格
    expect(deleteWordLeft("hello world", 6)).toEqual({ text: "world", cursor: 0 });
  });
  it("deleteWordLeft 在光标为 0 时为空操作", () => {
    expect(deleteWordLeft("hello", 0)).toEqual({ text: "hello", cursor: 0 });
  });
  it("deleteWordRight 删掉光标后到词尾（分隔符保留，与 readline M-d 一致）", () => {
    expect(deleteWordRight("hello world", 0)).toEqual({ text: " world", cursor: 0 });
    expect(deleteWordRight("hello world", 5)).toEqual({ text: "hello", cursor: 5 });
  });
  it("deleteWordRight 在行尾时为空操作", () => {
    expect(deleteWordRight("hello", 5)).toEqual({ text: "hello", cursor: 5 });
  });
  it("CJK 文本按「整段非空白」算一个词", () => {
    expect(deleteWordLeft("你好，世界", 5)).toEqual({ text: "", cursor: 0 });
    expect(deleteWordRight("你好，世界", 0)).toEqual({ text: "", cursor: 0 });
  });
  it("deleteToLineEnd 删到行尾（保留换行），行尾时吃掉换行", () => {
    expect(deleteToLineEnd("abc\ndef", 1)).toEqual({ text: "a\ndef", cursor: 1 });
    expect(deleteToLineEnd("abc\ndef", 3)).toEqual({ text: "abcdef", cursor: 3 });
    expect(deleteToLineEnd("abc", 3)).toEqual({ text: "abc", cursor: 3 });
  });
  it("deleteToLineStart 删到行首（Ctrl+U，macOS 的 ⌘⌫ 会落到这里）", () => {
    expect(deleteToLineStart("abc def", 7)).toEqual({ text: "", cursor: 0 });
    expect(deleteToLineStart("abc def", 4)).toEqual({ text: "def", cursor: 0 });
    // 多行：只影响当前行，上一行不受影响
    expect(deleteToLineStart("foo\nbar", 7)).toEqual({ text: "foo\n", cursor: 4 });
    expect(deleteToLineStart("foo\nbar", 4)).toEqual({ text: "foo\nbar", cursor: 4 });
  });
  it("跨行时只影响当前行", () => {
    expect(deleteWordLeft("foo\nbar baz", 11)).toEqual({ text: "foo\nbar ", cursor: 8 });
  });
});

describe("workingSpinnerLabel（忙碌期 spinner 文案）", () => {
  const userTurn = (overrides: Partial<AgentNS.Message> = {}): AgentNS.Message => ({
    id: "m1",
    // `createdAt` 是 core 的必填格（夹具补齐，断言一个字不动）
    createdAt: overrides.createdAt ?? 1,
    role: AgentNS.Role.Assistant,
    status: AgentNS.MessageStatus.Writing,
    ...overrides,
  });

  it("在忙时：由契约事实推（忙闲 + 那条消息的思考 / 正文 / 工具调用）", () => {
    // 没有阶段值可读 —— 那一句话是 `phaseLine` 从事实推出来的
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn({ reasoning: { text: "x" } })],
          handingOff: false,
          openedMessageId: null,
        },
        null,
      ),
    ).toBe(t("phase.thinking"));
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn({ content: "答案" })],
          handingOff: false,
          openedMessageId: null,
        },
        "upgrade",
      ),
    ).toBe(t("phase.streaming"));
    // 正在等工具：只说「等工具返回」那一句，不把工具名念出来
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [
            userTurn({
              tool_calls: [{ id: "c1", function: { name: "read_file" } }],
              finish_reason: AgentNS.FinishReason.ToolCalls,
            }),
          ],
          handingOff: false,
          openedMessageId: null,
        },
        null,
      ),
    ).toBe(t("phase.toolWaiting"));
  });

  it("阻塞命令执行中（没有「在忙」那一格）：显示命令名，不是笼统的「处理中」", () => {
    const label = workingSpinnerLabel(
      { status: "idle", messages: [], handingOff: false, openedMessageId: null },
      "update",
    );
    expect(label).toBe(t("cmd.running", { name: "update" }));
    // 回归守卫：这正是「光转圈」的病根——命令期间回落成「处理中…」
    expect(label).not.toBe(t("phase.working"));
    expect(label).toContain("update");
  });

  it("两者都没有：才回落到通用的「处理中」", () => {
    expect(workingSpinnerLabel(null, null)).toBe(t("phase.working"));
  });
});
