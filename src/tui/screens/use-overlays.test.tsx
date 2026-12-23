import { describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { Text, useInput } from "ink";
import { useChatOverlays } from "./use-overlays.js";
import { until } from "../../test-support/clock.js";

const emptySchema = { type: "object", properties: {} } as const;

const enumSchema = {
  type: "object",
  properties: {
    mode: {
      type: "string",
      enum: ["self", "summary"],
      enumNames: ["自交接", "独立交接"],
    },
  },
  required: ["mode"],
} as const;

function Probe({ log }: { log: string[] }) {
  const o = useChatOverlays();
  useInput((char) => {
    if (char === "p") {
      void o
        .pushPicker("选一个", [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ])
        .then((v) => log.push(`picker:${v}`));
      return;
    }
    if (char === "q") {
      void o
        .pushForm({ message: `问第${log.length}句`, requestedSchema: emptySchema })
        .then((answer) => log.push(`form:${answer.action}`));
      return;
    }
    if (char === "1") return o.answerPicker("a");
    if (char === "2") return o.answerPicker("summary");
    if (char === "x") return o.answerPicker(null);
    if (char === "y") return o.answerForm({ action: "accept" });
    if (char === "e") {
      void o
        .pushForm({ message: "选交接方式", requestedSchema: enumSchema, buttons: [] })
        .then((answer) => log.push(`enum:${answer.action}:${String(answer.content?.mode ?? "")}`));
      return;
    }
    if (char === "m") {
      void o
        .pushForm({ message: "带按钮的单枚举", requestedSchema: enumSchema })
        .then((answer) => log.push(`form-enum:${answer.action}`));
      return;
    }
  });
  const top = o.top;
  return <Text>{top === null ? "top=null" : `top=${top.kind}:${top.title}`}</Text>;
}

async function probe() {
  const log: string[] = [];
  const { stdin, lastFrame, unmount } = render(<Probe log={log} />);
  const frame = () => (lastFrame() ?? "").trim();
  await until(() => frame() === "top=null", "探针画出来");
  await waitUntilRenderFlush();
  const press = async (char: string) => {
    await waitUntilRenderFlush();
    stdin.write(char);
    await waitUntilRenderFlush();
  };
  return { log, press, frame, unmount };
}

describe("useChatOverlays", () => {
  it("初始没有覆盖层", async () => {
    const p = await probe();
    expect(p.frame()).toBe("top=null");
    p.unmount();
  });

  it("选中与取消分别结算值 / null，并弹出", async () => {
    const p = await probe();
    await p.press("p");
    expect(p.frame()).toBe("top=picker:选一个");
    await p.press("1");
    await until(() => p.log.length > 0, "选中被结算");
    expect(p.log).toEqual(["picker:a"]);

    await p.press("p");
    expect(p.frame()).toBe("top=picker:选一个");
    await p.press("x");
    await until(() => p.log.length > 1, "取消被结算成 null");
    expect(p.log).toEqual(["picker:a", "picker:null"]);
    expect(p.frame()).toBe("top=null");
    p.unmount();
  });

  it("已经弹掉之后再作答是空操作（Esc 连按不会重复结算）", async () => {
    const p = await probe();
    await p.press("p");
    expect(p.frame()).toBe("top=picker:选一个");
    await p.press("1");
    await until(() => p.log.length > 0, "第一次作答被结算");
    expect(p.frame()).toBe("top=null");

    await p.press("1");
    await p.press("x");
    expect(p.log).toEqual(["picker:a"]);

    await p.press("p");
    expect(p.frame()).toBe("top=picker:选一个");
    p.unmount();
  });

  it("后压的一层压在栈顶，答完它前一层原样浮回来（谁都不丢）", async () => {
    const p = await probe();
    await p.press("p");
    expect(p.frame()).toBe("top=picker:选一个");

    await p.press("q");
    expect(p.frame()).toMatch(/^top=form:/);
    await p.press("y");
    await until(() => p.log.length > 0, "表单被结算");
    expect(p.log).toEqual(["form:accept"]);
    expect(p.frame()).toBe("top=picker:选一个");
    await p.press("1");
    await until(() => p.log.length > 1, "选择器被结算");
    expect(p.log).toEqual(["form:accept", "picker:a"]);
    expect(p.frame()).toBe("top=null");
    p.unmount();
  });

  it("栈顶不是这一种时，作答是空操作（不会误答下面那层）", async () => {
    const p = await probe();
    await p.press("p");
    await p.press("q");
    expect(p.frame()).toMatch(/^top=form:/);

    await p.press("x");
    expect(p.log).toEqual([]);
    expect(p.frame()).toMatch(/^top=form:/);

    await p.press("y");
    await until(() => p.log.length > 0, "表单被结算");
    expect(p.frame()).toBe("top=picker:选一个");
    await p.press("x");
    await until(() => p.log.length > 1, "选择器被结算");
    expect(p.log).toEqual(["form:accept", "picker:null"]);
    p.unmount();
  });

  it("无按钮的单枚举表单按选择器弹：选中回 accept + content，Esc 回 cancel", async () => {
    const p = await probe();
    await p.press("e");
    expect(p.frame()).toBe("top=picker:选交接方式");
    await p.press("2");
    await until(() => p.log.length > 0, "选中被结算");
    expect(p.log).toEqual(["enum:accept:summary"]);

    await p.press("e");
    await p.press("x");
    await until(() => p.log.length > 1, "取消被结算");
    expect(p.log).toEqual(["enum:accept:summary", "enum:cancel:"]);
    p.unmount();
  });

  it("带按钮（未显式给空数组）的单枚举表单仍走表单面板", async () => {
    const p = await probe();
    await p.press("m");
    expect(p.frame()).toBe("top=form:带按钮的单枚举");
    await p.press("y");
    await until(() => p.log.length > 0, "表单被结算");
    expect(p.log).toEqual(["form-enum:accept"]);
    p.unmount();
  });
});
