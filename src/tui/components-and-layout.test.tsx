import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitUntilRenderFlush } from "../test-support/ink.js";
import { ansiCells, withAnsiColors } from "../test-support/ansi.js";
import { Box, Text } from "ink";
import {
  StatusBar,
  statusBarRows,
  BottomMenu,
  SelectList,
  Panel,
  panelWidth,
  formatTokens,
  contextPercent,
} from "./components.js";
import { displayWidth, isTerminalReply, stripCwdNote, truncate } from "./text.js";
import { innerWidth, type RLine } from "./screens/lines.js";
import {
  messageToLines,
  cachedMessageToLines,
  transcriptLines,
  ReasoningClock,
} from "./screens/messages-view.js";
import {
  inputLines,
  inputWindow,
  INPUT_MAX_ROWS,
  moveCursorRow,
  wordLeft,
  wordRight,
  deleteWordLeft,
  deleteWordRight,
  deleteToLineEnd,
  deleteToLineStart,
} from "./screens/input.js";
import { computeChatLayout, pickerCapacity, clampViewTop } from "./screens/layout.js";
import { resolveSubmitText, workingSpinnerLabel } from "./screens/chat/support.js";
import { matchCommandHints } from "../commands/registry.js";
import { RENDER_OPTIONS } from "./screens/index.js";
import { PANEL_CHROME_ROWS } from "./layout-constants.js";
import { AgentNS } from "@ai-zen/agents-core";
import { setLocale, t, DEFAULT_LOCALE } from "../i18n/index.js";
import { statusBlocksOf, type StatusBlock } from "../status-blocks.js";
import { applyThemePreference, resetTheme, theme } from "../theme.js";
import { LineView } from "./screens/render.js";

beforeEach(() => {
  setLocale("zh");
  resetTheme();
});
afterEach(() => setLocale(DEFAULT_LOCALE));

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
  const factsOf = (
    overrides: {
      model?: string;
      last_tokens?: number | null;
      total_tokens?: number | null;
      context_window?: number | null;
      rate?: { live: number | null; average: number | null; running: boolean } | null;
      working?: boolean;
      status?: "working" | "pending" | "idle";
      input_paused?: boolean;
      output_paused?: boolean;
      alive?: boolean;
    } = {},
  ) => ({
    model: {
      model_id: overrides.model ?? "deepseek-v4-flash",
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
    last_tokens: overrides.last_tokens === undefined ? 1284 : overrides.last_tokens,
    total_tokens: overrides.total_tokens === undefined ? 20345 : overrides.total_tokens,
    context_window: overrides.context_window === undefined ? 200_000 : overrides.context_window,
    rate: overrides.rate ?? { live: null, average: null, running: false },
    working: overrides.working ?? false,
    status: overrides.status ?? "idle",
    input_paused: overrides.input_paused ?? false,
    output_paused: overrides.output_paused ?? false,
    alive: overrides.alive ?? true,
  });

  const blocksOf = (overrides: Parameters<typeof factsOf>[0] = {}) =>
    statusBlocksOf(factsOf(overrides));

  const plainRows = (props: Parameters<typeof statusBarRows>[0], columns: number) =>
    statusBarRows(props, columns).map((row) => normalize(row.map((s) => s.text).join("")));

  it("身份块摆的是模型自己的名字，不是带供应商前缀的 id", () => {
    const facts = {
      ...factsOf(),
      model: {
        model_id: "opencode-go:deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        vision: false,
        source: "session" as const,
      },
    };
    const plain = plainRows({ blocks: statusBlocksOf(facts) }, 400).join(" ");
    expect(plain).toContain("DeepSeek V4.1 Flash");
    expect(plain).not.toContain("opencode-go");
    expect(plain).not.toContain("deepseek-v4.1-flash");
    const nameless = statusBlocksOf({
      ...facts,
      model: { ...facts.model, name: "" },
    });
    expect(plainRows({ blocks: nameless }, 400).join(" ")).toContain(t("status.noModel"));
  });

  it("身份块只有两段：模型 · 思考 档位（「当前助手」那一格已经从状态栏拿掉）", () => {
    const rows = plainRows({ blocks: blocksOf() }, 400);
    const identity = rows.join("\n");
    expect(identity).toContain("deepseek-v4-flash · 思考 高");
    expect(identity).not.toContain("agent");
    expect(identity).not.toContain("default");
  });

  it("闸门常显（两道闸各一个「名字 状态」），死了单独说一句", () => {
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

    const paused = plainRows(
      { blocks: blocksOf({ status: "working", output_paused: true }) },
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

    const dead = plainRows({ blocks: blocksOf({ alive: false }) }, 400).join("\n");
    expect(dead).toContain(t("status.dead"));

    // 流收了场：status 被清空、alive 成 false，这个「已不在跑」不能被整块吞掉
    const ended = plainRows(
      { blocks: statusBlocksOf({ ...factsOf(), status: null, alive: false }) },
      400,
    ).join("\n");
    expect(ended).toContain(t("status.dead"));
  });

  it("「处理中 / 空闲」不再上状态栏：在干什么由阶段那一格说，闲着就是没有那一格", () => {
    for (const status of ["working", "idle"] as const) {
      const plain = plainRows({ blocks: blocksOf({ status }) }, 400).join("\n");
      expect(plain, status).not.toContain("处理中");
      expect(plain, status).not.toContain("空闲");
      expect(plain, status).toContain(normalize(t("status.gateInput")));
    }
  });

  it("压着活（`pending`）仍然单独说一句「待取」：阶段那一格报不出它", () => {
    const pending = plainRows(
      { blocks: blocksOf({ status: "pending", output_paused: true }) },
      400,
    ).join("\n");
    expect(pending).toContain(t("status.queued"));
    expect(pending).not.toContain("处理中");
    expect(pending).not.toContain("空闲");
    const bare = blocksOf().filter((block) => block.id === "gates");
    const row = plainRows({ blocks: bare }, 400).join("");
    expect(row.startsWith("·")).toBe(false);
    expect(row.startsWith(normalize(t("status.gateInput")))).toBe(true);
  });

  it("用量块：本次 / 累计 tok 各自一段（数字是会话层从消息的 `usage` 上算的）", () => {
    const plain = plainRows({ blocks: blocksOf() }, 400).join(" ");
    expect(plain).toContain("上下文 1%");
    expect(plain).toContain("累计 20.3K");
  });

  it("用量块：只有一个数时只摆那一段（还没答过就不显示，不写 0 假装）", () => {
    const onlyTotal = plainRows({ blocks: blocksOf({ last_tokens: null }) }, 400).join(" ");
    expect(onlyTotal).toContain("累计 20.3K");
    expect(onlyTotal).not.toContain("本次");

    const none = plainRows(
      { blocks: blocksOf({ last_tokens: null, total_tokens: null }) },
      400,
    ).join(" ");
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
    expect(frame).toContain("上下文");
    expect(frame).toContain("累计");
  });

  it("没有提示时快捷键块整块不占位（不会留一个空的分隔符）", () => {
    const rows = plainRows({ blocks: blocksOf() }, 400);
    expect(rows.join("\n")).not.toMatch(/·\s*$/);
    expect(rows.join("\n")).toContain("deepseek-v4-flash");
  });

  it("窄屏（40 列）：块各自整块占一行，且行数与布局拿到的 statusBarLines 一致", () => {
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

    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(40);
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
  const rowsOf = (frame: string) => frame.split("\n").filter((row) => row.trim().length > 0);

  it("第一项紧贴输入框（渲染在最底行），往上依次生长", () => {
    const { lastFrame, unmount } = render(
      <BottomMenu items={mk(3)} selected={0} maxRows={3} columns={100} tone={theme.accent} />,
    );
    const rows = rowsOf(lastFrame() ?? "");
    expect(rows).toHaveLength(3);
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
    expect(rows[3]).toContain("item0");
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
    expect(rowsOf(lastFrame() ?? "").join()).not.toContain("item3");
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
    expect(row).toContain("/config");
    expect(row).toContain("▪ /config");
    expect(row).toContain("打开配置");
    expect(displayWidth(row)).toBeLessThanOrEqual(40);
    unmount();
  });

  it("剩余宽度不够时整条描述不显示（不留半个省略号）", () => {
    const items = [{ key: "handoff", label: "/handoff", hint: "生成交接文档（不切换会话）" }];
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
  it("按字素簇截断：不拆 emoji / ZWJ 序列，补一个省略号", () => {
    expect(truncate("👍👍👍", 2)).toBe("👍…");
    expect(truncate("👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦", 2)).toBe("👨‍👩‍👧‍👦…");
    expect(truncate("✌️✌️✌️", 2)).toBe("✌️…");
    expect(truncate("👍👍", 2)).toBe("👍👍");
    expect(truncate("  a  \n b  ", 10)).toBe("a b");
  });
});

describe("标题 + 说明：两列对齐", () => {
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
    const first = hintColumn(rows[0]!, "乙说明");
    expect(hintColumn(rows[1]!, "甲说明")).toBe(first);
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
    stdin.write("\x1b[B");
    await waitUntilRenderFlush();

    rerender(<SelectList items={[{ label: "甲", value: "a" }]} onSelect={onSelect} />);
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(onSelect).toHaveBeenCalledWith("a");
    unmount();
  });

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
    expect(rows[0]).toContain("❯ 第 1 条");
    expect(rows[0]).not.toContain("↑");
    expect(rows[4]).toContain("↓");
    expect(rows.join("\n")).not.toContain("第 6 条");
    unmount();
  });

  it("没有 tone 的列表不占指示列：行首仍是「❯ 」直接接标题", async () => {
    const { lastFrame, unmount } = render(
      <SelectList
        items={[
          { label: "甲", value: "a" },
          { label: "乙", value: "b" },
        ]}
        onSelect={() => {}}
      />,
    );
    await waitUntilRenderFlush();
    const rows = (lastFrame() ?? "").split("\n").filter((row) => row.trim() !== "");
    expect(rows[0]).toContain("❯ 甲");
    expect(rows.join("\n")).not.toContain("▌");
    unmount();
  });

  it("带 tone 的列表：marker 之后先画 1 列彩色 ▌，标题与说明的列仍对齐", async () => {
    await withAnsiColors(async () => {
      const { lastFrame, unmount } = render(
        <SelectList
          items={[
            { label: "短", value: "a", hint: "甲说明", tone: theme.running },
            { label: "很长的标题", value: "b", hint: "乙说明", tone: theme.ok },
          ]}
          columns={60}
          isActive={false}
          onSelect={() => {}}
        />,
      );
      await waitUntilRenderFlush();
      const styled = (lastFrame() ?? "").split("\n").filter((row) => row.trim() !== "");
      const plain = styled.map((row) =>
        ansiCells(row)
          .map((cell) => cell.ch)
          .join(""),
      );
      expect(plain[0]).toContain("❯ ▌ 短");
      expect(plain[1]).toContain("▌ 很长的标题");
      const hintCol = (row: string, hint: string): number => {
        const at = row.indexOf(hint);
        expect(at).toBeGreaterThan(-1);
        return displayWidth(row.slice(0, at));
      };
      const first = 2 + 2 + displayWidth("很长的标题") + 2;
      expect(hintCol(plain[0]!, "甲说明")).toBe(first);
      expect(hintCol(plain[1]!, "乙说明")).toBe(first);
      const indicator = (row: string): string | undefined =>
        ansiCells(row).find((cell) => cell.ch === "▌")?.fg;
      expect(indicator(styled[0]!)).toBe(theme.running);
      expect(indicator(styled[1]!)).toBe(theme.ok);
      unmount();
    });
  });

  it("同一列表里有的项带 tone、有的不带：不带的留空位，标题不左右挪", async () => {
    const { lastFrame, unmount } = render(
      <SelectList
        items={[
          { label: "甲", value: "a", tone: theme.ok },
          { label: "乙", value: "b" },
        ]}
        isActive={false}
        onSelect={() => {}}
      />,
    );
    await waitUntilRenderFlush();
    const rows = (lastFrame() ?? "").split("\n").filter((row) => row.trim() !== "");
    expect(rows[0]!.indexOf("甲")).toBe(4);
    expect(rows[1]!.indexOf("乙")).toBe(4);
    expect(rows[1]).not.toContain("▌");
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
    expect(rows[4]).toContain("❯ 第 20 条");
    expect(rows[0]).toContain("↑");
    expect(rows.join("\n")).not.toContain("第 15 条");

    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(onSelect).toHaveBeenCalledWith("v19");
    unmount();
  });
});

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

  it("投递来的 user 消息：标题写「来自 X 自动推送」并跟 AI 同色，不是「你」", () => {
    const pushed = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content: "干完了",
        source: { kind: "agent", label: "干活的" },
      }),
      80,
    );
    expect(pushed[1].text).toBe("来自 干活的 自动推送");
    expect(pushed[1].kind).toBe("ai-header");

    const own = messageToLines(
      msg({ role: AgentNS.Role.User, content: "我说的", source: { kind: "user" } }),
      80,
    );
    expect(own[1].text).toBe("你");
  });

  it("markdown 里的空行也占一行（空串的 `<Text>` 在 ink 里高度是 0 —— 排版把它算进预算了）", () => {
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
    expect(body.text).toBe("**粗体** 与 `代码`");
    expect(body.spans?.length ?? 0).toBeGreaterThan(1);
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
    expect(kinds.indexOf("tool")).toBe(2);
  });

  it("进行中的 assistant 只有空消息才有状态行：连接中 / 等待首字；有内容（思考、正文、工具调用）后不再显示", () => {
    const pending = msg({ role: AgentNS.Role.Assistant, status: AgentNS.MessageStatus.Pending });
    const statusOf = (lines: readonly RLine[]) => lines.find((line) => line.kind === "status");

    expect(statusOf(messageToLines(pending, 80))?.text).toBe(t("phase.connecting"));
    expect(
      statusOf(messageToLines(pending, 80, undefined, { opened_message_id: pending.id }))?.text,
    ).toBe(t("phase.waitingFirstToken"));
    expect(statusOf(cachedMessageToLines(pending, 80))?.text).toBe(t("phase.connecting"));
    expect(
      statusOf(cachedMessageToLines(pending, 80, undefined, { opened_message_id: pending.id }))
        ?.text,
    ).toBe(t("phase.waitingFirstToken"));
    expect(statusOf(messageToLines(pending, 80, { text: "", reasoning: "先想" }))).toBeUndefined();
    expect(
      statusOf(messageToLines(pending, 80, { text: "在说", reasoning: "先想" })),
    ).toBeUndefined();

    const calling = msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Writing,
      tool_calls: [{ index: 0, id: "t1", function: { name: "grep" } }],
    });
    expect(statusOf(messageToLines(calling, 80, { text: "x", reasoning: "y" }))).toBeUndefined();
    const waiting = {
      ...calling,
      finish_reason: AgentNS.FinishReason.ToolCalls,
    } as AgentNS.Message;
    expect(statusOf(messageToLines(waiting, 80))).toBeUndefined();

    const done = msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      content: "完",
    });
    expect(statusOf(messageToLines(done, 80))).toBeUndefined();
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
    for (const status of [AgentNS.MessageStatus.Aborted, AgentNS.MessageStatus.Error]) {
      const lines = messageToLines(msg({ role: AgentNS.Role.User, content: "x", status }), 80);
      expect(lines.length, status).toBeGreaterThan(0);
      expect(
        lines.filter((l) => l.kind !== "gap").every((l) => l.struck === true),
        status,
      ).toBe(true);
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

  it("保留策略为 keep：手动中断的半截 assistant 不划删除线（下一轮会带上它）", () => {
    const aborted = (extra: Partial<AgentNS.Message> & { role: AgentNS.Role.Assistant }) =>
      msg({ ...extra, status: AgentNS.MessageStatus.Aborted });
    const withText = aborted({ role: AgentNS.Role.Assistant, content: "说到一半" });
    expect(
      messageToLines(withText, 80, undefined, { aborted_strategy: "keep" }).some((l) => l.struck),
    ).toBe(false);
    expect(
      messageToLines(withText, 80, undefined, { aborted_strategy: "drop" }).some((l) => l.struck),
    ).toBe(true);
    const reasoningOnly = aborted({
      role: AgentNS.Role.Assistant,
      reasoning: { text: "先想一想" },
    });
    expect(
      messageToLines(reasoningOnly, 80, undefined, { aborted_strategy: "keep" }).some(
        (l) => l.struck,
      ),
    ).toBe(false);
    const called = aborted({
      role: AgentNS.Role.Assistant,
      tool_calls: [
        { index: 0, id: "t1", type: "function", function: { name: "read", arguments: "{}" } },
      ],
    });
    expect(
      messageToLines(called, 80, undefined, { aborted_strategy: "keep" }).some((l) => l.struck),
    ).toBe(false);
    expect(
      messageToLines(withText, 80, undefined, { aborted_strategy: "keep" }).length,
    ).toBeGreaterThan(0);
    expect(
      messageToLines(
        msg({
          role: AgentNS.Role.Assistant,
          content: "出错了",
          status: AgentNS.MessageStatus.Error,
        }),
        80,
        undefined,
        { aborted_strategy: "keep" },
      ).some((l) => l.struck),
    ).toBe(true);
  });

  it("工具结果的自动推送（JSON 正文）压成一行：来源头照常，正文只有一行（超宽截断）", () => {
    const content = '{"task":"async_exec","task_id":"async_exec-1","message":"完成"}';
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content,
        source: { kind: "system", label: "async_exec" },
      }),
      120,
    );
    expect(lines.map((line) => line.kind)).toEqual(["gap", "ai-header", "user-text"]);
    expect(lines[1]!.text).toBe("来自 async_exec 自动推送");
    expect(lines[2]!.text).toBe(content);
    expect(lines[2]!.spans?.some((span) => span.color !== undefined)).toBe(true);

    const narrow = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content,
        source: { kind: "system", label: "async_exec" },
      }),
      40,
    );
    expect(narrow).toHaveLength(3);
    expect(narrow[2]!.text.endsWith("…")).toBe(true);
  });

  it("保留策略变化后缓存必须失效（删除线不能沿用旧结果）", () => {
    const aborted = msg({
      role: AgentNS.Role.Assistant,
      content: "一半",
      status: AgentNS.MessageStatus.Aborted,
    });
    expect(cachedMessageToLines(aborted, 80).some((l) => l.struck)).toBe(true);
    expect(
      cachedMessageToLines(aborted, 80, undefined, { aborted_strategy: "keep" }).some(
        (l) => l.struck,
      ),
    ).toBe(false);
  });

  it("状态翻转后缓存必须失效（删除线不能沿用旧结果）", () => {
    const message = msg({ role: AgentNS.Role.User, content: "x" });
    expect(cachedMessageToLines(message, 80).some((l) => l.struck)).toBe(false);
    message.status = AgentNS.MessageStatus.Aborted;
    expect(cachedMessageToLines(message, 80).some((l) => l.struck)).toBe(true);
  });

  it("选项变化后缓存必须失效（brief 秒数 / 闭合态 / 打开状态）", () => {
    const message = msg({
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "想一下" },
      content: "答复",
    });
    const base = cachedMessageToLines(message, 80, undefined, {
      mode: "brief",
      reasoningSeconds: 1,
      closed: true,
    });
    expect(
      cachedMessageToLines(message, 80, undefined, {
        mode: "brief",
        reasoningSeconds: 2,
        closed: true,
      }),
    ).not.toBe(base);
    expect(
      cachedMessageToLines(message, 80, undefined, {
        mode: "brief",
        reasoningSeconds: 1,
        closed: false,
      }),
    ).not.toBe(base);
    const pending = msg({ role: AgentNS.Role.Assistant, status: AgentNS.MessageStatus.Pending });
    const opened = cachedMessageToLines(pending, 80, undefined, { opened_message_id: pending.id });
    expect(cachedMessageToLines(pending, 80, undefined, { opened_message_id: null })).not.toBe(
      opened,
    );
  });

  it("主题切换后缓存必须失效", () => {
    const message = msg({ role: AgentNS.Role.Assistant, content: "你好" });
    const dark = cachedMessageToLines(message, 80);
    applyThemePreference("light");
    expect(cachedMessageToLines(message, 80)).not.toBe(dark);
  });

  it("内容数组中的图片以占位文本呈现", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content: [{ type: "asset", asset_id: "a-1" }],
      } as unknown as Partial<AgentNS.Message> & { role: AgentNS.Role }),
      80,
    );
    const texts = lines.map((line) => line.text).join("\n");
    expect(texts).toContain("素材位于宿主");
  });

  it("图片占位在转录里是真的几行：第几张 / 尺寸 / 文件名各一行", () => {
    const lines = messageToLines(
      msg({
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这张" },
          { type: "asset", asset_id: "a-1", width: 4, height: 5 },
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
    expect(echo.text.indexOf('grep({"q":"x"})')).toBeLessThan(echo.text.indexOf("最后一段想法"));
    expect(echo.text).not.toContain("⚙");
    expect(echo.text).not.toContain("早先的想法");
    expect(lines.some((line) => line.kind === "content" && line.text === "正在说的答案")).toBe(
      true,
    );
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

  it("历史消息 / 打开时已经带着思考的在写消息量不到，不拿 created_at 编一个数", () => {
    const clock = new ReasoningClock();
    const historical = assistant({
      id: "a-hist",
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "想" },
    });
    clock.observe([historical], noStream, false, 50_000);
    clock.observe([historical], noStream, true, 60_000);
    expect(clock.secondsOf("a-hist")).toBeNull();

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

  it("宽度自算：内容多宽就给多宽，夹在最小宽度与终端宽度之间", () => {
    expect(panelWidth(80, 10)).toBe(28);
    expect(panelWidth(80, 40)).toBe(46);
    expect(panelWidth(80, 200)).toBe(80);
    expect(panelWidth(20, 200)).toBe(20);
  });
});

describe("pickerCapacity（选择器条数上限）", () => {
  const fits = (terminalRows: number, pickerItems: number): boolean =>
    PANEL_CHROME_ROWS + pickerItems <= Math.max(1, terminalRows);

  it("给多少条就刚好装得下，多一条就装不下", () => {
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
    expect(moveCursorRow("aa\nbb", 5, 80, -1)).toBe(2);
    expect(moveCursorRow("aa\nbb", 2, 80, 1)).toBe(5);
  });

  it("目标行更短时落到行尾（不越到下一行）", () => {
    expect(moveCursorRow("ab\ncdef", 6, 80, -1)).toBe(2);
  });

  it("首行按 ↑ / 末行按 ↓ 返回 null（交给历史）", () => {
    expect(moveCursorRow("aa\nbb", 1, 80, -1)).toBeNull();
    expect(moveCursorRow("aa\nbb", 5, 80, 1)).toBeNull();
    expect(moveCursorRow("hello", 3, 80, -1)).toBeNull();
    expect(moveCursorRow("hello", 3, 80, 1)).toBeNull();
  });

  it("软折行也算一行（宽度决定，不是只有 \\n 才算行）", () => {
    expect(moveCursorRow("abcdefgh", 6, 4, -1)).toBe(2);
    expect(moveCursorRow("abcdefgh", 2, 4, 1)).toBe(6);
  });

  it("宽字符按显示宽度折行", () => {
    expect(moveCursorRow("中文字符", 2, 4, 1)).toBe(4);
    expect(moveCursorRow("中文字符", 4, 4, -1)).toBe(2);
  });
});

describe("按词删除（Ctrl+W / Alt+Backspace、Alt+D / Ctrl+Delete、Ctrl+K）", () => {
  it("deleteWordLeft 删掉光标前的分隔符与单词", () => {
    expect(deleteWordLeft("hello world", 11)).toEqual({ text: "hello ", cursor: 6 });
    expect(deleteWordLeft("hello world ", 12)).toEqual({ text: "hello ", cursor: 6 });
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
    created_at: overrides.created_at ?? 1,
    role: AgentNS.Role.Assistant,
    status: AgentNS.MessageStatus.Writing,
    ...overrides,
  });

  it("在忙时：由契约事实推（忙闲 + 那条消息的思考 / 正文 / 工具调用）", () => {
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn({ reasoning: { text: "x" } })],
          handing_off: false,
          opened_message_id: null,
          streamOf: () => ({ text: "", reasoning: "" }),
        },
        null,
      ),
    ).toBe(t("phase.thinking"));
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn({ content: "答案" })],
          handing_off: false,
          opened_message_id: null,
          streamOf: () => ({ text: "", reasoning: "" }),
        },
        "upgrade",
      ),
    ).toBe(t("phase.streaming"));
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
          handing_off: false,
          opened_message_id: null,
          streamOf: () => ({ text: "", reasoning: "" }),
        },
        null,
      ),
    ).toBe(t("phase.toolWaiting"));
  });

  it("内容在流里、消息字段还空着：阶段按流说输出 / 思考", () => {
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn()],
          handing_off: false,
          opened_message_id: "m1",
          streamOf: () => ({ text: "正在输出", reasoning: "" }),
        },
        null,
      ),
    ).toBe(t("phase.streaming"));
    expect(
      workingSpinnerLabel(
        {
          status: "working",
          messages: [userTurn()],
          handing_off: false,
          opened_message_id: "m1",
          streamOf: () => ({ text: "", reasoning: "想一想" }),
        },
        null,
      ),
    ).toBe(t("phase.thinking"));
  });

  it("阻塞命令执行中（没有「在忙」那一格）：显示命令名，不是笼统的「处理中」", () => {
    const label = workingSpinnerLabel(
      {
        status: "idle",
        messages: [],
        handing_off: false,
        opened_message_id: null,
        streamOf: () => ({ text: "", reasoning: "" }),
      },
      "update",
    );
    expect(label).toBe(t("cmd.running", { name: "update" }));
    expect(label).not.toBe(t("phase.working"));
    expect(label).toContain("update");
  });

  it("两者都没有：才回落到通用的「处理中」", () => {
    expect(workingSpinnerLabel(null, null)).toBe(t("phase.working"));
  });
});
